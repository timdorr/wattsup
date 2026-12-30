package monitor

import (
	"encoding/binary"
	"errors"
	"time"

	"github.com/apex/log"
	"github.com/goburrow/modbus"
	"github.com/goburrow/serial"
	"golang.org/x/sys/unix"
)

// RTU needs 3.5 silent characters between frames at 9600 baud.
const frameDelay = 5 * time.Millisecond

type ModbusClientImpl struct {
	handler     *modbus.RTUClientHandler
	client      modbus.Client
	nextRequest time.Time
}

func NewModbusClient(portFileName string, id int) ModbusClient {
	handler := modbus.NewRTUClientHandler(portFileName)
	handler.BaudRate = 9600
	handler.DataBits = 8
	handler.Parity = "N"
	handler.Timeout = 500 * time.Millisecond

	// The monitor owns the entire connection lifecycle. A background idle
	// timer must not close this port during a read or reconnect.
	handler.IdleTimeout = 0
	handler.SlaveId = byte(id)

	return &ModbusClientImpl{
		handler: handler,
		client:  modbus.NewClient(handler),
	}
}

func (m *ModbusClientImpl) Connect() error {
	_ = m.handler.Close()
	return m.handler.Connect()
}

func (m *ModbusClientImpl) Close() error {
	return m.handler.Close()
}

func (m *ModbusClientImpl) ReadHoldingRegisters(address, quantity uint16) ([]byte, error) {
	time.Sleep(time.Until(m.nextRequest))
	data, err := m.client.ReadHoldingRegisters(address, quantity)
	if errors.Is(err, serial.ErrTimeout) {
		data, err = m.retry(address, quantity)
	}
	m.nextRequest = time.Now().Add(frameDelay)
	return data, err
}

func (m *ModbusClientImpl) WriteOvernightSOC(target uint16, expiresAt time.Time) error {
	if m.handler.SlaveId != 1 || target < 20 || target > 100 {
		return errors.New("invalid master or overnight SOC target")
	}

	time.Sleep(time.Until(m.nextRequest))
	if !time.Now().Before(expiresAt) {
		return errOvernightSOCExpired
	}

	_, err := m.client.WriteMultipleRegisters(overnightSOCRegister, 1, binary.BigEndian.AppendUint16(nil, target))
	m.nextRequest = time.Now().Add(frameDelay)
	return err
}

func (m *ModbusClientImpl) retry(address, quantity uint16) ([]byte, error) {
	// The Modbus driver owns its descriptor. Flush the same tty's input
	// queue without closing the connection or starting another client.
	fd, err := unix.Open(m.handler.Address, unix.O_RDONLY|unix.O_NONBLOCK|unix.O_NOCTTY|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, err
	}
	defer unix.Close(fd)

	time.Sleep(25 * time.Millisecond)
	if err := unix.IoctlSetInt(fd, unix.TCFLSH, unix.TCIFLUSH); err != nil {
		return nil, err
	}
	data, err := m.client.ReadHoldingRegisters(address, quantity)
	if err != nil {
		return nil, err
	}

	// FC03 replies omit the register address. Let a duplicate arrive
	// and discard it before reading a different register.
	time.Sleep(50 * time.Millisecond)
	if err := unix.IoctlSetInt(fd, unix.TCFLSH, unix.TCIFLUSH); err != nil {
		return nil, err
	}

	log.WithField("device", m.handler.SlaveId).WithField("address", address).Info("Recovered serial timeout")
	return data, nil
}
