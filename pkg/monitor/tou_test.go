package monitor

import (
	"context"
	"encoding/binary"
	"io"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/goburrow/modbus"
	"github.com/goburrow/serial"
)

func TestTOURegister(t *testing.T) {
	for _, tc := range []struct {
		slot    int16
		setting string
		value   int32
		address uint16 // zero means invalid
	}{
		{1, "start_time", 0, 250}, {6, "start_time", 2359, 255},
		{2, "power", 12345, 257}, {6, "power", 15000, 261},
		{1, "soc", 20, 268}, {6, "soc", 100, 273},
		{1, "charge", 0, 274}, {6, "charge", 1, 279},
		{0, "soc", 85, 0}, {7, "soc", 85, 0}, {1, "sell", 1, 0},
		{1, "soc", 19, 0}, {1, "soc", 101, 0}, {1, "charge", 2, 0},
		{2, "power", -1, 0}, {2, "power", 15001, 0},
		{3, "start_time", 760, 0}, {3, "start_time", 2400, 0},
	} {
		address, ok := touRegister(tc.slot, tc.setting, tc.value)
		if address != tc.address || ok != (tc.address != 0) {
			t.Errorf("%+v: got address %d, valid=%t", tc, address, ok)
		}
	}
}

func TestTOUHandoff(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		m := Monitor{deviceID: 2, touWrites: make(chan touRequest)}
		start := time.Now()
		expires := start.Add(30 * time.Second)
		if result := m.SetTOU(t.Context(), 1, "soc", 85, expires); result.Status != "failed" || time.Since(start) != 0 {
			t.Fatal("a follower must reject the command before handoff")
		}

		m.deviceID = 1
		result := m.SetTOU(t.Context(), 1, "soc", 85, expires)
		if result.Status != "failed" || time.Since(start) != 2*time.Second || len(m.touWrites) != 0 {
			t.Fatal("an unavailable master must time out without queuing a write")
		}
	})
}

func TestTOUStartOrder(t *testing.T) {
	client := &pollingClient{read: func(address uint16) ([]byte, error) {
		if address != 250 {
			t.Fatalf("expected all six starts from 250, got %d", address)
		}
		var data []byte
		for _, start := range []uint16{0, 700, 1000, 1400, 1900, 2300} {
			data = binary.BigEndian.AppendUint16(data, start)
		}
		return data, nil
	}}
	m := Monitor{deviceID: 1, client: client, sink: &mockMetricSink{}}
	for _, tc := range []struct {
		value  int32
		status string
	}{{700, "failed"}, {1430, "failed"}, {1000, "applied"}} {
		request := touRequest{setting: "start_time", address: 252, value: tc.value, expiresAt: time.Now().Add(time.Second)}
		result, reset := m.applyTOU(t.Context(), request)
		if reset || result.Status != tc.status || result.PreviousValue.Int32 != 1000 {
			t.Fatalf("start %d: %+v", tc.value, result)
		}
	}
}

func TestTOUExpiry(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		// Expire during the read, then during the mandatory gap before FC16.
		for _, lifetime := range []time.Duration{time.Millisecond, 5 * time.Millisecond} {
			client := NewModbusClient("unused", 1).(*ModbusClientImpl)
			client.client = modbus.NewClient2(client.handler, frameTransport(func(frame []byte) ([]byte, error) {
				if frame[1] != 3 {
					t.Fatalf("expired command sent %x", frame)
				}
				time.Sleep(3 * time.Millisecond)
				return client.handler.Encode(&modbus.ProtocolDataUnit{FunctionCode: 3, Data: []byte{2, 0, 75}})
			}))

			m := Monitor{deviceID: 1, client: client}
			request := touRequest{setting: "soc", address: 273, value: 85, expiresAt: time.Now().Add(lifetime)}
			result, reset := m.applyTOU(t.Context(), request)
			if reset || result.Status != "failed" || result.Err != errTOUExpired {
				t.Fatalf("expiry at %v: %+v", lifetime, result)
			}
		}
	})
}

func TestTOUCharge(t *testing.T) {
	rejected := &modbus.ModbusError{FunctionCode: 0x90, ExceptionCode: modbus.ExceptionCodeIllegalDataValue}
	for _, tc := range []struct {
		name     string
		before   uint16
		value    int32
		write    bool
		readback uint16
		writeErr error
		readErr  error
		status   string
	}{
		{"unchanged", 0x8043, 1, false, 0x8043, nil, nil, "applied"},
		{"Sell conflict", 0x8042, 1, false, 0, nil, nil, "failed"},
		{"disable", 0x8043, 0, true, 0x8042, nil, nil, "applied"},
		{"lost acknowledgement", 0x8040, 1, true, 0x8041, serial.ErrTimeout, nil, "applied"},
		{"rejected", 0x8040, 1, true, 0x8040, rejected, nil, "failed"},
		{"other bits changed", 0x8040, 1, true, 1, nil, nil, "unverified"},
		{"lost readback", 0x8040, 1, true, 0, serial.ErrTimeout, io.ErrUnexpectedEOF, "unverified"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				client := NewModbusClient("unused", 1).(*ModbusClientImpl)
				var calls []byte
				var last time.Time
				client.client = modbus.NewClient2(client.handler, frameTransport(func(frame []byte) ([]byte, error) {
					if time.Since(last) < 5*time.Millisecond {
						t.Error("missing RTU inter-frame delay")
					}
					last = time.Now()
					calls = append(calls, frame[1])
					if frame[1] == 16 {
						want := []byte{1, 16, 0x01, 0x17, 0, 1, 2, 0x80, byte(tc.before) ^ 1}
						if !slices.Equal(frame[:len(frame)-2], want) {
							t.Errorf("unexpected write: %x", frame)
						}
						if tc.writeErr != nil {
							return nil, tc.writeErr
						}
						return client.handler.Encode(&modbus.ProtocolDataUnit{FunctionCode: 16, Data: frame[2:6]})
					}

					if !slices.Equal(frame[:6], []byte{1, 3, 0x01, 0x17, 0, 1}) {
						t.Errorf("unexpected read: %x", frame)
					}
					word := tc.before
					if len(calls) > 1 {
						if tc.readErr != nil {
							return nil, tc.readErr
						}
						word = tc.readback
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
				go m.watch(ctx)
				// Expiry between the write and readback must not interrupt verification.
				result := m.SetTOU(ctx, 6, "charge", tc.value, time.Now().Add(7*time.Millisecond))
				cancel()
				synctest.Wait()

				want := []byte{3}
				if tc.write {
					want = []byte{3, 16, 3}
				}
				if !slices.Equal(calls, want) || result.Status != tc.status || !result.PreviousValue.Valid ||
					result.PreviousValue.Int32 != int32(tc.before&1) || (result.Err == nil) != (tc.status == "applied") {
					t.Fatalf("calls=%v result=%+v", calls, result)
				}
				if tc.status != "applied" {
					if !tc.write && !strings.Contains(result.Err.Error(), "Sell") {
						t.Fatalf("missing Sell conflict: %v", result.Err)
					}
					if len(sink.metrics) != 0 {
						t.Fatal("published an unconfirmed setting")
					}
					return
				}
				if len(sink.metrics) != 1 || sink.metrics[0].Value.Int32 != int32(tc.readback) ||
					sink.metrics[0].DeviceID.Int32 != 1 || sink.metrics[0].RegisterAddress.Int32 != 279 ||
					!sink.metrics[0].Time.Time.Equal(last) {
					t.Fatalf("unexpected telemetry: %+v", sink.metrics)
				}
			})
		})
	}
}
