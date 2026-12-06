package buffer

import (
	dbsql "database/sql"
	"fmt"
	"os"
	"path/filepath"
	"time"

	wsql "github.com/timdorr/wattsup/pkg/sql"

	"github.com/jackc/pgx/v5/pgtype"
	_ "modernc.org/sqlite"
)

const createTableSQL = `
CREATE TABLE IF NOT EXISTS pending_metrics (
	id               INTEGER PRIMARY KEY AUTOINCREMENT,
	time_ns          INTEGER NOT NULL,
	device_id        INTEGER NOT NULL,
	register_address INTEGER NOT NULL,
	value            INTEGER NOT NULL
);
`

// Store is a durable local SQLite queue backed by SQLite's WAL mode.
type Store struct {
	db       *dbsql.DB
	notifyCh chan struct{}
}

// Open opens (or creates) the SQLite buffer database at path.
func Open(path string) (*Store, error) {
	if path == "" {
		return nil, fmt.Errorf("buffer path is required")
	}

	if dir := filepath.Dir(path); dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return nil, fmt.Errorf("create buffer directory: %w", err)
		}
	}

	db, err := dbsql.Open("sqlite", path)
	if err != nil {
		return nil, fmt.Errorf("open sqlite buffer: %w", err)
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
			return nil, fmt.Errorf("apply %q: %w", p, err)
		}
	}

	if _, err := db.Exec(createTableSQL); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("create pending_metrics table: %w", err)
	}

	return &Store{
		db:       db,
		notifyCh: make(chan struct{}, 1),
	}, nil
}

// Notify returns a channel signaled whenever new metrics are appended.
func (s *Store) Notify() <-chan struct{} {
	return s.notifyCh
}

// Append writes a batch of metrics atomically into SQLite.
func (s *Store) Append(metrics []wsql.CreateMetricsParams) error {
	if len(metrics) == 0 {
		return nil
	}

	tx, err := s.db.Begin()
	if err != nil {
		return fmt.Errorf("begin append tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	stmt, err := tx.Prepare(`INSERT INTO pending_metrics (time_ns, device_id, register_address, value) VALUES (?, ?, ?, ?)`)
	if err != nil {
		return fmt.Errorf("prepare insert: %w", err)
	}
	defer stmt.Close()

	for _, m := range metrics {
		if _, err := stmt.Exec(
			m.Time.Time.UnixNano(),
			m.DeviceID.Int32,
			m.RegisterAddress.Int32,
			m.Value.Int32,
		); err != nil {
			return fmt.Errorf("insert pending metric: %w", err)
		}
	}

	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit append tx: %w", err)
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

	rows, err := s.db.Query(
		`SELECT id, time_ns, device_id, register_address, value FROM pending_metrics ORDER BY id ASC LIMIT ?`,
		limit,
	)
	if err != nil {
		return nil, 0, fmt.Errorf("query pending_metrics: %w", err)
	}
	defer rows.Close()

	var (
		metrics []wsql.CreateMetricsParams
		maxID   int64
	)

	for rows.Next() {
		var (
			id              int64
			timeNs          int64
			deviceID        int32
			registerAddress int32
			value           int32
		)
		if err := rows.Scan(&id, &timeNs, &deviceID, &registerAddress, &value); err != nil {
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

	if err := rows.Err(); err != nil {
		return nil, 0, fmt.Errorf("iterate pending_metrics: %w", err)
	}

	return metrics, maxID, nil
}

// DeleteUpTo removes all synced rows with id <= maxID.
func (s *Store) DeleteUpTo(maxID int64) error {
	if maxID <= 0 {
		return nil
	}
	if _, err := s.db.Exec(`DELETE FROM pending_metrics WHERE id <= ?`, maxID); err != nil {
		return fmt.Errorf("delete synced metrics up to %d: %w", maxID, err)
	}
	return nil
}

// Count returns the current number of buffered rows waiting to sync.
func (s *Store) Count() (int64, error) {
	var count int64
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM pending_metrics`).Scan(&count); err != nil {
		return 0, fmt.Errorf("count pending_metrics: %w", err)
	}
	return count, nil
}

// EnforceMaxRows drops the oldest buffered rows if the queue exceeds maxRows.
func (s *Store) EnforceMaxRows(maxRows int64) (int64, error) {
	if maxRows <= 0 {
		return 0, nil
	}
	count, err := s.Count()
	if err != nil {
		return 0, err
	}
	if count <= maxRows {
		return 0, nil
	}
	excess := count - maxRows
	res, err := s.db.Exec(
		`DELETE FROM pending_metrics WHERE id IN (SELECT id FROM pending_metrics ORDER BY id ASC LIMIT ?)`,
		excess,
	)
	if err != nil {
		return 0, fmt.Errorf("evict oldest %d rows: %w", excess, err)
	}
	evicted, _ := res.RowsAffected()
	return evicted, nil
}

// Cleanup reclaims freed pages incrementally and truncates the SQLite WAL file.
func (s *Store) Cleanup() error {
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
	return nil
}

// Close checkpoints the WAL and closes the SQLite database cleanly.
func (s *Store) Close() error {
	_, _ = s.db.Exec(`PRAGMA wal_checkpoint(TRUNCATE);`)
	return s.db.Close()
}
