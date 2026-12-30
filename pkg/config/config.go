package config

import (
	"encoding/json"
	"os"
	"time"
)

const (
	DefaultBufferPath          = "buffer.db"
	DefaultBufferBatchSize     = 5000
	DefaultBufferFlushInterval = time.Second
	DefaultBufferMaxRows       = 5_000_000
	DefaultBufferMaxMemoryRows = 100_000
)

type Config struct {
	Database       string          `json:"database"`
	Buffer         BufferConfig    `json:"buffer"`
	Devices        []Device        `json:"devices"`
	Registers      []Register      `json:"registers"`
	RegisterGroups []RegisterGroup `json:"register_groups"`

	AllowOvernightSOCWrites bool `json:"allow_overnight_soc_writes"`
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
	Name     string `json:"name"`
	Address  uint16 `json:"address"`
	Encoding string `json:"encoding,omitempty"`
}

type RegisterGroup struct {
	Name      string     `json:"name"`
	Interval  string     `json:"interval"`
	Devices   []int      `json:"devices,omitempty"`
	Encoding  string     `json:"encoding,omitempty"`
	Registers []Register `json:"registers"`
}

func GetConfig() Config {
	file, err := os.ReadFile("wattsup.json")
	if err != nil {
		panic(err)
	}

	var cfg Config
	if err := json.Unmarshal(file, &cfg); err != nil {
		panic(err)
	}

	cfg.Buffer = cfg.Buffer.WithDefaults()
	return cfg
}
