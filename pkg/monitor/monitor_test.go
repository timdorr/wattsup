package monitor

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/timdorr/wattsup/pkg/config"
	"github.com/timdorr/wattsup/pkg/sql"
)

// Mock ModbusClient
type mockModbusClient struct {
	connectErr           error
	closeErr             error
	readHoldingRegsErr   error
	readHoldingRegsValue []byte
	connectCount         int
	closeCount           int
}

func (m *mockModbusClient) Connect() error {
	m.connectCount++
	return m.connectErr
}

func (m *mockModbusClient) Close() error {
	m.closeCount++
	return m.closeErr
}

func (m *mockModbusClient) ReadHoldingRegisters(address, quantity uint16) ([]byte, error) {
	if m.readHoldingRegsErr != nil {
		return nil, m.readHoldingRegsErr
	}
	return m.readHoldingRegsValue, nil
}

func (m *mockModbusClient) WriteOvernightSOC(uint16, time.Time) error {
	panic("unexpected write")
}

// Mock MetricSink
type mockMetricSink struct {
	appendErr error
	metrics   []sql.CreateMetricsParams
}

func (m *mockMetricSink) Append(metrics []sql.CreateMetricsParams) error {
	if m.appendErr != nil {
		return m.appendErr
	}
	m.metrics = append(m.metrics, metrics...)
	return nil
}

func TestReadAndStore(t *testing.T) {
	registers := []config.Register{
		{Name: "Reg1", Address: 100},
		{Name: "Reg2", Address: 101},
	}

	t.Run("success", func(t *testing.T) {
		client := &mockModbusClient{
			readHoldingRegsValue: []byte{0, 123}, // 123
		}
		sink := &mockMetricSink{}
		m := &Monitor{
			deviceName: "testDevice",
			deviceID:   1,
			registers:  registers,
			client:     client,
			sink:       sink,
		}

		err := m.readAndStore(t.Context())
		if err != nil {
			t.Fatalf("readAndStore() error = %v, wantErr nil", err)
		}
		if len(sink.metrics) != 2 {
			t.Fatalf("buffered %d metrics, want 2", len(sink.metrics))
		}
		if sink.metrics[0].Value.Int32 != 123 || sink.metrics[0].RegisterAddress.Int32 != 100 {
			t.Fatalf("unexpected first metric: %+v", sink.metrics[0])
		}
	})

	t.Run("modbus read error", func(t *testing.T) {
		client := &mockModbusClient{
			readHoldingRegsErr: errors.New("modbus error"),
		}
		sink := &mockMetricSink{}
		m := &Monitor{
			deviceName: "testDevice",
			deviceID:   1,
			registers:  registers,
			client:     client,
			sink:       sink,
		}

		err := m.readAndStore(t.Context())
		if err == nil {
			t.Fatal("readAndStore() error = nil, wantErr not nil")
		}
		if len(sink.metrics) != 0 {
			t.Fatalf("buffered %d metrics on read error, want 0", len(sink.metrics))
		}
	})

	t.Run("sink append error", func(t *testing.T) {
		client := &mockModbusClient{
			readHoldingRegsValue: []byte{0, 123},
		}
		sink := &mockMetricSink{
			appendErr: errors.New("buffer error"),
		}
		m := &Monitor{
			deviceName: "testDevice",
			deviceID:   1,
			registers:  registers,
			client:     client,
			sink:       sink,
		}

		err := m.readAndStore(t.Context())
		if err == nil {
			t.Fatal("readAndStore() error = nil, wantErr not nil")
		}
	})
}

func TestNewMonitor(t *testing.T) {
	t.Run("nil metric sink", func(t *testing.T) {
		client := &mockModbusClient{}
		_, err := NewMonitor("testDevice", 1, []config.Register{}, client, nil)
		if err == nil {
			t.Fatal("NewMonitor() error = nil, wantErr not nil")
		}
	})
}

func TestWatch(t *testing.T) {
	registers := []config.Register{
		{Name: "Reg1", Address: 100},
	}

	t.Run("context cancelled closes client", func(t *testing.T) {
		client := &mockModbusClient{
			readHoldingRegsValue: []byte{0, 123},
		}
		sink := &mockMetricSink{}
		m := &Monitor{
			deviceName: "testDevice",
			deviceID:   1,
			registers:  registers,
			client:     client,
			sink:       sink,
		}

		ctx, cancel := context.WithCancel(context.Background())
		cancel()

		err := m.watch(ctx)
		if err != nil {
			t.Fatalf("watch() error = %v, wantErr nil", err)
		}
		if client.closeCount != 1 {
			t.Fatalf("watch() closeCount = %d, want 1", client.closeCount)
		}
	})

	t.Run("read error closes client", func(t *testing.T) {
		client := &mockModbusClient{
			readHoldingRegsErr: errors.New("read failure"),
		}
		sink := &mockMetricSink{}
		m := &Monitor{
			deviceName: "testDevice",
			deviceID:   1,
			registers:  registers,
			client:     client,
			sink:       sink,
		}

		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()

		errChan := make(chan error, 1)
		go func() {
			errChan <- m.watch(ctx)
		}()

		err := <-errChan
		if err == nil {
			t.Fatal("watch() expected error, got nil")
		}
		if client.closeCount != 1 {
			t.Fatalf("watch() closeCount = %d, want 1", client.closeCount)
		}
	})
}

func TestStart(t *testing.T) {
	t.Run("context cancelled exits cleanly", func(t *testing.T) {
		client := &mockModbusClient{}
		sink := &mockMetricSink{}
		m := &Monitor{
			deviceName: "testDevice",
			deviceID:   1,
			registers:  nil,
			client:     client,
			sink:       sink,
		}

		ctx, cancel := context.WithCancel(context.Background())
		cancel()

		err := m.Start(ctx)
		if err != nil {
			t.Fatalf("Start() error = %v, want nil", err)
		}
	})

	t.Run("connect error exits on cancelled context", func(t *testing.T) {
		client := &mockModbusClient{
			connectErr: errors.New("connect failure"),
		}
		sink := &mockMetricSink{}
		m := &Monitor{
			deviceName: "testDevice",
			deviceID:   1,
			registers:  nil,
			client:     client,
			sink:       sink,
		}

		ctx, cancel := context.WithCancel(context.Background())
		go func() {
			cancel()
		}()

		err := m.Start(ctx)
		if err != nil {
			t.Fatalf("Start() error = %v, want nil", err)
		}
	})
}
