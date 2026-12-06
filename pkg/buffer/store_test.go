package buffer

import (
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
