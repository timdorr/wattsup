package sql

import (
	"errors"
	"os"
	"testing"

	"github.com/jackc/pgx/v5"
)

func TestClaimOvernightSOCCommand(t *testing.T) {
	url := os.Getenv("WATTSUP_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("set WATTSUP_TEST_DATABASE_URL to a migrated test database")
	}

	ctx := t.Context()
	conn, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)

	// Shadow the real table without copying its notification trigger.
	_, err = conn.Exec(ctx, `
		SET search_path TO pg_temp;
		CREATE TEMP TABLE overnight_soc_commands (LIKE public.overnight_soc_commands INCLUDING ALL);
		INSERT INTO pg_temp.overnight_soc_commands (target_soc, created_at)
		VALUES (80, now() - interval '30 seconds')`)
	if err != nil {
		t.Fatal(err)
	}

	queries := New(conn)
	if _, err := queries.ClaimOvernightSOCCommand(ctx, 1); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("expired command: %v", err)
	}

	_, err = conn.Exec(ctx, "INSERT INTO pg_temp.overnight_soc_commands (target_soc) VALUES (85), (90)")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := queries.ClaimOvernightSOCCommand(ctx, 2); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("superseded command: %v", err)
	}

	cmd, err := queries.ClaimOvernightSOCCommand(ctx, 3)
	if err != nil || cmd.ID != 3 || cmd.TargetSoc != 90 {
		t.Fatalf("latest command: %+v, %v", cmd, err)
	}
	if _, err := queries.ClaimOvernightSOCCommand(ctx, 3); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("duplicate command: %v", err)
	}
}
