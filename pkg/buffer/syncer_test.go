package buffer

import (
	"context"
	"errors"
	"path/filepath"
	"sync"
	"testing"
	"time"

	wsql "github.com/timdorr/wattsup/pkg/sql"
)

type refreshCall struct {
	start time.Time
	end   time.Time
}

type mockRemoteWriter struct {
	mu           sync.Mutex
	failWrites   bool
	failRefresh  bool
	written      []wsql.CreateMetricsParams
	batchSizes   []int
	refreshCalls []refreshCall
}

func (m *mockRemoteWriter) CreateMetrics(ctx context.Context, arg []wsql.CreateMetricsParams) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.failWrites {
		return 0, errors.New("connection refused")
	}
	m.written = append(m.written, arg...)
	m.batchSizes = append(m.batchSizes, len(arg))
	return int64(len(arg)), nil
}

func (m *mockRemoteWriter) RefreshHourlyAggregate(ctx context.Context, start, end time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.failRefresh {
		return errors.New("refresh failed")
	}
	m.refreshCalls = append(m.refreshCalls, refreshCall{start: start, end: end})
	return nil
}

func (m *mockRemoteWriter) setFailWrites(fail bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.failWrites = fail
}

func (m *mockRemoteWriter) snapshot() (int, []int, []refreshCall) {
	m.mu.Lock()
	defer m.mu.Unlock()
	bs := append([]int(nil), m.batchSizes...)
	rc := append([]refreshCall(nil), m.refreshCalls...)
	return len(m.written), bs, rc
}

func TestSyncerOutageAndMultiBatchRecovery(t *testing.T) {
	store, err := Open(filepath.Join(t.TempDir(), "buffer.db"))
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	defer store.Close()

	remote := &mockRemoteWriter{failWrites: true}
	now := time.Date(2026, 12, 6, 18, 0, 0, 0, time.UTC)

	syncer := NewSyncer(store, remote, SyncerConfig{
		BatchSize:      3,
		FlushInterval:  10 * time.Millisecond,
		InitialBackoff: 10 * time.Millisecond,
		MaxBackoff:     40 * time.Millisecond,
		Now:            func() time.Time { return now },
	})

	// Append 8 recent metrics while remote is down
	var metrics []wsql.CreateMetricsParams
	for i := int32(0); i < 8; i++ {
		metrics = append(metrics, makeMetric(now.Add(-time.Duration(10-i)*time.Second), 1, 178, i))
	}
	if err := store.Append(metrics); err != nil {
		t.Fatalf("Append() error = %v", err)
	}

	// Drain attempt during outage should fail, return backoff, and retain all 8 rows
	backoff := syncer.drain(context.Background())
	if backoff == 0 {
		t.Fatal("expected non-zero backoff during outage")
	}
	count, _ := store.Count()
	if count != 8 {
		t.Fatalf("pending rows during outage = %d, want 8", count)
	}

	// Remote recovers: single drain() call should loop across 3+3+2 batches until empty
	remote.setFailWrites(false)
	backoff = syncer.drain(context.Background())
	if backoff != 0 {
		t.Fatalf("expected 0 backoff after recovery, got %v", backoff)
	}

	count, _ = store.Count()
	if count != 0 {
		t.Fatalf("pending rows after catch-up = %d, want 0", count)
	}

	writtenCount, batchSizes, refreshes := remote.snapshot()
	if writtenCount != 8 {
		t.Fatalf("writtenCount = %d, want 8", writtenCount)
	}
	if len(batchSizes) != 3 || batchSizes[0] != 3 || batchSizes[1] != 3 || batchSizes[2] != 2 {
		t.Fatalf("batchSizes = %v, want [3 3 2]", batchSizes)
	}
	if len(refreshes) != 0 {
		t.Fatalf("unexpected metrics_hourly refresh for recent rows: %+v", refreshes)
	}
}

func TestSyncerBackfillRefreshesHourlyAggregate(t *testing.T) {
	store, err := Open(filepath.Join(t.TempDir(), "buffer.db"))
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	defer store.Close()

	remote := &mockRemoteWriter{}
	now := time.Date(2026, 12, 6, 18, 30, 0, 0, time.UTC)

	syncer := NewSyncer(store, remote, SyncerConfig{
		BatchSize:                10,
		BackfillRefreshThreshold: 90 * time.Minute,
		Now:                      func() time.Time { return now },
	})

	// Rows spanning 3 hours ago to 2 hours ago (both older than 90m threshold) plus a recent row
	tOld1 := time.Date(2026, 12, 6, 15, 15, 0, 0, time.UTC)
	tOld2 := time.Date(2026, 12, 6, 16, 45, 0, 0, time.UTC)
	tRecent := now.Add(-5 * time.Minute)

	if err := store.Append([]wsql.CreateMetricsParams{
		makeMetric(tOld1, 1, 178, 100),
		makeMetric(tOld2, 1, 178, 200),
		makeMetric(tRecent, 1, 178, 300),
	}); err != nil {
		t.Fatalf("Append() error = %v", err)
	}

	if backoff := syncer.drain(context.Background()); backoff != 0 {
		t.Fatalf("unexpected backoff: %v", backoff)
	}

	_, _, refreshes := remote.snapshot()
	if len(refreshes) != 1 {
		t.Fatalf("expected 1 hourly refresh call, got %d", len(refreshes))
	}
	wantStart := time.Date(2026, 12, 6, 15, 0, 0, 0, time.UTC)
	wantEnd := time.Date(2026, 12, 6, 17, 0, 0, 0, time.UTC)
	if !refreshes[0].start.Equal(wantStart) || !refreshes[0].end.Equal(wantEnd) {
		t.Fatalf("refresh window = [%v, %v), want [%v, %v)", refreshes[0].start, refreshes[0].end, wantStart, wantEnd)
	}
}

func TestSyncerGracefulShutdownFlushesRemaining(t *testing.T) {
	store, err := Open(filepath.Join(t.TempDir(), "buffer.db"))
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	defer store.Close()

	remote := &mockRemoteWriter{}
	syncer := NewSyncer(store, remote, SyncerConfig{
		FlushInterval:        time.Hour, // never ticks during test; relies on shutdown flush
		ShutdownFlushTimeout: 2 * time.Second,
	})

	if err := store.Append([]wsql.CreateMetricsParams{
		makeMetric(time.Now().UTC(), 1, 169, 42),
	}); err != nil {
		t.Fatalf("Append() error = %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		syncer.Run(ctx)
	}()

	cancel()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("Syncer.Run did not exit promptly on cancel")
	}

	written, _, _ := remote.snapshot()
	if written != 1 {
		t.Fatalf("written on shutdown = %d, want 1", written)
	}
	count, _ := store.Count()
	if count != 0 {
		t.Fatalf("pending rows after shutdown flush = %d, want 0", count)
	}
}
