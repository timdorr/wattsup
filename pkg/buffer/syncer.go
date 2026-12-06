package buffer

import (
	"context"
	"time"

	wsql "github.com/timdorr/wattsup/pkg/sql"

	"github.com/apex/log"
	"github.com/jackc/pgx/v5/pgxpool"
)

// RemoteWriter abstracts writes to PostgreSQL/TimescaleDB for testability.
type RemoteWriter interface {
	CreateMetrics(ctx context.Context, arg []wsql.CreateMetricsParams) (int64, error)
	RefreshHourlyAggregate(ctx context.Context, start, end time.Time) error
}

// PGRemoteWriter implements RemoteWriter backed by a pgxpool.Pool.
type PGRemoteWriter struct {
	pool    *pgxpool.Pool
	queries *wsql.Queries
}

func NewPGRemoteWriter(pool *pgxpool.Pool) *PGRemoteWriter {
	return &PGRemoteWriter{
		pool:    pool,
		queries: wsql.New(pool),
	}
}

func (w *PGRemoteWriter) CreateMetrics(ctx context.Context, arg []wsql.CreateMetricsParams) (int64, error) {
	return w.queries.CreateMetrics(ctx, arg)
}

func (w *PGRemoteWriter) RefreshHourlyAggregate(ctx context.Context, start, end time.Time) error {
	_, err := w.pool.Exec(
		ctx,
		"CALL refresh_continuous_aggregate('metrics_hourly', $1::timestamptz, $2::timestamptz)",
		start,
		end,
	)
	return err
}

// SyncerConfig controls batching, backoff, cleanup, and backfill refresh behavior.
type SyncerConfig struct {
	BatchSize                int
	FlushInterval            time.Duration
	MaxRows                  int64
	WriteTimeout             time.Duration
	ShutdownFlushTimeout     time.Duration
	InitialBackoff           time.Duration
	MaxBackoff               time.Duration
	BackfillRefreshThreshold time.Duration
	CleanupInterval          time.Duration
	Now                      func() time.Time
}

func (c SyncerConfig) withDefaults() SyncerConfig {
	if c.BatchSize <= 0 {
		c.BatchSize = 5000
	}
	if c.FlushInterval <= 0 {
		c.FlushInterval = time.Second
	}
	if c.MaxRows <= 0 {
		c.MaxRows = 5_000_000
	}
	if c.WriteTimeout <= 0 {
		c.WriteTimeout = 10 * time.Second
	}
	if c.ShutdownFlushTimeout <= 0 {
		c.ShutdownFlushTimeout = 5 * time.Second
	}
	if c.InitialBackoff <= 0 {
		c.InitialBackoff = time.Second
	}
	if c.MaxBackoff <= 0 {
		c.MaxBackoff = 30 * time.Second
	}
	if c.BackfillRefreshThreshold <= 0 {
		c.BackfillRefreshThreshold = 90 * time.Minute
	}
	if c.CleanupInterval <= 0 {
		c.CleanupInterval = 5 * time.Minute
	}
	if c.Now == nil {
		c.Now = time.Now
	}
	return c
}

// Syncer asynchronously drains pending metrics from the local SQLite Store into PostgreSQL.
type Syncer struct {
	store  *Store
	remote RemoteWriter
	cfg    SyncerConfig

	failures        int
	hadOutage       bool
	needsCleanup    bool
	backfillMinTime time.Time
	backfillMaxTime time.Time
}

func NewSyncer(store *Store, remote RemoteWriter, cfg SyncerConfig) *Syncer {
	return &Syncer{
		store:  store,
		remote: remote,
		cfg:    cfg.withDefaults(),
	}
}

// Run loops until ctx is canceled, periodically flushing buffered metrics to PostgreSQL.
// On cancellation it performs one final best-effort flush before returning.
func (s *Syncer) Run(ctx context.Context) {
	log.WithFields(log.Fields{
		"batch_size":     s.cfg.BatchSize,
		"flush_interval": s.cfg.FlushInterval.String(),
		"max_rows":       s.cfg.MaxRows,
	}).Info("Starting background database syncer...")

	flushTicker := time.NewTicker(s.cfg.FlushInterval)
	defer flushTicker.Stop()

	cleanupTicker := time.NewTicker(s.cfg.CleanupInterval)
	defer cleanupTicker.Stop()

	for {
		if ctx.Err() != nil {
			log.Info("Syncer stopping, performing final flush...")
			finalCtx, cancel := context.WithTimeout(context.Background(), s.cfg.ShutdownFlushTimeout)
			_ = s.drain(finalCtx)
			cancel()
			return
		}

		select {
		case <-ctx.Done():
			continue

		case <-cleanupTicker.C:
			if s.failures == 0 {
				if err := s.store.Cleanup(); err != nil {
					log.WithError(err).Warn("Buffer cleanup failed")
				}
			}

		case <-flushTicker.C:
			backoff := s.drain(ctx)
			if backoff > 0 {
				timer := time.NewTimer(backoff)
				select {
				case <-ctx.Done():
					timer.Stop()
				case <-timer.C:
				}
			}
		}
	}
}

// drain sends batches until caught up, ctx is canceled, or a remote write fails.
// Returns a non-zero backoff duration if the remote write failed.
func (s *Syncer) drain(ctx context.Context) time.Duration {
	var drainedTotal int64

	for {
		if ctx.Err() != nil {
			return 0
		}

		rows, maxID, err := s.store.ReadBatch(s.cfg.BatchSize)
		if err != nil {
			log.WithError(err).Error("Failed to read batch from local buffer")
			return s.nextBackoff()
		}

		if len(rows) == 0 {
			s.afterCatchUp(ctx, drainedTotal)
			return 0
		}

		writeCtx, cancel := context.WithTimeout(ctx, s.cfg.WriteTimeout)
		_, err = s.remote.CreateMetrics(writeCtx, rows)
		cancel()

		if err != nil {
			backoff := s.nextBackoff()
			s.hadOutage = true
			pending, _ := s.store.Count()
			log.WithError(err).WithFields(log.Fields{
				"pending_rows": pending,
				"retry_in":     backoff.String(),
			}).Warn("Failed to sync metrics to PostgreSQL; buffering locally")

			if evicted, evictErr := s.store.EnforceMaxRows(s.cfg.MaxRows); evictErr != nil {
				log.WithError(evictErr).Error("Failed to enforce buffer max_rows cap")
			} else if evicted > 0 {
				log.WithFields(log.Fields{
					"evicted_rows": evicted,
					"max_rows":     s.cfg.MaxRows,
				}).Warn("Local buffer reached max_rows cap; evicted oldest metrics")
			}
			return backoff
		}

		if err := s.store.DeleteUpTo(maxID); err != nil {
			log.WithError(err).Error("Failed to delete synced metrics from local buffer")
			return s.nextBackoff()
		}

		s.failures = 0
		drainedTotal += int64(len(rows))
		s.recordBackfillTimes(rows)

		if len(rows) < s.cfg.BatchSize {
			s.afterCatchUp(ctx, drainedTotal)
			return 0
		}

		// Full batch means more backlog remains; mark for cleanup and loop immediately.
		s.needsCleanup = true
	}
}

func (s *Syncer) recordBackfillTimes(rows []wsql.CreateMetricsParams) {
	cutoff := s.cfg.Now().Add(-s.cfg.BackfillRefreshThreshold)
	for _, r := range rows {
		if !r.Time.Valid {
			continue
		}
		t := r.Time.Time
		if t.Before(cutoff) {
			if s.backfillMinTime.IsZero() || t.Before(s.backfillMinTime) {
				s.backfillMinTime = t
			}
			if s.backfillMaxTime.IsZero() || t.After(s.backfillMaxTime) {
				s.backfillMaxTime = t
			}
		}
	}
}

func (s *Syncer) afterCatchUp(ctx context.Context, drainedTotal int64) {
	if s.hadOutage && drainedTotal > 0 {
		log.WithField("drained_rows", drainedTotal).Info("PostgreSQL sync recovered and backlog drained")
		s.hadOutage = false
		s.needsCleanup = true
	}

	if !s.backfillMinTime.IsZero() {
		start := s.backfillMinTime.UTC().Truncate(time.Hour)
		end := s.backfillMaxTime.UTC().Truncate(time.Hour).Add(time.Hour)
		refreshCtx, cancel := context.WithTimeout(ctx, 60*time.Second)
		err := s.remote.RefreshHourlyAggregate(refreshCtx, start, end)
		cancel()
		if err != nil {
			log.WithError(err).WithFields(log.Fields{
				"start": start.Format(time.RFC3339),
				"end":   end.Format(time.RFC3339),
			}).Warn("Failed to refresh metrics_hourly after backfill; will retry")
		} else {
			log.WithFields(log.Fields{
				"start": start.Format(time.RFC3339),
				"end":   end.Format(time.RFC3339),
			}).Info("Refreshed metrics_hourly continuous aggregate for backfilled window")
			s.backfillMinTime = time.Time{}
			s.backfillMaxTime = time.Time{}
		}
	}

	if s.needsCleanup {
		if err := s.store.Cleanup(); err != nil {
			log.WithError(err).Warn("Post-backlog buffer cleanup failed")
		} else {
			s.needsCleanup = false
		}
	}
}

func (s *Syncer) nextBackoff() time.Duration {
	backoff := s.cfg.InitialBackoff << s.failures
	if backoff <= 0 || backoff > s.cfg.MaxBackoff {
		backoff = s.cfg.MaxBackoff
	}
	if s.failures < 10 {
		s.failures++
	}
	return backoff
}
