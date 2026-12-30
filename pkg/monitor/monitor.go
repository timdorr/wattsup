package monitor

import (
	"context"
	"errors"
	"time"

	"github.com/timdorr/wattsup/pkg/config"
	"github.com/timdorr/wattsup/pkg/sql"

	"github.com/apex/log"
)

type ModbusClient interface {
	Connect() error
	Close() error
	ReadHoldingRegisters(address, quantity uint16) (results []byte, err error)
	WriteOvernightSOC(target uint16, expiresAt time.Time) error
}

type MetricSink interface {
	Append(metrics []sql.CreateMetricsParams) error
}

type Monitor struct {
	deviceName string
	deviceID   int
	registers  []config.Register
	optional   []registerBlock
	client     ModbusClient
	sink       MetricSink
	socWrites  chan overnightSOCRequest
}

func NewMonitor(deviceName string, id int, registers []config.Register, client ModbusClient,
	sink MetricSink, groups ...config.RegisterGroup) (*Monitor, error) {
	if sink == nil {
		return nil, errors.New("metric sink is nil")
	}
	return &Monitor{
		deviceName: deviceName,
		deviceID:   id,
		registers:  registers,
		optional:   registerBlocks(id, groups),
		client:     client,
		sink:       sink,
		socWrites:  make(chan overnightSOCRequest),
	}, nil
}

func (m *Monitor) Start(ctx context.Context) error {
	log.WithField("name", m.deviceName).Info("Starting monitor...")

	for {
		select {
		case <-ctx.Done():
			return nil
		default:
		}

		err := m.client.Connect()
		if err != nil {
			log.WithError(err).WithField("device", m.deviceName).Error("Failed to connect")

			select {
			case <-ctx.Done():
				return nil
			case <-time.After(5 * time.Second):
			}

			continue
		}

		err = m.watch(ctx)
		if err == nil {
			return nil
		}

		log.WithError(err).WithField("device", m.deviceName).Warn("Monitor stopped unexpectedly, reconnecting...")

		select {
		case <-ctx.Done():
			return nil
		case <-time.After(2 * time.Second):
		}
	}
}

func (m *Monitor) watch(ctx context.Context) error {
	defer m.client.Close()

	const interval = time.Second
	tick := time.NewTimer(interval)
	defer tick.Stop()

	reconnect := false
	for {
		requests := m.socWrites
		if reconnect {
			requests = nil
		}

		select {
		case <-ctx.Done():
			log.WithField("device", m.deviceName).Info("Stopping monitor...")
			return nil
		case request := <-requests:
			result, resetPort := m.applyOvernightSOC(ctx, request.target, request.expiresAt)
			request.result <- result
			if resetPort {
				_ = m.client.Close()
				reconnect = true
			}
			continue
		case <-tick.C:
		}

		if ctx.Err() != nil {
			return nil
		}
		if reconnect {
			if err := m.client.Connect(); err != nil {
				return err
			}
		}
		if err := m.readAndStore(ctx); err != nil {
			return err
		}

		if ctx.Err() != nil {
			return nil
		}

		// Start the usual idle period before the optional request. All reads
		// finish synchronously, even if the port timeout exceeds this delay.
		tick.Reset(interval)
		reconnect = m.readOptional()
		if reconnect && ctx.Err() == nil {
			_ = m.client.Close()
		}
	}
}
