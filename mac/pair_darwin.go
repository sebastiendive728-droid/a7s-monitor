package main

import (
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"unsafe"

	"github.com/ebitengine/purego"
)

// runPair is the part that runs with administrator rights. It uses libusb to borrow the camera from macOS for a moment.
func runPair(idHex string) string {
	id, err := hex.DecodeString(idHex)
	if err != nil || len(id) != 16 {
		return "bad id"
	}
	self, _ := os.Executable()
	lib, err := purego.Dlopen(filepath.Join(filepath.Dir(self), "..", "Frameworks", "libusb-1.0.dylib"), purego.RTLD_NOW)
	if err != nil {
		return "the USB part of the app is missing"
	}
	var (
		start     func(*uintptr) int32
		list      func(uintptr, *unsafe.Pointer) int
		describe  func(uintptr, *[18]byte) int32
		open      func(uintptr, *uintptr) int32
		control   func(uintptr, uint8, uint8, uint16, uint16, *byte, uint16, uint32) int32
		detach    func(uintptr, int32) int32
		attach    func(uintptr, int32) int32
		claim     func(uintptr, int32) int32
		release   func(uintptr, int32) int32
		bulk      func(uintptr, uint8, *byte, int32, *int32, uint32) int32
		clear     func(uintptr, uint8) int32
		shut      func(uintptr)
		errorName func(int32) string
	)
	for n, f := range map[string]any{"init": &start, "get_device_list": &list, "get_device_descriptor": &describe, "open": &open, "control_transfer": &control,
		"detach_kernel_driver": &detach, "attach_kernel_driver": &attach, "claim_interface": &claim, "release_interface": &release, "bulk_transfer": &bulk, "clear_halt": &clear, "close": &shut, "error_name": &errorName} {
		purego.RegisterLibFunc(f, lib, "libusb_"+n)
	}
	var ctx uintptr
	if r := start(&ctx); r != 0 {
		return errorName(r)
	}
	var devs unsafe.Pointer
	count := list(ctx, &devs)
	why := "none"
	for i := 0; i < count; i++ {
		dev := *(*uintptr)(unsafe.Add(devs, i*8))
		var d [18]byte
		if describe(dev, &d) != 0 || d[8] != 0x4c || d[9] != 0x05 { // Sony
			continue
		}
		var h uintptr
		if r := open(dev, &h); r != 0 {
			why = "open " + errorName(r)
			continue
		}
		conf := make([]byte, 512)
		n := control(h, 0x80, 6, 0x0200, 0, &conf[0], 512, 2000)
		iface, in, out, ok := storagePorts(conf[:max(n, 0)])
		if !ok { // plugged in, but not as Mass Storage
			shut(h)
			continue
		}
		detach(h, int32(iface))
		if r := claim(h, int32(iface)); r != 0 {
			shut(h)
			return "claim " + errorName(r)
		}
		send := func(b []byte) int32 { var n int32; return bulk(h, out, &b[0], int32(len(b)), &n, 5000) }
		answer, got := make([]byte, 13), int32(0)
		r := send(pairCommand())
		if r == 0 {
			r = send(pairBlock(id))
		}
		if r == 0 || r == -9 { // -9: the camera cut the block short, and still owes an answer
			if r == -9 {
				clear(h, out)
			}
			if r = bulk(h, in, &answer[0], 13, &got, 5000); r == -9 {
				clear(h, in)
				r = bulk(h, in, &answer[0], 13, &got, 5000)
			}
		}
		release(h, int32(iface))
		attach(h, int32(iface))
		shut(h)
		if r != 0 {
			return fmt.Sprint("send ", errorName(r))
		}
		if !pairAccepted(answer[:got]) {
			return "refused"
		}
		return "OK"
	}
	return why
}
