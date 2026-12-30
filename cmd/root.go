package cmd

import (
	"context"
	"errors"
	"os"
	"strconv"
	"sync"
	"time"

	"github.com/timdorr/wattsup/pkg/buffer"
	"github.com/timdorr/wattsup/pkg/config"
	"github.com/timdorr/wattsup/pkg/monitor"
	"github.com/timdorr/wattsup/pkg/sql"

	"github.com/apex/log"
	"github.com/apex/log/handlers/text"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/spf13/cobra"
	"github.com/spf13/viper"
)

var rootCmd = &cobra.Command{
	Use:   "wattsup",
	Short: "A monitoring tool for Sol-Ark 15 inverters",
	CompletionOptions: cobra.CompletionOptions{
		DisableDefaultCmd: true,
	},
	Run: func(cmd *cobra.Command, args []string) {
		ctx := setupSignalHandler()

		cfg := config.GetConfig()

		log.Info("⚡⚡⚡ Starting WattsUp ⚡⚡⚡")

		store, err := buffer.OpenWithMaxMemoryRows(cfg.Buffer.Path, cfg.Buffer.MaxMemoryRows)
		if err != nil {
			log.WithError(err).WithField("path", cfg.Buffer.Path).Error("Failed to open local buffer")
			os.Exit(1)
		}

		pool, err := pgxpool.New(context.Background(), cfg.Database)
		if err != nil {
			log.WithError(err).Error("Failed to create database pool")
			_ = store.Close()
			os.Exit(1)
		}
		defer pool.Close()

		syncerCtx, cancelSyncer := context.WithCancel(context.Background())
		syncer := buffer.NewSyncer(store, buffer.NewPGRemoteWriter(pool), buffer.SyncerConfig{
			BatchSize:     cfg.Buffer.BatchSize,
			FlushInterval: cfg.Buffer.FlushDuration(),
			MaxRows:       cfg.Buffer.MaxRows,
		})

		var syncerWG sync.WaitGroup
		syncerWG.Add(1)
		go func() {
			defer syncerWG.Done()
			syncer.Run(syncerCtx)
		}()

		var monitorsWG sync.WaitGroup
		var master *monitor.Monitor
		var masterCount int
		for _, device := range cfg.Devices {
			log.WithField("device", device).Infof("Starting monitor for device: %s", device.Name)

			client := monitor.NewModbusClient(device.File, device.ID)
			m, err := monitor.NewMonitor(device.Name, device.ID, cfg.Registers, client, store, cfg.RegisterGroups...)
			if err != nil {
				log.WithError(err).WithField("device", device.Name).Error("Failed to create monitor")
				continue
			}

			if device.ID == 1 {
				masterCount++
				master = m
			}
			monitorsWG.Go(func() { _ = m.Start(ctx) })
		}

		if masterCount == 1 {
			monitorsWG.Go(func() {
				if err := listenTOU(ctx, pool, master); err != nil && ctx.Err() == nil {
					log.WithError(err).Error("TOU listener stopped, writes disabled until restart")
				}
			})
		} else {
			log.Error("TOU writes disabled: expected exactly one monitor with device ID 1")
		}

		<-ctx.Done()
		monitorsWG.Wait()
		cancelSyncer()
		syncerWG.Wait()
		if err := store.Close(); err != nil {
			log.WithError(err).Warn("Error closing local buffer")
		}
		log.Info("⚡⚡⚡ WattsUp stopped ⚡⚡⚡")
	},
}

func listenTOU(ctx context.Context, pool *pgxpool.Pool, master *monitor.Monitor) error {
	const channel = "wattsup_tou"

	conn, err := pgx.ConnectConfig(ctx, pool.Config().ConnConfig)
	if err != nil {
		return err
	}
	defer conn.Close(context.Background())

	if _, err := conn.Exec(ctx, "LISTEN "+channel); err != nil {
		return err
	}
	log.Info("Listening for TOU commands")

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
		command, err := queries.ClaimTOUCommand(claimCtx, id)
		cancel()
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			log.WithError(err).WithField("id", id).Error("Failed to claim TOU command")
			continue
		}

		result := master.SetTOU(ctx, command.Slot, command.Setting, command.Value, command.ExpiresAt.Time)
		params := sql.CompleteTOUCommandParams{
			ID:            command.ID,
			Status:        result.Status,
			PreviousValue: result.PreviousValue,
		}
		if result.Err != nil {
			params.Error = pgtype.Text{String: result.Err.Error(), Valid: true}
		}

		resultCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		err = queries.CompleteTOUCommand(resultCtx, params)
		cancel()
		if err != nil {
			log.WithError(err).WithField("id", id).WithField("status", result.Status).Error("Failed to record TOU result")
		}
	}
}

func Execute() {
	if err := rootCmd.Execute(); err != nil {
		os.Exit(1)
	}
}

func init() {
	rootCmd.SetHelpCommand(&cobra.Command{Hidden: true})

	rootCmd.PersistentFlags().BoolP("verbose", "v", false, "enable verbose output")
	viper.BindPFlag("verbose", rootCmd.PersistentFlags().Lookup("verbose"))

	cobra.OnInitialize(initConfig)
}

func initConfig() {
	if viper.GetBool("verbose") {
		log.SetLevel(log.DebugLevel)
	} else {
		log.SetLevel(log.InfoLevel)
	}
	log.SetHandler(text.New(os.Stdout))
}
