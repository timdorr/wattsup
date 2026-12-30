package monitor

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/timdorr/wattsup/pkg/config"
	"github.com/timdorr/wattsup/pkg/sql"

	"github.com/apex/log"
	"github.com/goburrow/modbus"
)

const overnightSOCRegister = 273

var errOvernightSOCExpired = errors.New("overnight SOC command expired before write")

type overnightSOCRequest struct {
	target    int16
	expiresAt time.Time
	result    chan OvernightSOCResult
}

type OvernightSOCResult struct {
	Status      string
	PreviousSOC int16
	Err         error
}

// SetOvernightSOC waits briefly for the monitor to accept the request. Once
// accepted, the monitor owns the operation through the final readback.
func (m *Monitor) SetOvernightSOC(ctx context.Context, target int16, expiresAt time.Time) OvernightSOCResult {
	if m.deviceID != 1 {
		return OvernightSOCResult{Status: "failed", Err: errors.New("overnight SOC requires master ID 1")}
	}
	if target < 20 || target > 100 {
		return OvernightSOCResult{Status: "failed", Err: fmt.Errorf("invalid overnight SOC target %d", target)}
	}
	if !time.Now().Before(expiresAt) {
		return OvernightSOCResult{Status: "failed", Err: errOvernightSOCExpired}
	}

	request := overnightSOCRequest{target: target, expiresAt: expiresAt, result: make(chan OvernightSOCResult)}
	select {
	case m.socWrites <- request:
		return <-request.result
	case <-ctx.Done():
		return OvernightSOCResult{Status: "failed", Err: ctx.Err()}
	case <-time.After(time.Until(expiresAt)):
		return OvernightSOCResult{Status: "failed", Err: errOvernightSOCExpired}
	case <-time.After(2 * time.Second):
		return OvernightSOCResult{Status: "failed", Err: errors.New("master monitor unavailable")}
	}
}

func (m *Monitor) readSetting(address uint16) (sql.CreateMetricsParams, error) {
	var metric [1]sql.CreateMetricsParams
	err := m.read([]config.Register{{Address: address, Encoding: "uint16"}}, metric[:])
	if err != nil {
		return metric[0], fmt.Errorf("read register %d: %w", address, err)
	}
	return metric[0], nil
}

// As with optional polling, a failed read requires reopening the port before
// the next sweep so a late FC03 reply cannot be mistaken for another register.
func (m *Monitor) applyOvernightSOC(ctx context.Context, target int16, expiresAt time.Time) (OvernightSOCResult, bool) {
	result := OvernightSOCResult{Status: "failed"}
	settings := make(map[uint16]sql.CreateMetricsParams)
	for _, address := range []uint16{255, 250, 279, overnightSOCRegister} {
		metric, err := m.readSetting(address)
		if err != nil {
			result.Err = err
			return result, true
		}
		settings[address] = metric
	}

	observed := settings[overnightSOCRegister]
	previous := observed.Value.Int32
	if previous < 20 || previous > 100 {
		result.Err = fmt.Errorf("invalid existing overnight SOC target %d", previous)
		return result, false
	}
	result.PreviousSOC = int16(previous)

	start, end, flags := settings[255].Value.Int32, settings[250].Value.Int32, settings[279].Value.Int32
	if start != 2300 || end != 700 || flags&1 == 0 {
		result.Err = fmt.Errorf("unexpected overnight schedule: start=%d end=%d flags=%d", start, end, flags)
		return result, false
	}
	if !time.Now().Before(expiresAt) {
		result.Err = errOvernightSOCExpired
		return result, false
	}
	if err := ctx.Err(); err != nil {
		result.Err = err
		return result, false
	}

	var writeErr, readErr error
	if result.PreviousSOC != target {
		writeErr = m.client.WriteOvernightSOC(uint16(target), expiresAt)
		if errors.Is(writeErr, errOvernightSOCExpired) {
			result.Err = writeErr
			return result, false
		}

		// After transmission, verify even if the command expires or the acknowledgement times out.
		observed, readErr = m.readSetting(overnightSOCRegister)
	}

	if readErr == nil && observed.Value.Int32 == int32(target) {
		result.Status = "applied"
		if writeErr != nil {
			log.WithError(writeErr).Warn("Confirmed overnight SOC despite a write error")
		}
		if err := m.sink.Append([]sql.CreateMetricsParams{observed}); err != nil {
			log.WithError(err).Error("Failed to buffer overnight SOC readback")
		}
		return result, false
	}

	result.Status = "unverified"
	var exception *modbus.ModbusError
	if errors.As(writeErr, &exception) && exception.FunctionCode == 0x80|modbus.FuncCodeWriteMultipleRegisters {
		switch exception.ExceptionCode {
		case modbus.ExceptionCodeIllegalFunction, modbus.ExceptionCodeIllegalDataAddress,
			modbus.ExceptionCodeIllegalDataValue, modbus.ExceptionCodeServerDeviceBusy:
			result.Status = "failed"
		}
	}

	if readErr != nil {
		result.Err = errors.Join(writeErr, readErr)
		return result, true
	}

	result.Err = errors.Join(writeErr, fmt.Errorf("read back %d, expected %d", observed.Value.Int32, target))
	return result, false
}
