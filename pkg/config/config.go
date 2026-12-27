package config

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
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

func (r *Register) UnmarshalJSON(data []byte) error {
	// Address zero is valid, but a missing or null address must never request it.
	type register Register
	raw := struct {
		*register
		Address *uint16 `json:"address"`
	}{register: (*register)(r)}

	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&raw); err != nil {
		return err
	}
	if raw.Address == nil {
		return fmt.Errorf("register %q requires an address", r.Name)
	}
	r.Address = *raw.Address
	return nil
}

type RegisterGroup struct {
	Name      string        `json:"name"`
	Interval  time.Duration `json:"-"`
	Devices   []int         `json:"devices,omitempty"`
	Encoding  string        `json:"encoding,omitempty"`
	Registers []Register    `json:"registers"`
}

func (g *RegisterGroup) UnmarshalJSON(data []byte) error {
	type group RegisterGroup
	raw := struct {
		*group
		Interval string `json:"interval"`
	}{group: (*group)(g)}

	// In particular, a typo in devices must not select every inverter.
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&raw); err != nil {
		return fmt.Errorf("register group %q: %w", g.Name, err)
	}

	interval, err := time.ParseDuration(raw.Interval)
	if err != nil || interval < time.Second {
		return fmt.Errorf("register group %q: invalid interval %q, expected a duration of at least 1s", g.Name, raw.Interval)
	}
	g.Interval = interval
	return nil
}

func Read(path string) (Config, error) {
	file, err := os.ReadFile(path)
	if err != nil {
		return Config{}, err
	}

	var cfg Config
	if err := json.Unmarshal(file, &cfg); err != nil {
		return Config{}, err
	}
	if err := cfg.validate(); err != nil {
		return Config{}, err
	}
	cfg.Buffer = cfg.Buffer.WithDefaults()
	return cfg, nil
}

func validEncoding(encoding string) bool {
	return encoding == "" || encoding == "int16" || encoding == "uint16"
}

func (c Config) validate() error {
	if c.Buffer.FlushInterval != "" {
		if interval, err := time.ParseDuration(c.Buffer.FlushInterval); err != nil || interval <= 0 {
			return fmt.Errorf("invalid buffer flush_interval %q", c.Buffer.FlushInterval)
		}
	}
	if len(c.Devices) == 0 {
		return fmt.Errorf("at least one device is required")
	}

	devices := make(map[int]bool)
	ports := make(map[string]bool)
	for _, device := range c.Devices {
		if device.ID < 1 || device.ID > 247 || devices[device.ID] {
			return fmt.Errorf("invalid or duplicate Modbus device ID %d (expected 1-247)", device.ID)
		}
		if strings.TrimSpace(device.File) == "" {
			return fmt.Errorf("device %d requires a serial port file", device.ID)
		}

		// An offline port may not exist yet. Resolve aliases when possible.
		port, err := filepath.Abs(device.File)
		if err != nil {
			return fmt.Errorf("device %d serial port: %w", device.ID, err)
		}
		if resolved, err := filepath.EvalSymlinks(port); err == nil {
			port = resolved
		}
		if ports[port] {
			return fmt.Errorf("duplicate serial port %q", device.File)
		}
		devices[device.ID] = true
		ports[port] = true
	}

	addresses := make(map[uint16]string)
	checkRegisters := func(name string, registers []Register) error {
		if len(registers) == 0 {
			return fmt.Errorf("%s requires at least one register", name)
		}
		for _, reg := range registers {
			if previous, ok := addresses[reg.Address]; ok {
				return fmt.Errorf("%s: duplicate register %d already in %s", name, reg.Address, previous)
			}
			if !validEncoding(reg.Encoding) {
				return fmt.Errorf("%s: register %d has invalid encoding %q", name, reg.Address, reg.Encoding)
			}
			addresses[reg.Address] = name
		}
		return nil
	}
	if err := checkRegisters("primary telemetry", c.Registers); err != nil {
		return err
	}

	names := make(map[string]bool)
	for _, group := range c.RegisterGroups {
		if strings.TrimSpace(group.Name) == "" || names[group.Name] {
			return fmt.Errorf("missing or duplicate register group name %q", group.Name)
		}
		names[group.Name] = true
		if !validEncoding(group.Encoding) {
			return fmt.Errorf("register group %q: invalid encoding %q", group.Name, group.Encoding)
		}
		if group.Devices != nil && len(group.Devices) == 0 {
			return fmt.Errorf("register group %q: devices must be omitted or nonempty", group.Name)
		}

		seen := make(map[int]bool)
		for _, id := range group.Devices {
			if !devices[id] || seen[id] {
				return fmt.Errorf("register group %q: unknown or repeated device %d", group.Name, id)
			}
			seen[id] = true
		}
		if err := checkRegisters(group.Name, group.Registers); err != nil {
			return err
		}
	}
	return nil
}
