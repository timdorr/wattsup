package monitor

import (
	"context"
	"encoding/binary"
	"io"
	"slices"
	"testing"
	"testing/synctest"
	"time"

	"github.com/goburrow/modbus"
	"github.com/goburrow/serial"
)

func TestOvernightSOCHandoff(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		m := Monitor{deviceID: 1, socWrites: make(chan overnightSOCRequest)}
		start := time.Now()
		expiresAt := start.Add(30 * time.Second)
		for _, target := range []int16{-1, 19, 101} {
			if result := m.SetOvernightSOC(t.Context(), target, expiresAt); result.Status != "failed" || result.Err == nil {
				t.Fatalf("accepted %d", target)
			}
		}
		m.deviceID = 2
		if result := m.SetOvernightSOC(t.Context(), 85, expiresAt); result.Status != "failed" || time.Since(start) != 0 {
			t.Fatal("invalid requests must fail before handoff")
		}

		m.deviceID = 1
		result := m.SetOvernightSOC(t.Context(), 85, expiresAt)
		if result.Status != "failed" || time.Since(start) != 2*time.Second || len(m.socWrites) != 0 {
			t.Fatal("unavailable monitor must time out without queuing a write")
		}
	})
}

func TestOvernightSOCGuards(t *testing.T) {
	for _, tc := range []struct {
		name    string
		address uint16
		value   uint16
		status  string
	}{
		{"unchanged", 273, 85, "applied"},
		{"invalid target", 273, 101, "failed"},
		{"start", 255, 2200, "failed"},
		{"end", 250, 730, "failed"},
		{"charge disabled", 279, 2, "failed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			settings := map[uint16]uint16{255: 2300, 250: 700, 279: 1, 273: 75}
			settings[tc.address] = tc.value
			var reads int
			// pollingClient panics on any write.
			client := &pollingClient{read: func(address uint16) ([]byte, error) {
				reads++
				return binary.BigEndian.AppendUint16(nil, settings[address]), nil
			}}

			sink := &mockMetricSink{}
			m := Monitor{deviceID: 1, client: client, sink: sink}
			start := time.Now()
			result, reset := m.applyOvernightSOC(t.Context(), 85, start.Add(30*time.Second))
			if reset || result.Status != tc.status || (result.Err == nil) != (tc.status == "applied") {
				t.Fatalf("unexpected result: %+v", result)
			}
			if tc.status == "applied" {
				if reads != 4 || len(sink.metrics) != 1 {
					t.Fatalf("reads=%d metrics=%v", reads, sink.metrics)
				}
				sample := sink.metrics[0]
				if sample.RegisterAddress.Int32 != 273 || sample.Value.Int32 != 85 || !sample.Time.Valid || sample.Time.Time.Before(start) {
					t.Fatalf("unexpected preflight sample: %+v", sample)
				}
			} else if len(sink.metrics) != 0 {
				t.Fatal("published a target after failed validation")
			}
		})
	}
}

func TestOvernightSOCExpiry(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		// Preflight finishes at 15 ms. The RTU delay puts the earliest write at 20 ms.
		for _, lifetime := range []time.Duration{12 * time.Millisecond, 18 * time.Millisecond} {
			client := NewModbusClient("unused", 1).(*ModbusClientImpl)
			client.client = modbus.NewClient2(client.handler, frameTransport(func(frame []byte) ([]byte, error) {
				if frame[1] != 3 {
					t.Fatalf("expired command sent %x", frame)
				}
				address := binary.BigEndian.Uint16(frame[2:])
				word := map[uint16]uint16{255: 2300, 250: 700, 279: 1, 273: 75}[address]
				data := binary.BigEndian.AppendUint16([]byte{2}, word)
				return client.handler.Encode(&modbus.ProtocolDataUnit{FunctionCode: 3, Data: data})
			}))

			m := Monitor{deviceID: 1, client: client}
			result, reset := m.applyOvernightSOC(t.Context(), 85, time.Now().Add(lifetime))
			if reset || result.Status != "failed" || result.Err != errOvernightSOCExpired || result.PreviousSOC != 75 {
				t.Fatalf("expiry at %v: %+v", lifetime, result)
			}
		}
	})
}

func TestOvernightSOCWrite(t *testing.T) {
	rejected := &modbus.ModbusError{FunctionCode: 0x90, ExceptionCode: modbus.ExceptionCodeIllegalDataValue}
	for _, tc := range []struct {
		name     string
		writeErr error
		readback byte
		readErr  error
		status   string
	}{
		{"confirmed", nil, 100, nil, "applied"},
		{"lost acknowledgement", serial.ErrTimeout, 100, nil, "applied"},
		{"rejected", rejected, 20, nil, "failed"},
		{"mismatch", nil, 20, nil, "unverified"},
		{"lost readback", serial.ErrTimeout, 0, io.ErrUnexpectedEOF, "unverified"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				client := NewModbusClient("unused", 1).(*ModbusClientImpl)
				var last time.Time
				var reads []uint16
				var writes int
				client.client = modbus.NewClient2(client.handler, frameTransport(func(frame []byte) ([]byte, error) {
					if time.Since(last) < 5*time.Millisecond {
						t.Error("missing RTU inter-frame delay")
					}
					last = time.Now()

					if frame[1] == 16 {
						writes++
						want := []byte{1, 16, 0x01, 0x11, 0, 1, 2, 0, 100}
						if len(reads) != 4 || !slices.Equal(frame[:len(frame)-2], want) {
							t.Errorf("unexpected write: %x", frame)
						}
						if tc.writeErr != nil {
							return nil, tc.writeErr
						}
						return client.handler.Encode(&modbus.ProtocolDataUnit{FunctionCode: 16, Data: frame[2:6]})
					}

					if frame[0] != 1 || frame[1] != 3 || binary.BigEndian.Uint16(frame[4:]) != 1 {
						t.Errorf("unexpected read: %x", frame)
					}
					address := binary.BigEndian.Uint16(frame[2:])
					reads = append(reads, address)
					word := map[uint16]uint16{255: 2300, 250: 700, 279: 3, 273: 20}[address]
					if writes > 0 {
						if tc.readErr != nil {
							return nil, tc.readErr
						}
						word = uint16(tc.readback)
					}
					data := binary.BigEndian.AppendUint16([]byte{2}, word)
					return client.handler.Encode(&modbus.ProtocolDataUnit{FunctionCode: 3, Data: data})
				}))

				sink := &mockMetricSink{}
				m, err := NewMonitor("master", 1, nil, client, sink)
				if err != nil {
					t.Fatal(err)
				}
				ctx, cancel := context.WithCancel(t.Context())
				defer cancel()
				go m.watch(ctx)
				// The deadline falls between FC16 at 20 ms and readback at 25 ms.
				result := m.SetOvernightSOC(ctx, 100, time.Now().Add(22*time.Millisecond))
				cancel()
				synctest.Wait()

				if writes != 1 || !slices.Equal(reads, []uint16{255, 250, 279, 273, 273}) {
					t.Fatalf("writes=%d reads=%v", writes, reads)
				}
				if result.Status != tc.status || result.PreviousSOC != 20 || (result.Err == nil) != (tc.status == "applied") {
					t.Fatalf("unexpected result: %+v", result)
				}
				if tc.status != "applied" {
					if len(sink.metrics) != 0 {
						t.Fatal("published an unconfirmed target")
					}
					return
				}
				if len(sink.metrics) != 1 || sink.metrics[0].Value.Int32 != 100 ||
					sink.metrics[0].DeviceID.Int32 != 1 || sink.metrics[0].RegisterAddress.Int32 != 273 {
					t.Fatalf("unexpected telemetry: %+v", sink.metrics)
				}
			})
		})
	}
}
