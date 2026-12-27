package monitor

import (
	"context"
	"os"
	"slices"
	"testing"
	"testing/synctest"
	"time"

	"github.com/timdorr/wattsup/pkg/config"

	"github.com/goburrow/modbus"
)

type pollingClient struct {
	mockModbusClient
	read func(uint16) ([]byte, error)
}

func (c *pollingClient) ReadHoldingRegisters(address, _ uint16) ([]byte, error) {
	return c.read(address)
}

func pollGroups(t *testing.T, duration time.Duration, client *pollingClient,
	groups ...config.RegisterGroup) map[int32][]time.Duration {
	t.Helper()
	sink := &mockMetricSink{}
	m, err := NewMonitor("test", 1, []config.Register{{Address: 100}}, client, sink, groups...)
	if err != nil {
		t.Fatal(err)
	}

	start := time.Now()
	ctx, cancel := context.WithTimeout(t.Context(), duration)
	defer cancel()
	if err := m.Start(ctx); err != nil {
		t.Fatal(err)
	}

	times := make(map[int32][]time.Duration)
	var previous int32
	for _, row := range sink.metrics {
		address := row.RegisterAddress.Int32
		if address != 100 && previous != 100 {
			t.Fatal("optional reads must follow a buffered primary sweep")
		}
		times[address] = append(times[address], row.Time.Time.Sub(start))
		previous = address
	}
	return times
}

func TestOptionalCadence(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		fast := config.RegisterGroup{Interval: "4s", Registers: []config.Register{{Address: 10}}}
		slow := config.RegisterGroup{Interval: "8s", Registers: []config.Register{{Address: 11}}}
		client := &pollingClient{read: func(address uint16) ([]byte, error) {
			if address == 100 {
				time.Sleep(350 * time.Millisecond)
			} else {
				time.Sleep(60 * time.Millisecond)
			}
			return []byte{0, 1}, nil
		}}

		times := pollGroups(t, 12500*time.Millisecond, client, fast, slow)
		if len(times[100]) != 9 || len(times[10]) != 3 || len(times[11]) != 2 {
			t.Fatalf("unexpected observations: %v", times)
		}
		for i, elapsed := range times[100] {
			want := time.Duration(i+1) * 1350 * time.Millisecond
			if elapsed != want {
				t.Fatalf("primary sweep at %v, want %v", elapsed, want)
			}
		}
	})
}

func TestOptionalRecovery(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		illegal := &modbus.ModbusError{FunctionCode: 0x83, ExceptionCode: modbus.ExceptionCodeIllegalDataAddress}
		var unsupported, attempts int
		client := &pollingClient{read: func(address uint16) ([]byte, error) {
			switch address {
			case 10:
				unsupported++
				return nil, illegal
			case 13:
				attempts++
				switch attempts {
				case 1:
					return nil, os.ErrDeadlineExceeded
				case 2:
					return nil, nil // short response
				}
			}
			return []byte{0, 1}, nil
		}}

		group := config.RegisterGroup{
			Interval:  "1m",
			Registers: []config.Register{{Address: 10}, {Address: 13}},
		}
		times := pollGroups(t, 75500*time.Millisecond, client, group)

		// The exception keeps the connection open. Both transport errors
		// require a reconnect, with retries after ten seconds and one minute.
		if unsupported != 1 || attempts != 3 || client.connectCount != 3 {
			t.Fatalf("unsupported=%d attempts=%d connections=%d", unsupported, attempts, client.connectCount)
		}
		if len(times[100]) != 75 || !slices.Equal(times[13], []time.Duration{72 * time.Second}) {
			t.Fatalf("expected 75 primary sweeps and recovery at 72s, got %v", times)
		}
	})
}

func TestRetryBackoff(t *testing.T) {
	b := registerBlock{interval: time.Minute, backoff: 10 * time.Second}
	now := time.Now()
	for _, minutes := range []int{1, 2, 4, 8, 15, 15} {
		b.delayRetry(now, 0)
		if got := b.next.Sub(now); got != time.Duration(minutes)*time.Minute {
			t.Fatalf("retry in %s, want %dm", got, minutes)
		}
	}
}

func TestCancelDuringOptionalRead(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		client := &pollingClient{read: func(address uint16) ([]byte, error) {
			if address == 10 {
				time.Sleep(3 * time.Second)
				return nil, os.ErrDeadlineExceeded
			}
			return []byte{0, 1}, nil
		}}
		start := time.Now()
		group := config.RegisterGroup{Interval: "1m", Registers: []config.Register{{Address: 10}}}
		times := pollGroups(t, 2*time.Second, client, group)
		if time.Since(start) != 4*time.Second || len(times[100]) != 1 || client.closeCount != 1 {
			t.Fatal("cancellation must wait for the pending request before closing")
		}
	})
}

type frameTransport func([]byte) ([]byte, error)

func (f frameTransport) Send(request []byte) ([]byte, error) { return f(request) }

func TestOptionalFC03(t *testing.T) {
	groups := []config.RegisterGroup{{
		Interval: "1m", Devices: []int{1}, Encoding: "uint16",
		Registers: []config.Register{{Address: 13}, {Address: 11, Encoding: "int16"}, {Address: 10}},
	}}
	blocks := registerBlocks(1, groups)
	if len(registerBlocks(2, groups)) != 0 || len(blocks) != 2 || blocks[1].registers[0].Address != 13 {
		t.Fatalf("wrong blocks for device selection or gap: %+v", blocks)
	}

	client := NewModbusClient("unused", 1).(*ModbusClientImpl)
	client.client = modbus.NewClient2(client.handler, frameTransport(func(request []byte) ([]byte, error) {
		if len(request) != 8 || !slices.Equal(request[:6], []byte{1, 3, 0, 10, 0, 2}) {
			t.Fatalf("expected FC03 for addresses 10–11, got %x", request)
		}
		return client.handler.Encode(&modbus.ProtocolDataUnit{FunctionCode: 3, Data: []byte{4, 0xff, 0xff, 0x80, 0}})
	}))

	sink := &mockMetricSink{}
	m := Monitor{client: client, sink: sink, optional: blocks}
	if m.readOptional() || len(sink.metrics) != 2 {
		t.Fatal("expected both adjacent registers from one read")
	}
	a, b := sink.metrics[0], sink.metrics[1]
	if a.Value.Int32 != 65535 || b.Value.Int32 != -32768 || !a.Time.Time.Equal(b.Time.Time) {
		t.Fatalf("invalid decoded values or timestamps: %+v", sink.metrics)
	}
}
