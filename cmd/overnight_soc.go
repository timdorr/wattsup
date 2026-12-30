package cmd

import (
	"context"
	"errors"
	"strconv"
	"time"

	"github.com/timdorr/wattsup/pkg/monitor"
	"github.com/timdorr/wattsup/pkg/sql"

	"github.com/apex/log"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

const overnightSOCChannel = "wattsup_overnight_soc"

func listenOvernightSOC(ctx context.Context, pool *pgxpool.Pool, master *monitor.Monitor) error {
	conn, err := pgx.ConnectConfig(ctx, pool.Config().ConnConfig)
	if err != nil {
		return err
	}
	defer conn.Close(context.Background())

	if _, err := conn.Exec(ctx, "LISTEN "+overnightSOCChannel); err != nil {
		return err
	}
	log.Info("Listening for overnight SOC commands")

	queries := sql.New(pool)
	for {
		notification, err := conn.WaitForNotification(ctx)
		if err != nil {
			return err
		}
		id, err := strconv.ParseInt(notification.Payload, 10, 64)
		if err != nil || id <= 0 {
			continue
		}

		// The pool commits the claim before the monitor touches the serial port.
		claimCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		command, err := queries.ClaimOvernightSOCCommand(claimCtx, id)
		cancel()
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			log.WithError(err).WithField("id", id).Error("Failed to claim overnight SOC command")
			continue
		}

		result := master.SetOvernightSOC(ctx, command.TargetSoc, command.ExpiresAt.Time)
		params := sql.CompleteOvernightSOCCommandParams{
			ID:          command.ID,
			Status:      result.Status,
			PreviousSoc: pgtype.Int2{Int16: result.PreviousSOC, Valid: result.PreviousSOC != 0},
		}
		if result.Err != nil {
			params.Error = pgtype.Text{String: result.Err.Error(), Valid: true}
		}

		if err := queries.CompleteOvernightSOCCommand(ctx, params); err != nil {
			log.WithError(err).WithField("id", id).WithField("status", result.Status).Error("Failed to record overnight SOC result")
		}
	}
}
