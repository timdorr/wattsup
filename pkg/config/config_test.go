package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func readConfig(t *testing.T, data string) (Config, error) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "wattsup.json")
	if err := os.WriteFile(path, []byte(data), 0600); err != nil {
		t.Fatal(err)
	}
	return Read(path)
}

const primary = `{
	"database":"postgresql://example/db",
	"devices":[{"id":1,"file":"port1"},{"id":2,"file":"port2"}],
	"registers":[{"name":"Watts","address":100}]`

const settings = `{"name":"Settings","interval":"1m","encoding":"uint16","devices":[2],
	"registers":[{"name":"Flags","address":0},{"address":13,"encoding":"int16"}]}`

func TestRead(t *testing.T) {
	cfg, err := readConfig(t, primary+"}")
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Database != "postgresql://example/db" || len(cfg.Devices) != 2 || len(cfg.RegisterGroups) != 0 ||
		len(cfg.Registers) != 1 || cfg.Registers[0] != (Register{Name: "Watts", Address: 100}) ||
		cfg.Buffer != (BufferConfig{}).WithDefaults() {
		t.Fatalf("legacy config changed: %+v", cfg)
	}

	cfg, err = readConfig(t, primary+`,
		"buffer":{"path":"spool.db","flush_interval":"3s"},
		"register_groups":[`+settings+`,
			{"name":"Mode","interval":"2h30m","registers":[{"address":65535}]}
		]}`)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Buffer.Path != "spool.db" || cfg.Buffer.FlushDuration() != 3*time.Second {
		t.Fatalf("buffer config changed: %+v", cfg.Buffer)
	}
	groups := cfg.RegisterGroups
	if len(groups) != 2 || groups[0].Interval != time.Minute || groups[0].Devices[0] != 2 ||
		groups[0].Encoding != "uint16" || groups[0].Registers[1].Encoding != "int16" ||
		groups[1].Interval != 150*time.Minute || groups[1].Devices != nil {
		t.Fatalf("unexpected groups: %+v", groups)
	}
}

func TestInvalidConfig(t *testing.T) {
	valid := primary + `,"register_groups":[` + settings + `]}`
	for _, tt := range []struct{ from, to, want string }{
		{`"database":`, `"buffer":{"flush_interval":"-1s"},"database":`, "flush_interval"},
		{`"1m"`, `"-1s"`, "interval"},
		{`"1m"`, `"0"`, "interval"},
		{`"1m"`, `"100ms"`, "interval"},
		{`"1m"`, `"daily"`, "interval"},
		{`"interval":"1m",`, "", "interval"},
		{`"uint16"`, `"float"`, "encoding"},
		{`"int16"`, `"float"`, "encoding"},
		{`"devices":[2]`, `"device":[2]`, "unknown field"},
		{`[2]`, `[]`, "devices"},
		{`[2]`, `[4]`, "device 4"},
		{`[2]`, `[2,2]`, "device 2"},
		{`"id":1`, `"id":2`, "duplicate"},
		{`"id":1`, `"id":0`, "Modbus"},
		{`"id":1`, `"id":256`, "Modbus"},
		{`"port1"`, `"port2"`, "serial port"},
		{`"address":13`, `"address":100`, "duplicate register 100"},
		{`"address":13`, `"address":0`, "duplicate register 0"},
		{`"address":13`, `"address":-1`, "uint16"},
		{`"address":13`, `"address":65536`, "uint16"},
		{`"address":13,`, "", "requires an address"},
		{`"address":13`, `"address":null`, "requires an address"},
		{settings, settings + "," + settings, "duplicate register group"},
		{settings, settings + `,{"name":"More","interval":"1m","registers":[{"address":13}]}`, "duplicate register 13"},
		{settings, `{"name":"Empty","interval":"1m","registers":[]}`, "at least one register"},
	} {
		t.Run(tt.to+" "+tt.want, func(t *testing.T) {
			_, err := readConfig(t, strings.Replace(valid, tt.from, tt.to, 1))
			if err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Fatalf("error = %v, expected %q", err, tt.want)
			}
		})
	}
}
