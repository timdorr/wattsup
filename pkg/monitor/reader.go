package monitor

import (
	"context"
	"encoding/binary"
	"fmt"
	"time"

	"github.com/timdorr/wattsup/pkg/config"
	"github.com/timdorr/wattsup/pkg/sql"

	"github.com/apex/log"
	"github.com/jackc/pgx/v5/pgtype"
)

func (m *Monitor) readAndStore(ctx context.Context) error {
	metrics := make([]sql.CreateMetricsParams, len(m.registers))

	for i, reg := range m.registers {
		if ctx.Err() != nil {
			return nil
		}

		if err := m.read(m.registers[i:i+1], metrics[i:i+1]); err != nil {
			log.WithError(err).WithField("device", m.deviceName).WithField("register", reg.Name).Error("Failed to read register")
			return err
		}
	}

	if err := m.sink.Append(metrics); err != nil {
		log.WithField("metrics", metrics).WithError(err).Error("Failed to buffer metrics")
		return err
	}

	return nil
}

// read issues one FC03 request for a contiguous block, including singletons.
func (m *Monitor) read(registers []config.Register, metrics []sql.CreateMetricsParams) error {
	data, err := m.client.ReadHoldingRegisters(registers[0].Address, uint16(len(registers)))
	if err != nil {
		return err
	}
	if expected := len(registers) * 2; len(data) != expected {
		return fmt.Errorf("expected %d register bytes, got %d", expected, len(data))
	}

	now := time.Now()
	for i, reg := range registers {
		word := binary.BigEndian.Uint16(data[2*i:])
		value := int32(int16(word))
		if reg.Encoding == "uint16" {
			value = int32(word)
		}

		log.WithField("device", m.deviceName).WithField("register", reg.Name).Debugf("Read value: %d", value)

		metrics[i] = sql.CreateMetricsParams{
			Time:            pgtype.Timestamptz{Time: now, Valid: true},
			DeviceID:        pgtype.Int4{Int32: int32(m.deviceID), Valid: true},
			RegisterAddress: pgtype.Int4{Int32: int32(reg.Address), Valid: true},
			Value:           pgtype.Int4{Int32: value, Valid: true},
		}
	}
	return nil
}
