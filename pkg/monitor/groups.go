package monitor

import (
	"cmp"
	"errors"
	"slices"
	"time"

	"github.com/timdorr/wattsup/pkg/config"
	"github.com/timdorr/wattsup/pkg/sql"

	"github.com/apex/log"
	"github.com/goburrow/modbus"
)

type registerBlock struct {
	group     string
	registers []config.Register
	interval  time.Duration
	next      time.Time
	backoff   time.Duration
}

func registerBlocks(id int, groups []config.RegisterGroup) []registerBlock {
	const maxWords = 125 // FC03 limit

	var blocks []registerBlock
	for _, group := range groups {
		if group.Devices != nil && !slices.Contains(group.Devices, id) {
			continue
		}

		interval, err := time.ParseDuration(group.Interval)
		if err != nil || interval < time.Second {
			panic("invalid interval for register group " + group.Name + ": " + group.Interval)
		}

		registers := slices.Clone(group.Registers)
		slices.SortFunc(registers, func(a, b config.Register) int {
			return cmp.Compare(a.Address, b.Address)
		})
		for i := range registers {
			if registers[i].Encoding == "" {
				registers[i].Encoding = group.Encoding
			}
		}

		// Group boundaries and holes always start a new request.
		for len(registers) > 0 {
			n := 1
			for n < len(registers) && n < maxWords && registers[n].Address == registers[n-1].Address+1 {
				n++
			}
			blocks = append(blocks, registerBlock{
				group:     group.Name,
				registers: registers[:n],
				interval:  interval,
			})
			registers = registers[n:]
		}
	}
	return blocks
}

// readOptional runs at most one due block per completed sweep. Keep deadlines
// across reconnects and schedule from the actual attempt, skipping missed runs.
// Return true if the port needs reopening before the next primary sweep.
func (m *Monitor) readOptional() bool {
	now := time.Now()
	var block *registerBlock
	for i := range m.optional {
		candidate := &m.optional[i]
		if !candidate.next.After(now) && (block == nil || candidate.next.Before(block.next)) {
			block = candidate
		}
	}
	if block == nil {
		return false
	}

	metrics := make([]sql.CreateMetricsParams, len(block.registers))
	if err := m.read(block.registers, metrics); err != nil {
		var exception *modbus.ModbusError
		var code byte
		if errors.As(err, &exception) && exception.FunctionCode == 0x80|modbus.FuncCodeReadHoldingRegisters {
			code = exception.ExceptionCode
		}
		block.delayRetry(now, code)
		log.WithError(err).WithFields(log.Fields{
			"device":   m.deviceName,
			"group":    block.group,
			"address":  block.registers[0].Address,
			"retry_in": block.next.Sub(now),
		}).Warn("Failed to read optional registers")

		// A valid exception is a complete reply. Otherwise discard any
		// partial frame before sending the next primary request.
		return code == 0
	}

	block.next = now.Add(block.interval)
	block.backoff = 0
	if err := m.sink.Append(metrics); err != nil {
		log.WithError(err).WithField("device", m.deviceName).WithField("group", block.group).Error("Failed to buffer optional registers")
	}
	return false
}

func (b *registerBlock) delayRetry(now time.Time, code byte) {
	const maxBackoff = 15 * time.Minute

	switch {
	case code >= modbus.ExceptionCodeIllegalFunction && code <= modbus.ExceptionCodeIllegalDataValue:
		b.backoff = maxBackoff
	case b.backoff == 0:
		// Allow a single early retry for a transient failure.
		b.backoff = 10 * time.Second
		b.next = now.Add(b.backoff)
		return
	default:
		b.backoff = min(maxBackoff, max(time.Minute, b.backoff*2))
	}
	b.next = now.Add(max(b.interval, b.backoff))
}
