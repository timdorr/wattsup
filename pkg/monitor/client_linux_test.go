package monitor

import (
	"fmt"
	"testing"
	"testing/synctest"
	"time"

	"github.com/goburrow/modbus"
	"github.com/goburrow/serial"
	"golang.org/x/sys/unix"
)

func TestTimeoutRetry(t *testing.T) {
	// Use a pseudo-terminal so the real input flush runs without hardware.
	fd, err := unix.Open("/dev/ptmx", unix.O_RDWR|unix.O_NOCTTY, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer unix.Close(fd)
	if err := unix.IoctlSetPointerInt(fd, unix.TIOCSPTLCK, 0); err != nil {
		t.Fatal(err)
	}
	id, err := unix.IoctlGetInt(fd, unix.TIOCGPTN)
	if err != nil {
		t.Fatal(err)
	}

	client := NewModbusClient(fmt.Sprintf("/dev/pts/%d", id), 1).(*ModbusClientImpl)
	if err := client.Connect(); err != nil {
		t.Fatal(err)
	}
	defer client.Close()

	synctest.Test(t, func(t *testing.T) {
		var calls int
		var last time.Time
		client.client = modbus.NewClient2(client.handler, frameTransport(func(request []byte) ([]byte, error) {
			calls++
			if time.Since(last) < 5*time.Millisecond {
				t.Fatal("no inter-frame delay")
			}
			last = time.Now()
			if calls == 1 || calls > 3 {
				return nil, serial.ErrTimeout
			}
			return client.handler.Encode(&modbus.ProtocolDataUnit{FunctionCode: 3, Data: []byte{2, 0, 42}})
		}))

		if data, err := client.ReadHoldingRegisters(100, 1); err != nil || len(data) != 2 || data[1] != 42 {
			t.Fatalf("retry returned %v, %v", data, err)
		}
		if _, err := client.ReadHoldingRegisters(101, 1); err != nil {
			t.Fatal(err)
		}
		if _, err := client.ReadHoldingRegisters(102, 1); err != serial.ErrTimeout || calls != 5 {
			t.Fatalf("persistent timeout: err=%v, attempts=%d", err, calls)
		}
	})
}
