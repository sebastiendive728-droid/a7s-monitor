package main

import (
	"encoding/hex"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// Sony cameras send to one computer only: the one whose ID they were given over USB, while connected
// as Mass Storage. The command below is the one Sony's own software used, as documented by sony-pm-alt.
// Nothing on the memory card is read or written.

// pairBlock is the 8 KB that carries the computer's name and ID.
func pairBlock(id []byte) []byte {
	b := make([]byte, 8192)
	copy(b, []byte{0x25, 1, 0, 0, 8})
	for i, c := range "A7S Mac" {
		b[17+i*2] = byte(c)
	}
	b[177] = 0x10
	copy(b[181:], id)
	return b
}

// pairCommand wraps Sony's command 0x7A for USB Mass Storage.
func pairCommand() []byte {
	b := make([]byte, 31)
	copy(b, "USBCA7S1")
	b[9] = 0x20 // 8192 bytes follow
	b[14] = 9
	b[15], b[16] = 0x7a, 4
	return b
}

func pairAccepted(b []byte) bool { return len(b) == 13 && string(b[:8]) == "USBSA7S1" && b[12] == 0 }

// storagePorts finds the memory card connection in a USB configuration: its number and two pipes.
func storagePorts(d []byte) (iface int, in, out byte, ok bool) {
	storage := false
	for i := 0; i+2 <= len(d) && d[i] >= 2 && i+int(d[i]) <= len(d); i += int(d[i]) {
		switch {
		case d[i+1] == 4 && d[i] >= 9: // an interface
			if in != 0 && out != 0 {
				return iface, in, out, true
			}
			storage = d[i+5] == 8 && d[i+7] == 0x50
			iface, in, out = int(d[i+2]), 0, 0
		case d[i+1] == 5 && d[i] >= 7 && storage && d[i+3]&3 == 2: // a bulk pipe
			if d[i+2]&0x80 != 0 {
				in = d[i+2]
			} else {
				out = d[i+2]
			}
		}
	}
	return iface, in, out, in != 0 && out != 0
}

// pair runs this app once more with administrator rights, which macOS requires to talk to a plugged-in drive directly.
func (s *server) pair() error {
	if _, err := hex.DecodeString(s.rx.idHex); err != nil || !usbSupported {
		return errors.New("Setting up Send to Computer works on the Mac only.")
	}
	es, _ := os.ReadDir(volumesDir())
	for _, e := range es { // the camera's card must be put away first
		root := filepath.Join(volumesDir(), e.Name())
		if e.Type()&os.ModeSymlink == 0 && isCard(root) {
			if b, _ := exec.Command("diskutil", "info", root).Output(); strings.Contains(strings.ToLower(string(b)), "sony") {
				if exec.Command("diskutil", "unmount", root).Run() != nil {
					return errors.New("The camera’s card is in use. Close anything that has it open, then try again.")
				}
			}
		}
	}
	self, err := os.Executable()
	if err != nil {
		return err
	}
	b, err := exec.Command("osascript", "-e", "on run argv", "-e",
		`do shell script quoted form of item 1 of argv & " -pair " & item 2 of argv & " 2>&1; true" with prompt "A7S Monitor needs to set up your camera over USB." with administrator privileges`,
		"-e", "end run", self, s.rx.idHex).CombinedOutput()
	return pairResult(string(b), err)
}

func pairResult(out string, err error) error {
	switch {
	case strings.Contains(out, "PAIR OK"):
		return nil
	case strings.Contains(out, "-128"):
		return errors.New("Not set up: the Mac password was not entered.")
	case strings.Contains(out, "PAIR none"):
		return errors.New("No camera found. On the camera: MENU, Setup, USB Connection, Mass Storage. Then unplug it and plug it in again.")
	case strings.Contains(out, "PAIR refused"):
		return errors.New("The camera did not accept the setup. Turn it off and on, plug it in again and try once more.")
	case strings.Contains(out, "PAIR "):
		return errors.New("The Mac could not reach the camera: " + strings.TrimSpace(out[strings.Index(out, "PAIR ")+5:]) + ". Unplug it, plug it in again and try once more.")
	case err != nil:
		return errors.New("The setup did not start. Try again.")
	}
	return errors.New("The camera did not answer the setup. Try again.")
}
