package buffer

import (
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	wsql "github.com/timdorr/wattsup/pkg/sql"

	"github.com/jackc/pgx/v5/pgtype"
)

func makeMetric(t time.Time, devID, reg, val int32) wsql.CreateMetricsParams {
	return wsql.CreateMetricsParams{
		Time:            pgtype.Timestamptz{Time: t.UTC(), Valid: true},
		DeviceID:        pgtype.Int4{Int32: devID, Valid: true},
		RegisterAddress: pgtype.Int4{Int32: reg, Valid: true},
		Value:           pgtype.Int4{Int32: val, Valid: true},
	}
}

func TestStoreAppendReadDeleteAndReopen(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "buffer.db")

	s, err := Open(dbPath)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}

	t0 := time.Date(2026, 12, 6, 18, 0, 0, 123456789, time.UTC)
	batch := []wsql.CreateMetricsParams{
		makeMetric(t0, 1, 169, -450), // negative grid/battery watts
		makeMetric(t0.Add(time.Second), 2, 178, 1200),
		makeMetric(t0.Add(2*time.Second), 3, 184, 85),
	}
	if err := s.Append(batch); err != nil {
		t.Fatalf("Append() error = %v", err)
	}

	// Simulate restart: close and reopen
	if err := s.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}
	s, err = Open(dbPath)
	if err != nil {
		t.Fatalf("re-Open() error = %v", err)
	}
	defer s.Close()

	count, err := s.Count()
	if err != nil || count != 3 {
		t.Fatalf("Count() = %d, %v; want 3, nil", count, err)
	}

	rows, maxID, err := s.ReadBatch(2)
	if err != nil {
		t.Fatalf("ReadBatch(2) error = %v", err)
	}
	if len(rows) != 2 {
		t.Fatalf("ReadBatch(2) returned %d rows, want 2", len(rows))
	}
	if !rows[0].Time.Time.Equal(t0) || rows[0].Value.Int32 != -450 || rows[0].DeviceID.Int32 != 1 {
		t.Fatalf("unexpected row[0]: %+v", rows[0])
	}

	if err := s.DeleteUpTo(maxID); err != nil {
		t.Fatalf("DeleteUpTo() error = %v", err)
	}

	rows, maxID, err = s.ReadBatch(10)
	if err != nil {
		t.Fatalf("second ReadBatch() error = %v", err)
	}
	if len(rows) != 1 || rows[0].DeviceID.Int32 != 3 || rows[0].Value.Int32 != 85 {
		t.Fatalf("unexpected remaining rows: %+v", rows)
	}

	if err := s.DeleteUpTo(maxID); err != nil {
		t.Fatalf("DeleteUpTo(final) error = %v", err)
	}
	if err := s.Cleanup(); err != nil {
		t.Fatalf("Cleanup() error = %v", err)
	}

	count, _ = s.Count()
	if count != 0 {
		t.Fatalf("Count() after drain = %d, want 0", count)
	}
}

func TestStoreEnforceMaxRows(t *testing.T) {
	s, err := Open(filepath.Join(t.TempDir(), "buffer.db"))
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	defer s.Close()

	t0 := time.Now().UTC()
	var batch []wsql.CreateMetricsParams
	for i := int32(1); i <= 10; i++ {
		batch = append(batch, makeMetric(t0.Add(time.Duration(i)*time.Second), 1, 178, i))
	}
	if err := s.Append(batch); err != nil {
		t.Fatalf("Append() error = %v", err)
	}

	evicted, err := s.EnforceMaxRows(4)
	if err != nil {
		t.Fatalf("EnforceMaxRows() error = %v", err)
	}
	if evicted != 6 {
		t.Fatalf("evicted = %d, want 6", evicted)
	}

	rows, _, err := s.ReadBatch(10)
	if err != nil {
		t.Fatalf("ReadBatch() error = %v", err)
	}
	if len(rows) != 4 {
		t.Fatalf("remaining len = %d, want 4", len(rows))
	}
	// Oldest 1..6 evicted; newest 7..10 preserved in order
	if rows[0].Value.Int32 != 7 || rows[3].Value.Int32 != 10 {
		t.Fatalf("expected values 7..10, got %d..%d", rows[0].Value.Int32, rows[3].Value.Int32)
	}
}

func TestStoreConcurrentAccess(t *testing.T) {
	s, err := Open(filepath.Join(t.TempDir(), "buffer.db"))
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	defer s.Close()

	const writers = 4
	const batchesPerWriter = 25
	const rowsPerBatch = 7

	var wg sync.WaitGroup
	for w := 1; w <= writers; w++ {
		wg.Add(1)
		go func(devID int32) {
			defer wg.Done()
			for i := 0; i < batchesPerWriter; i++ {
				var b []wsql.CreateMetricsParams
				for r := int32(0); r < rowsPerBatch; r++ {
					b = append(b, makeMetric(time.Now().UTC(), devID, 170+r, int32(i)))
				}
				if err := s.Append(b); err != nil {
					t.Errorf("writer %d Append() error = %v", devID, err)
					return
				}
			}
		}(int32(w))
	}

	wg.Wait()

	count, err := s.Count()
	if err != nil {
		t.Fatalf("Count() error = %v", err)
	}
	want := int64(writers * batchesPerWriter * rowsPerBatch)
	if count != want {
		t.Fatalf("Count() = %d, want %d", count, want)
	}
}

func TestStoreSteadyStateZeroDiskWrites(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "buffer.db")

	s, err := OpenWithMaxMemoryRows(dbPath, 100)
	if err != nil {
		t.Fatalf("OpenWithMaxMemoryRows() error = %v", err)
	}

	t0 := time.Now().UTC()
	for cycle := 0; cycle < 5; cycle++ {
		batch := []wsql.CreateMetricsParams{
			makeMetric(t0.Add(time.Duration(cycle)*time.Second), 1, 178, int32(cycle)),
		}
		if err := s.Append(batch); err != nil {
			t.Fatalf("Append() error = %v", err)
		}
		rows, maxID, err := s.ReadBatch(10)
		if err != nil || len(rows) != 1 {
			t.Fatalf("ReadBatch() = %d, %v; want 1, nil", len(rows), err)
		}
		if err := s.DeleteUpTo(maxID); err != nil {
			t.Fatalf("DeleteUpTo() error = %v", err)
		}
	}

	if err := s.Cleanup(); err != nil {
		t.Fatalf("Cleanup() error = %v", err)
	}
	if err := s.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	if _, err := os.Stat(dbPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected buffer.db not to be created in steady state, stat err = %v", err)
	}
}

func TestStoreSpillToDiskAndOrderedDrain(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "buffer.db")

	s, err := OpenWithMaxMemoryRows(dbPath, 5)
	if err != nil {
		t.Fatalf("OpenWithMaxMemoryRows() error = %v", err)
	}
	defer s.Close()

	t0 := time.Now().UTC()
	var first []wsql.CreateMetricsParams
	for i := int32(1); i <= 6; i++ {
		first = append(first, makeMetric(t0.Add(time.Duration(i)*time.Second), 1, 178, i))
	}
	if err := s.Append(first); err != nil {
		t.Fatalf("Append(first) error = %v", err)
	}

	if _, err := os.Stat(dbPath); err != nil {
		t.Fatalf("expected buffer.db to exist after spill, stat err = %v", err)
	}

	// Append 3 more rows that remain in memory while disk has 6 rows.
	var second []wsql.CreateMetricsParams
	for i := int32(7); i <= 9; i++ {
		second = append(second, makeMetric(t0.Add(time.Duration(i)*time.Second), 1, 178, i))
	}
	if err := s.Append(second); err != nil {
		t.Fatalf("Append(second) error = %v", err)
	}

	count, err := s.Count()
	if err != nil || count != 9 {
		t.Fatalf("Count() = %d, %v; want 9, nil", count, err)
	}

	// ReadBatch spanning disk (6 rows) + memory (1 row)
	rows, maxID, err := s.ReadBatch(7)
	if err != nil {
		t.Fatalf("ReadBatch(7) error = %v", err)
	}
	if len(rows) != 7 {
		t.Fatalf("ReadBatch(7) len = %d, want 7", len(rows))
	}
	for i, r := range rows {
		if r.Value.Int32 != int32(i+1) {
			t.Fatalf("row[%d].Value = %d, want %d", i, r.Value.Int32, i+1)
		}
	}

	if err := s.DeleteUpTo(maxID); err != nil {
		t.Fatalf("DeleteUpTo() error = %v", err)
	}

	// Remaining 2 rows from memory
	rows, maxID, err = s.ReadBatch(10)
	if err != nil {
		t.Fatalf("ReadBatch(remaining) error = %v", err)
	}
	if len(rows) != 2 || rows[0].Value.Int32 != 8 || rows[1].Value.Int32 != 9 {
		t.Fatalf("unexpected remaining rows: %+v", rows)
	}
	if err := s.DeleteUpTo(maxID); err != nil {
		t.Fatalf("DeleteUpTo(remaining) error = %v", err)
	}

	if err := s.Cleanup(); err != nil {
		t.Fatalf("Cleanup() error = %v", err)
	}
	if s.db != nil {
		t.Fatal("expected SQLite handle to be closed after draining disk rows and running Cleanup")
	}
}

func TestStoreSpillDuringInFlightReadBatch(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "buffer.db")

	s, err := OpenWithMaxMemoryRows(dbPath, 4)
	if err != nil {
		t.Fatalf("OpenWithMaxMemoryRows() error = %v", err)
	}
	defer s.Close()

	t0 := time.Now().UTC()
	// Append 3 rows (stays in memory)
	if err := s.Append([]wsql.CreateMetricsParams{
		makeMetric(t0, 1, 178, 1),
		makeMetric(t0.Add(time.Second), 1, 178, 2),
		makeMetric(t0.Add(2*time.Second), 1, 178, 3),
	}); err != nil {
		t.Fatalf("Append() error = %v", err)
	}

	// Syncer reads rows 1..3 while in memory
	rows, maxID, err := s.ReadBatch(10)
	if err != nil || len(rows) != 3 {
		t.Fatalf("ReadBatch() = %d, %v; want 3, nil", len(rows), err)
	}

	// Before DeleteUpTo, another Append pushes memory over maxMemRows and spills rows 1..5 to disk
	if err := s.Append([]wsql.CreateMetricsParams{
		makeMetric(t0.Add(3*time.Second), 1, 178, 4),
		makeMetric(t0.Add(4*time.Second), 1, 178, 5),
	}); err != nil {
		t.Fatalf("second Append() error = %v", err)
	}

	// DeleteUpTo(maxID) must delete rows 1..3 from disk cleanly without duplicating or dropping 4..5
	if err := s.DeleteUpTo(maxID); err != nil {
		t.Fatalf("DeleteUpTo() error = %v", err)
	}

	remaining, _, err := s.ReadBatch(10)
	if err != nil {
		t.Fatalf("ReadBatch(remaining) error = %v", err)
	}
	if len(remaining) != 2 || remaining[0].Value.Int32 != 4 || remaining[1].Value.Int32 != 5 {
		t.Fatalf("unexpected remaining rows after in-flight spill: %+v", remaining)
	}
}

func TestStoreEnforceMaxRowsAcrossDiskAndMemory(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "buffer.db")

	s, err := OpenWithMaxMemoryRows(dbPath, 5)
	if err != nil {
		t.Fatalf("OpenWithMaxMemoryRows() error = %v", err)
	}
	defer s.Close()

	t0 := time.Now().UTC()
	var batch1 []wsql.CreateMetricsParams
	for i := int32(1); i <= 6; i++ {
		batch1 = append(batch1, makeMetric(t0.Add(time.Duration(i)*time.Second), 1, 178, i))
	}
	if err := s.Append(batch1); err != nil {
		t.Fatalf("Append(batch1) error = %v", err)
	}
	var batch2 []wsql.CreateMetricsParams
	for i := int32(7); i <= 10; i++ {
		batch2 = append(batch2, makeMetric(t0.Add(time.Duration(i)*time.Second), 1, 178, i))
	}
	if err := s.Append(batch2); err != nil {
		t.Fatalf("Append(batch2) error = %v", err)
	}

	evicted, err := s.EnforceMaxRows(6)
	if err != nil || evicted != 4 {
		t.Fatalf("EnforceMaxRows(6) = %d, %v; want 4, nil", evicted, err)
	}

	evicted, err = s.EnforceMaxRows(2)
	if err != nil || evicted != 4 {
		t.Fatalf("EnforceMaxRows(2) = %d, %v; want 4, nil", evicted, err)
	}

	rows, _, err := s.ReadBatch(10)
	if err != nil {
		t.Fatalf("ReadBatch() error = %v", err)
	}
	if len(rows) != 2 || rows[0].Value.Int32 != 9 || rows[1].Value.Int32 != 10 {
		t.Fatalf("expected values [9 10], got %+v", rows)
	}
}
