package cmd

import (
	"context"
	"os"
	"sync"

	"github.com/timdorr/wattsup/pkg/buffer"
	"github.com/timdorr/wattsup/pkg/config"
	"github.com/timdorr/wattsup/pkg/monitor"

	"github.com/apex/log"
	"github.com/apex/log/handlers/text"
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
		cfg, err := config.Read("wattsup.json")
		if err != nil {
			log.WithError(err).Error("Invalid wattsup.json")
			os.Exit(1)
		}
		if check, _ := cmd.Flags().GetBool("check-config"); check {
			log.Info("Configuration valid")
			return
		}

		ctx := setupSignalHandler()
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
		for _, device := range cfg.Devices {
			log.WithField("device", device).Infof("Starting monitor for device: %s", device.Name)

			client := monitor.NewModbusClient(device.File, device.ID)
			m, err := monitor.NewMonitor(device.Name, device.ID, cfg.Registers, client, store, cfg.RegisterGroups...)
			if err != nil {
				log.WithError(err).WithField("device", device.Name).Error("Failed to create monitor")
				continue
			}
			monitorsWG.Add(1)
			go func(mon *monitor.Monitor) {
				defer monitorsWG.Done()
				_ = mon.Start(ctx)
			}(m)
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

func Execute() {
	if err := rootCmd.Execute(); err != nil {
		os.Exit(1)
	}
}

func init() {
	rootCmd.SetHelpCommand(&cobra.Command{Hidden: true})

	rootCmd.Flags().Bool("check-config", false, "validate wattsup.json without connecting to devices or opening the buffer")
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
