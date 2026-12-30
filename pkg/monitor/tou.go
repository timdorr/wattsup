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
	"github.com/jackc/pgx/v5/pgtype"
)

const (
	firstTOUStart = 250
	touSlots      = 6
)

var errTOUExpired = errors.New("TOU command expired before write")

type touRequest struct {
	setting   string
	address   uint16
	value     int32
	expiresAt time.Time
	result    chan TOUResult
}

type TOUResult struct {
	Status        string
	PreviousValue pgtype.Int4
	Err           error
}

func validHHMM(value int32) bool {
	return value >= 0 && value <= 2359 && value%100 < 60
}

func touRegister(slot int16, setting string, value int32) (uint16, bool) {
	if slot < 1 || slot > touSlots {
		return 0, false
	}

	var base uint16
	switch {
	case setting == "start_time" && validHHMM(value):
		base = firstTOUStart
	case setting == "power" && value >= 0 && value <= 15000:
		base = 256
	case setting == "soc" && value >= 20 && value <= 100:
		base = 268
	case setting == "charge" && (value == 0 || value == 1):
		base = 274
	default:
		return 0, false
	}
	return base + uint16(slot-1), true
}

// Once accepted, the monitor owns the operation through the final readback.
func (m *Monitor) SetTOU(ctx context.Context, slot int16, setting string, value int32, expiresAt time.Time) TOUResult {
	if m.deviceID != 1 {
		return TOUResult{Status: "failed", Err: errors.New("TOU writes require master ID 1")}
	}
	address, ok := touRegister(slot, setting, value)
	if !ok {
		return TOUResult{Status: "failed", Err: fmt.Errorf("invalid TOU command: slot %d, %s=%d", slot, setting, value)}
	}
	if !time.Now().Before(expiresAt) {
		return TOUResult{Status: "failed", Err: errTOUExpired}
	}

	request := touRequest{
		setting:   setting,
		address:   address,
		value:     value,
		expiresAt: expiresAt,
		result:    make(chan TOUResult),
	}
	select {
	case m.touWrites <- request:
		return <-request.result
	case <-ctx.Done():
		return TOUResult{Status: "failed", Err: ctx.Err()}
	case <-time.After(time.Until(expiresAt)):
		return TOUResult{Status: "failed", Err: errTOUExpired}
	case <-time.After(2 * time.Second):
		return TOUResult{Status: "failed", Err: errors.New("master monitor unavailable")}
	}
}

func (m *Monitor) readTOU(address uint16, count int) ([]sql.CreateMetricsParams, error) {
	registers := make([]config.Register, count)
	for i := range registers {
		registers[i] = config.Register{Address: address + uint16(i), Encoding: "uint16"}
	}

	metrics := make([]sql.CreateMetricsParams, count)
	if err := m.read(registers, metrics); err != nil {
		return nil, fmt.Errorf("read register %d: %w", address, err)
	}
	return metrics, nil
}

// Only the boundary from slot 6 back to slot 1 wraps through midnight.
func validStarts(starts []sql.CreateMetricsParams, request touRequest) bool {
	previous := int32(-1)
	for _, start := range starts {
		value := start.Value.Int32
		if start.RegisterAddress.Int32 == int32(request.address) {
			value = request.value
		}
		if !validHHMM(value) || value <= previous {
			return false
		}
		previous = value
	}
	return true
}

// As with optional polling, a failed read requires reopening the port before
// the next sweep so a late FC03 reply cannot be mistaken for another register.
func (m *Monitor) applyTOU(ctx context.Context, request touRequest) (TOUResult, bool) {
	result := TOUResult{Status: "failed"}
	first, count := request.address, 1
	if request.setting == "start_time" {
		first, count = firstTOUStart, touSlots
	}

	settings, readErr := m.readTOU(first, count)
	if readErr != nil {
		result.Err = readErr
		return result, true
	}

	observed := settings[request.address-first]
	result.PreviousValue = observed.Value
	want := request.value
	switch request.setting {
	case "start_time":
		if !validStarts(settings, request) {
			result.Err = errors.New("TOU starts must be valid HHMM times in strictly increasing order")
			return result, false
		}
	case "charge":
		result.PreviousValue.Int32 &= 1
		// Bit 1 tracked Sell in slot 2. Treat it conservatively in every slot.
		if request.value == 1 && result.PreviousValue.Int32 == 0 && observed.Value.Int32&0x0002 != 0 {
			result.Err = errors.New("cannot enable Charge: slot flag bit 1 indicates a possible Sell conflict")
			return result, false
		}
		want = (observed.Value.Int32 &^ 1) | request.value
	case "soc":
		if observed.Value.Int32 < 20 || observed.Value.Int32 > 100 {
			result.Err = fmt.Errorf("invalid existing TOU SOC %d", observed.Value.Int32)
			return result, false
		}
	}

	if !time.Now().Before(request.expiresAt) {
		result.Err = errTOUExpired
		return result, false
	}
	if err := ctx.Err(); err != nil {
		result.Err = err
		return result, false
	}

	var writeErr error
	if observed.Value.Int32 != want {
		writeErr = m.client.writeTOU(request.address, uint16(want), request.expiresAt)
		if errors.Is(writeErr, errTOUExpired) {
			result.Err = writeErr
			return result, false
		}

		// After transmission, verify the full word even on expiry or a lost acknowledgement.
		settings, readErr = m.readTOU(request.address, 1)
		if readErr == nil {
			observed = settings[0]
		}
	}

	if readErr == nil && observed.Value.Int32 == want {
		result.Status = "applied"
		if writeErr != nil {
			log.WithError(writeErr).Warn("Confirmed TOU setting despite a write error")
		}
		if err := m.sink.Append([]sql.CreateMetricsParams{observed}); err != nil {
			log.WithError(err).Error("Failed to buffer TOU reading")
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

	result.Err = errors.Join(writeErr, fmt.Errorf("read back %d, expected %d", observed.Value.Int32, want))
	return result, false
}
