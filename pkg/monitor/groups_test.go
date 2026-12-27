package monitor

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"testing/synctest"
	"time"

	"github.com/timdorr/wattsup/pkg/buffer"
	"github.com/timdorr/wattsup/pkg/config"

	"github.com/goburrow/modbus"
)

type scriptedClient struct {
	mockModbusClient
	read func(uint16, uint16) ([]byte, error)
}

func (c *scriptedClient) ReadHoldingRegisters(address, quantity uint16) ([]byte, error) {
	return c.read(address, quantity)
}

func testMonitor(t *testing.T, client ModbusClient, sink MetricSink, groups ...config.RegisterGroup) *Monitor {
	t.Helper()
	m, err := NewMonitor("test", 1, []config.Register{{Address: 100}}, client, sink, groups...)
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func runFor(t *testing.T, m *Monitor, duration time.Duration) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), duration)
	defer cancel()
	if err := m.Start(ctx); err != nil {
		t.Fatal(err)
	}
}

func TestOptionalCadence(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		fast := config.RegisterGroup{
			Name: "Fast", Interval: 4 * time.Second, Devices: []int{1},
			Registers: []config.Register{{Address: 13}, {Address: 11}, {Address: 10}},
		}
		slow := config.RegisterGroup{
			Name: "Slow", Interval: 12 * time.Second,
			Registers: []config.Register{{Address: 14}},
		}
		if blocks := registerBlocks(2, []config.RegisterGroup{fast, slow}); len(blocks) != 1 || blocks[0].group != "Slow" {
			t.Fatalf("wrong blocks for device 2: %+v", blocks)
		}

		sink := &mockMetricSink{}
		start := time.Now()
		var sweeps, optional int
		var requests [][2]uint16
		client := &scriptedClient{read: func(address, count uint16) ([]byte, error) {
			requests = append(requests, [2]uint16{address, count})
			if address == 100 {
				want := time.Second + time.Duration(sweeps)*1350*time.Millisecond
				if elapsed := time.Since(start); elapsed != want {
					t.Fatalf("sweep %d at %v, expected %v", sweeps, elapsed, want)
				}
				sweeps++
				time.Sleep(350 * time.Millisecond)
			} else {
				if sink.metrics[len(sink.metrics)-1].RegisterAddress.Int32 != 100 {
					t.Fatal("optional read without a freshly buffered sweep")
				}
				optional += int(count)
				time.Sleep(60 * time.Millisecond)
			}
			return make([]byte, 2*count), nil
		}}

		runFor(t, testMonitor(t, client, sink, fast, slow), 16400*time.Millisecond)
		want := [][2]uint16{
			{100, 1}, {10, 2}, {100, 1}, {13, 1}, {100, 1}, {14, 1},
			{100, 1}, {10, 2}, {100, 1}, {13, 1}, {100, 1},
			{100, 1}, {10, 2}, {100, 1}, {13, 1}, {100, 1},
			{100, 1}, {10, 2}, {100, 1}, {13, 1}, {100, 1}, {14, 1},
		}
		if !slices.Equal(requests, want) || client.connectCount != 1 || client.closeCount != 1 {
			t.Fatalf("unexpected polling order or reconnect: %v, %+v", requests, client)
		}
		if len(sink.metrics) != sweeps+optional {
			t.Fatalf("unchanged observations dropped: %d rows, want %d", len(sink.metrics), sweeps+optional)
		}
	})
}

func TestMaximumBlockSize(t *testing.T) {
	group := config.RegisterGroup{Interval: time.Minute}
	for i := 0; i < 126; i++ {
		group.Registers = append(group.Registers, config.Register{Address: uint16(i)})
	}
	blocks := registerBlocks(1, []config.RegisterGroup{group})
	if len(blocks) != 2 || len(blocks[0].registers) != 125 || blocks[1].registers[0].Address != 125 {
		t.Fatalf("unexpected blocks: %+v", blocks)
	}
}

func TestReconnectSkipsMissedIntervals(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var requests []uint16
		client := &scriptedClient{read: func(address, count uint16) ([]byte, error) {
			requests = append(requests, address)
			if len(requests) == 5 {
				time.Sleep(80 * time.Second)
				return nil, errors.New("lost connection")
			}
			return []byte{0, 1}, nil
		}}
		group := config.RegisterGroup{
			Interval:  10 * time.Second,
			Registers: []config.Register{{Address: 10}, {Address: 13}},
		}
		runFor(t, testMonitor(t, client, &mockMetricSink{}, group), 89500*time.Millisecond)

		want := []uint16{100, 10, 100, 13, 100, 100, 10, 100, 13, 100, 100}
		if !slices.Equal(requests, want) || client.connectCount != 2 {
			t.Fatalf("unexpected requests after reconnect: %v, %+v", requests, client)
		}
	})
}

func TestOptionalFailures(t *testing.T) {
	illegalAddress := &modbus.ModbusError{FunctionCode: 0x83, ExceptionCode: modbus.ExceptionCodeIllegalDataAddress}
	for _, tt := range []struct {
		name       string
		reply      []byte
		err        error
		wait       time.Duration
		retry      time.Duration
		reconnects int
	}{
		{"unsupported", nil, illegalAddress, 0, 15 * time.Minute, 0},
		{"timeout", nil, os.ErrDeadlineExceeded, 3 * time.Second, 10 * time.Second, 1},
		{"short", []byte{0, 1}, nil, 0, 10 * time.Second, 1},
		{"long", make([]byte, 6), nil, 0, 10 * time.Second, 1},
		{"disconnected", nil, errors.New("port disconnected"), 0, 10 * time.Second, 1},
	} {
		t.Run(tt.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				start := time.Now()
				var requests []uint16
				sink := &mockMetricSink{}
				client := &scriptedClient{read: func(address, count uint16) ([]byte, error) {
					requests = append(requests, address)
					if address == 10 {
						time.Sleep(tt.wait)
						return tt.reply, tt.err
					}
					return []byte{0, 1}, nil
				}}
				group := config.RegisterGroup{
					Interval:  time.Minute,
					Registers: []config.Register{{Address: 10}, {Address: 11}, {Address: 13}},
				}
				m := testMonitor(t, client, sink, group)
				runFor(t, m, 1500*time.Millisecond+max(time.Second, tt.wait))

				if !slices.Equal(requests, []uint16{100, 10, 100, 13}) || client.connectCount != 1+tt.reconnects {
					t.Fatalf("failure disrupted polling or overlapped requests: %v, %+v", requests, client)
				}
				if next := m.optional[0].next.Sub(start); next != time.Second+tt.retry {
					t.Fatalf("unexpected retry at %s", next)
				}
				if len(sink.metrics) != 3 || sink.metrics[0].RegisterAddress.Int32 != 100 ||
					sink.metrics[1].RegisterAddress.Int32 != 100 || sink.metrics[2].RegisterAddress.Int32 != 13 {
					t.Fatalf("unexpected rows: %+v", sink.metrics)
				}
			})
		})
	}
}

func TestRetryBackoff(t *testing.T) {
	b := registerBlock{interval: time.Minute}
	now := time.Now()
	delays := []time.Duration{
		10 * time.Second, time.Minute, 2 * time.Minute, 4 * time.Minute,
		8 * time.Minute, 15 * time.Minute, 15 * time.Minute,
	}
	for _, delay := range delays {
		b.delayRetry(now, 0)
		if b.next.Sub(now) != delay {
			t.Fatalf("got retry in %s, want %s", b.next.Sub(now), delay)
		}
		now = b.next
	}
}

func TestCancelDuringOptionalRequest(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		start := time.Now()
		client := &scriptedClient{read: func(address, count uint16) ([]byte, error) {
			if address == 10 {
				time.Sleep(3 * time.Second)
				return nil, os.ErrDeadlineExceeded
			}
			return []byte{0, 1}, nil
		}}
		sink := &mockMetricSink{}
		group := config.RegisterGroup{Interval: time.Minute, Registers: []config.Register{{Address: 10}}}
		runFor(t, testMonitor(t, client, sink, group), 2*time.Second)
		if time.Since(start) != 4*time.Second || len(sink.metrics) != 1 || client.connectCount != 1 {
			t.Fatalf("in-flight request did not finish cleanly: %s, %+v, %+v", time.Since(start), client, sink.metrics)
		}
	})
}

func TestMalformedPrimary(t *testing.T) {
	for _, reply := range [][]byte{nil, {0}, {0, 1, 0, 2}} {
		sink := &mockMetricSink{}
		m := testMonitor(t, &mockModbusClient{readHoldingRegsValue: reply}, sink)
		if err := m.readAndStore(t.Context()); err == nil || len(sink.metrics) != 0 {
			t.Fatalf("invalid primary reply accepted: %v", reply)
		}
	}
}

type frameTransport func([]byte) ([]byte, error)

func (f frameTransport) Send(request []byte) ([]byte, error) { return f(request) }

func TestFC03ThroughSQLite(t *testing.T) {
	path := filepath.Join(t.TempDir(), "buffer.db")
	store, err := buffer.OpenWithMaxMemoryRows(path, 2)
	if err != nil {
		t.Fatal(err)
	}

	client := NewModbusClient("unused", 1).(*ModbusClientImpl)
	client.client = modbus.NewClient2(client.handler, frameTransport(func(request []byte) ([]byte, error) {
		if len(request) != 8 || request[0] != 1 || request[1] != 3 {
			t.Fatalf("unexpected RTU request: %x", request)
		}
		var data []byte
		switch {
		case slices.Equal(request[2:6], []byte{0, 100, 0, 1}):
			data = []byte{2, 0xff, 0xfe}
		case slices.Equal(request[2:6], []byte{0, 10, 0, 2}):
			data = []byte{4, 0xff, 0xff, 0x80, 0}
		default:
			t.Fatalf("unexpected address/count: %x", request)
		}
		return client.handler.Encode(&modbus.ProtocolDataUnit{FunctionCode: 3, Data: data})
	}))
	group := config.RegisterGroup{
		Interval:  time.Minute,
		Encoding:  "uint16",
		Registers: []config.Register{{Address: 10}, {Address: 11, Encoding: "int16"}},
	}
	m := testMonitor(t, client, store, group)
	if err := m.readAndStore(t.Context()); err != nil {
		t.Fatal(err)
	}
	if m.readOptional() {
		t.Fatal("unexpected optional read failure")
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}

	reopened, err := buffer.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	rows, _, err := reopened.ReadBatch(10)
	if err != nil || len(rows) != 3 {
		t.Fatalf("after restart: %v, %+v", err, rows)
	}
	for i, want := range []int32{-2, 65535, -32768} {
		row := rows[i]
		if row.Value.Int32 != want || row.DeviceID.Int32 != 1 || !row.Time.Valid {
			t.Fatalf("row %d: %+v, want %d", i, row, want)
		}
	}
	if !rows[1].Time.Time.Equal(rows[2].Time.Time) {
		t.Fatal("single response split across timestamps")
	}
}
