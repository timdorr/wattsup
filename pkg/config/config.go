package config

import (
	"encoding/json"
	"os"
	"time"

	"github.com/apex/log"
)

const (
	DefaultBufferPath          = "buffer.db"
	DefaultBufferBatchSize     = 5000
	DefaultBufferFlushInterval = time.Second
	DefaultBufferMaxRows       = 5_000_000
	DefaultBufferMaxMemoryRows = 100_000
)

type Config struct {
	Database  string       `json:"database"`
	Buffer    BufferConfig `json:"buffer"`
	Devices   []Device     `json:"devices"`
	Registers []Register   `json:"registers"`
}

type BufferConfig struct {
	Path          string `json:"path"`
	BatchSize     int    `json:"batch_size"`
	FlushInterval string `json:"flush_interval"`
	MaxRows       int64  `json:"max_rows"`
	MaxMemoryRows int    `json:"max_memory_rows"`
}

func (b BufferConfig) WithDefaults() BufferConfig {
	if b.Path == "" {
		b.Path = DefaultBufferPath
	}
	if b.BatchSize <= 0 {
		b.BatchSize = DefaultBufferBatchSize
	}
	if b.FlushInterval == "" {
		b.FlushInterval = DefaultBufferFlushInterval.String()
	}
	if b.MaxRows <= 0 {
		b.MaxRows = DefaultBufferMaxRows
	}
	if b.MaxMemoryRows <= 0 {
		b.MaxMemoryRows = DefaultBufferMaxMemoryRows
	}
	return b
}

func (b BufferConfig) FlushDuration() time.Duration {
	if b.FlushInterval == "" {
		return DefaultBufferFlushInterval
	}
	d, err := time.ParseDuration(b.FlushInterval)
	if err != nil || d <= 0 {
		return DefaultBufferFlushInterval
	}
	return d
}

type Device struct {
	Name string `json:"name"`
	File string `json:"file"`
	ID   int    `json:"id"`
}

type Register struct {
	Name    string `json:"name"`
	Address uint16 `json:"address"`
}

func GetConfig() Config {
	file, err := os.ReadFile("wattsup.json")
	if err != nil {
		log.WithError(err).Error("Error reading config file")
		os.Exit(1)
	}
	var config Config

	if err := json.Unmarshal(file, &config); err != nil {
		log.WithError(err).Error("Error reading config")
	}
	config.Buffer = config.Buffer.WithDefaults()
	return config
}
