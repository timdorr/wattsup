package buffer

import (
	dbsql "database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	wsql "github.com/timdorr/wattsup/pkg/sql"

	"github.com/jackc/pgx/v5/pgtype"
	_ "modernc.org/sqlite"
)

const DefaultMaxMemoryRows = 100_000

const createTableSQL = `
CREATE TABLE IF NOT EXISTS pending_metrics (
	id               INTEGER PRIMARY KEY AUTOINCREMENT,
	time_ns          INTEGER NOT NULL,
	device_id        INTEGER NOT NULL,
	register_address INTEGER NOT NULL,
	value            INTEGER NOT NULL
);
`

type pendingRow struct {
	id              int64
	timeNs          int64
	deviceID        int32
	registerAddress int32
	value           int32
}

// Store is a memory-first metric queue backed by lazy SQLite WAL overflow.
// In steady state, metrics stay entirely in memory (zero disk writes). Rows spill
// to SQLite only when the in-memory queue exceeds maxMemRows or on Close() when
// unsynced rows remain.
type Store struct {
	mu          sync.Mutex
	path        string
	maxMemRows  int
	db          *dbsql.DB
	hasDiskRows bool
	mem         []pendingRow
	nextID      int64
	notifyCh    chan struct{}
}

// Open opens a Store backed by the SQLite file at path with the default in-memory threshold.
func Open(path string) (*Store, error) {
	return OpenWithMaxMemoryRows(path, DefaultMaxMemoryRows)
}

// OpenWithMaxMemoryRows opens a Store that buffers up to maxMemRows in memory
// before spilling to SQLite at path.
func OpenWithMaxMemoryRows(path string, maxMemRows int) (*Store, error) {
	if path == "" {
		return nil, fmt.Errorf("buffer path is required")
	}
	if maxMemRows <= 0 {
		maxMemRows = DefaultMaxMemoryRows
	}

	s := &Store{
		path:       path,
		maxMemRows: maxMemRows,
		nextID:     1,
		notifyCh:   make(chan struct{}, 1),
	}

	// Only touch SQLite on startup if a non-memory database file already exists on disk.
	if path != ":memory:" {
		if _, err := os.Stat(path); err == nil {
			if err := s.openDBLocked(); err != nil {
				return nil, err
			}
			var count, maxID int64
			if err := s.db.QueryRow(`SELECT COUNT(*), COALESCE(MAX(id), 0) FROM pending_metrics`).Scan(&count, &maxID); err != nil {
				_ = s.closeDBLocked()
				return nil, fmt.Errorf("inspect existing buffer: %w", err)
			}
			if count > 0 {
				s.hasDiskRows = true
				s.nextID = maxID + 1
			} else {
				if err := s.closeDBLocked(); err != nil {
					return nil, fmt.Errorf("close empty existing buffer: %w", err)
				}
			}
		} else if !errors.Is(err, os.ErrNotExist) {
			return nil, fmt.Errorf("stat buffer path: %w", err)
		}
	}

	return s, nil
}

func (s *Store) openDBLocked() error {
	if s.db != nil {
		return nil
	}

	if s.path != ":memory:" {
		if dir := filepath.Dir(s.path); dir != "" && dir != "." {
			if err := os.MkdirAll(dir, 0o755); err != nil {
				return fmt.Errorf("create buffer directory: %w", err)
			}
		}
	}

	db, err := dbsql.Open("sqlite", s.path)
	if err != nil {
		return fmt.Errorf("open sqlite buffer: %w", err)
	}

	// Single open connection serializes writes and reads cleanly without SQLITE_BUSY contention.
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	pragmas := []string{
		"PRAGMA auto_vacuum = INCREMENTAL;",
		"PRAGMA journal_mode = WAL;",
		"PRAGMA synchronous = NORMAL;",
		"PRAGMA busy_timeout = 5000;",
	}
	for _, p := range pragmas {
		if _, err := db.Exec(p); err != nil {
			_ = db.Close()
			return fmt.Errorf("apply %q: %w", p, err)
		}
	}

	if _, err := db.Exec(createTableSQL); err != nil {
		_ = db.Close()
		return fmt.Errorf("create pending_metrics table: %w", err)
	}

	s.db = db
	return nil
}

func (s *Store) closeDBLocked() error {
	if s.db == nil {
		return nil
	}
	_, _ = s.db.Exec(`PRAGMA wal_checkpoint(TRUNCATE);`)
	err := s.db.Close()
	s.db = nil
	return err
}

// spillLocked flushes all in-memory rows to SQLite preserving their exact IDs.
func (s *Store) spillLocked() error {
	if len(s.mem) == 0 || s.path == ":memory:" {
		return nil
	}
	if err := s.openDBLocked(); err != nil {
		return err
	}

	tx, err := s.db.Begin()
	if err != nil {
		return fmt.Errorf("begin spill tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	stmt, err := tx.Prepare(`INSERT INTO pending_metrics (id, time_ns, device_id, register_address, value) VALUES (?, ?, ?, ?, ?)`)
	if err != nil {
		return fmt.Errorf("prepare spill insert: %w", err)
	}
	defer stmt.Close()

	for _, r := range s.mem {
		if _, err := stmt.Exec(r.id, r.timeNs, r.deviceID, r.registerAddress, r.value); err != nil {
			return fmt.Errorf("spill pending metric: %w", err)
		}
	}

	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit spill tx: %w", err)
	}

	s.mem = nil
	s.hasDiskRows = true
	return nil
}

// Notify returns a channel signaled whenever new metrics are appended.
func (s *Store) Notify() <-chan struct{} {
	return s.notifyCh
}

// Append buffers a batch of metrics in memory, spilling to SQLite only if
// the in-memory queue exceeds maxMemRows.
func (s *Store) Append(metrics []wsql.CreateMetricsParams) error {
	if len(metrics) == 0 {
		return nil
	}

	s.mu.Lock()
	for _, m := range metrics {
		s.mem = append(s.mem, pendingRow{
			id:              s.nextID,
			timeNs:          m.Time.Time.UnixNano(),
			deviceID:        m.DeviceID.Int32,
			registerAddress: m.RegisterAddress.Int32,
			value:           m.Value.Int32,
		})
		s.nextID++
	}

	var spillErr error
	if s.path != ":memory:" && len(s.mem) >= s.maxMemRows {
		spillErr = s.spillLocked()
	}
	s.mu.Unlock()

	if spillErr != nil {
		return spillErr
	}

	select {
	case s.notifyCh <- struct{}{}:
	default:
	}

	return nil
}

// ReadBatch returns up to limit oldest pending metrics and the maximum row ID included.
func (s *Store) ReadBatch(limit int) ([]wsql.CreateMetricsParams, int64, error) {
	if limit <= 0 {
		limit = 5000
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	var (
		metrics []wsql.CreateMetricsParams
		maxID   int64
	)

	if s.hasDiskRows && s.db != nil {
		rows, err := s.db.Query(
			`SELECT id, time_ns, device_id, register_address, value FROM pending_metrics ORDER BY id ASC LIMIT ?`,
			limit,
		)
		if err != nil {
			return nil, 0, fmt.Errorf("query pending_metrics: %w", err)
		}
		for rows.Next() {
			var (
				id              int64
				timeNs          int64
				deviceID        int32
				registerAddress int32
				value           int32
			)
			if err := rows.Scan(&id, &timeNs, &deviceID, &registerAddress, &value); err != nil {
				rows.Close()
				return nil, 0, fmt.Errorf("scan pending metric: %w", err)
			}
			metrics = append(metrics, wsql.CreateMetricsParams{
				Time:            pgtype.Timestamptz{Time: time.Unix(0, timeNs).UTC(), Valid: true},
				DeviceID:        pgtype.Int4{Int32: deviceID, Valid: true},
				RegisterAddress: pgtype.Int4{Int32: registerAddress, Valid: true},
				Value:           pgtype.Int4{Int32: value, Valid: true},
			})
			if id > maxID {
				maxID = id
			}
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return nil, 0, fmt.Errorf("iterate pending_metrics: %w", err)
		}
	}

	remaining := limit - len(metrics)
	if remaining > 0 && len(s.mem) > 0 {
		n := remaining
		if n > len(s.mem) {
			n = len(s.mem)
		}
		for _, r := range s.mem[:n] {
			metrics = append(metrics, wsql.CreateMetricsParams{
				Time:            pgtype.Timestamptz{Time: time.Unix(0, r.timeNs).UTC(), Valid: true},
				DeviceID:        pgtype.Int4{Int32: r.deviceID, Valid: true},
				RegisterAddress: pgtype.Int4{Int32: r.registerAddress, Valid: true},
				Value:           pgtype.Int4{Int32: r.value, Valid: true},
			})
			if r.id > maxID {
				maxID = r.id
			}
		}
	}

	return metrics, maxID, nil
}

// DeleteUpTo removes all synced rows with id <= maxID from disk and memory.
func (s *Store) DeleteUpTo(maxID int64) error {
	if maxID <= 0 {
		return nil
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if s.hasDiskRows && s.db != nil {
		if _, err := s.db.Exec(`DELETE FROM pending_metrics WHERE id <= ?`, maxID); err != nil {
			return fmt.Errorf("delete synced metrics up to %d: %w", maxID, err)
		}
		var hasAny int
		if err := s.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM pending_metrics)`).Scan(&hasAny); err != nil {
			return fmt.Errorf("check remaining disk metrics: %w", err)
		}
		s.hasDiskRows = hasAny == 1
	}

	if len(s.mem) > 0 {
		drop := 0
		for drop < len(s.mem) && s.mem[drop].id <= maxID {
			drop++
		}
		if drop > 0 {
			s.dropMemFrontLocked(drop)
		}
	}

	return nil
}

func (s *Store) dropMemFrontLocked(n int) {
	if n >= len(s.mem) {
		if cap(s.mem) > 4096 {
			s.mem = nil
		} else {
			s.mem = s.mem[:0]
		}
		return
	}
	copy(s.mem, s.mem[n:])
	s.mem = s.mem[:len(s.mem)-n]
}

func (s *Store) diskCountLocked() (int64, error) {
	if !s.hasDiskRows || s.db == nil {
		return 0, nil
	}
	var count int64
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM pending_metrics`).Scan(&count); err != nil {
		return 0, fmt.Errorf("count pending_metrics: %w", err)
	}
	return count, nil
}

// Count returns the current number of buffered rows waiting to sync.
func (s *Store) Count() (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	diskCount, err := s.diskCountLocked()
	if err != nil {
		return 0, err
	}
	return diskCount + int64(len(s.mem)), nil
}

// EnforceMaxRows drops the oldest buffered rows if the queue exceeds maxRows.
func (s *Store) EnforceMaxRows(maxRows int64) (int64, error) {
	if maxRows <= 0 {
		return 0, nil
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	diskCount, err := s.diskCountLocked()
	if err != nil {
		return 0, err
	}
	total := diskCount + int64(len(s.mem))
	if total <= maxRows {
		return 0, nil
	}

	excess := total - maxRows
	var evicted int64

	if diskCount > 0 && s.db != nil {
		diskEvict := excess
		if diskEvict > diskCount {
			diskEvict = diskCount
		}
		res, err := s.db.Exec(
			`DELETE FROM pending_metrics WHERE id IN (SELECT id FROM pending_metrics ORDER BY id ASC LIMIT ?)`,
			diskEvict,
		)
		if err != nil {
			return 0, fmt.Errorf("evict oldest %d disk rows: %w", diskEvict, err)
		}
		n, _ := res.RowsAffected()
		evicted += n
		excess -= n
		if diskCount-n <= 0 {
			s.hasDiskRows = false
		}
	}

	if excess > 0 && len(s.mem) > 0 {
		memEvict := int(excess)
		if memEvict > len(s.mem) {
			memEvict = len(s.mem)
		}
		s.dropMemFrontLocked(memEvict)
		evicted += int64(memEvict)
	}

	return evicted, nil
}

// Cleanup reclaims freed SQLite pages and truncates the WAL if SQLite is currently open.
// In steady state (memory-only), this is a no-op with zero disk I/O.
func (s *Store) Cleanup() error {
	s.mu.Lock()
	defer s.mu.Unlock()

	if s.db == nil {
		return nil
	}

	var freelist int64
	if err := s.db.QueryRow(`PRAGMA freelist_count;`).Scan(&freelist); err != nil {
		return fmt.Errorf("check freelist_count: %w", err)
	}
	if freelist > 0 {
		if _, err := s.db.Exec(`PRAGMA incremental_vacuum(1000);`); err != nil {
			return fmt.Errorf("incremental_vacuum: %w", err)
		}
	}
	if _, err := s.db.Exec(`PRAGMA wal_checkpoint(TRUNCATE);`); err != nil {
		return fmt.Errorf("wal_checkpoint: %w", err)
	}

	if !s.hasDiskRows {
		return s.closeDBLocked()
	}
	return nil
}

// Close persists any remaining unsynced in-memory rows to SQLite, checkpoints the WAL,
// and closes the database cleanly.
func (s *Store) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()

	if len(s.mem) > 0 && s.path != ":memory:" {
		if err := s.spillLocked(); err != nil {
			_ = s.closeDBLocked()
			return err
		}
	}
	return s.closeDBLocked()
}
