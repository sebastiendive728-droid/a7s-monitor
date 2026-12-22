package main

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"sync"
	"time"
	"unsafe"

	"github.com/ebitengine/purego"
	"github.com/ebitengine/purego/objc"
)

// USB cameras through Apple's ImageCaptureCore, which already owns the port on a Mac.
// All calls to it are made on the first thread, where its callbacks also arrive.

const usbSupported = true

func init() { runtime.LockOSThread() }

type usbDevice struct {
	id     objc.ID
	name   string
	key    string
	opened chan string
}

var usb struct {
	sync.Mutex
	started  bool
	delegate objc.ID
	devices  []*usbDevice
	next     int
	jobs     chan func()
}

var sel = objc.RegisterName

func text(id objc.ID) string {
	if id == 0 {
		return ""
	}
	return objc.Send[string](id, sel("UTF8String"))
}

func bytesOf(id objc.ID) []byte {
	if id == 0 {
		return nil
	}
	n := objc.Send[uint](id, sel("length"))
	p := objc.Send[unsafe.Pointer](id, sel("bytes"))
	if n == 0 || p == nil {
		return nil
	}
	return append([]byte{}, unsafe.Slice((*byte)(p), n)...)
}

func nsData(b []byte) objc.ID {
	var p unsafe.Pointer
	if len(b) > 0 {
		p = unsafe.Pointer(&b[0])
	}
	d := objc.ID(objc.GetClass("NSData")).Send(sel("dataWithBytes:length:"), p, uint(len(b)))
	runtime.KeepAlive(b)
	return d
}

// onMain runs fn on the first thread and waits for it.
func onMain(fn func()) {
	done := make(chan struct{})
	usb.jobs <- func() { fn(); close(done) }
	usb.delegate.Send(sel("performSelectorOnMainThread:withObject:waitUntilDone:"), sel("a7sRun:"), objc.ID(0), false)
	<-done
}

func deviceFor(id objc.ID) *usbDevice {
	usb.Lock()
	defer usb.Unlock()
	for _, d := range usb.devices {
		if d.id == id {
			return d
		}
	}
	return nil
}

func forgetDevice(id objc.ID) {
	usb.Lock()
	defer usb.Unlock()
	for i, d := range usb.devices {
		if d.id == id {
			usb.devices = append(usb.devices[:i:i], usb.devices[i+1:]...)
			return // kept retained: a late callback must not meet a freed camera
		}
	}
}

func answer(d *usbDevice, s string) {
	if d != nil {
		select {
		case d.opened <- s:
		default:
		}
	}
}

func startUSB() error {
	usb.jobs = make(chan func(), 64)
	if _, err := purego.Dlopen("/System/Library/Frameworks/ImageCaptureCore.framework/ImageCaptureCore", purego.RTLD_NOW|purego.RTLD_GLOBAL); err != nil {
		return err
	}
	m := func(name string, fn any) objc.MethodDef { return objc.MethodDef{Cmd: sel(name), Fn: fn} }
	ignore2 := func(_ objc.ID, _ objc.SEL, _, _ objc.ID) {}
	ignore1 := func(_ objc.ID, _ objc.SEL, _ objc.ID) {}
	ignore4 := func(_ objc.ID, _ objc.SEL, _, _, _, _ objc.ID) {}
	var protocols []*objc.Protocol
	for _, n := range []string{"ICDeviceBrowserDelegate", "ICCameraDeviceDelegate"} {
		if p := objc.GetProtocol(n); p != nil {
			protocols = append(protocols, p)
		}
	}
	class, err := objc.RegisterClass("A7SCameraDelegate", objc.GetClass("NSObject"), protocols, nil, []objc.MethodDef{
		m("a7sRun:", func(_ objc.ID, _ objc.SEL, _ objc.ID) {
			for {
				select {
				case fn := <-usb.jobs:
					fn()
				default:
					return
				}
			}
		}),
		m("deviceBrowser:didAddDevice:moreComing:", func(_ objc.ID, _ objc.SEL, _, dev objc.ID, _ bool) {
			dev.Send(sel("retain"))
			usb.Lock()
			usb.next++
			usb.devices = append(usb.devices, &usbDevice{id: dev, name: text(dev.Send(sel("name"))), key: strconv.Itoa(usb.next), opened: make(chan string, 1)})
			usb.Unlock()
		}),
		m("deviceBrowser:didRemoveDevice:moreGoing:", func(_ objc.ID, _ objc.SEL, _, dev objc.ID, _ bool) { forgetDevice(dev) }),
		m("didRemoveDevice:", func(_ objc.ID, _ objc.SEL, dev objc.ID) { forgetDevice(dev) }),
		m("device:didOpenSessionWithError:", func(_ objc.ID, _ objc.SEL, dev, e objc.ID) {
			if e != 0 {
				answer(deviceFor(dev), "The camera refused the connection. Unplug it, plug it back in and try again.")
			} else {
				answer(deviceFor(dev), "")
			}
		}),
		m("device:didCloseSessionWithError:", ignore2),
		m("cameraDevice:didAddItems:", ignore2),
		m("cameraDevice:didRemoveItems:", ignore2),
		m("cameraDevice:didRenameItems:", ignore2),
		m("cameraDevice:didReceivePTPEvent:", ignore2),
		m("cameraDevice:didReceiveThumbnail:forItem:error:", ignore4),
		m("cameraDevice:didReceiveMetadata:forItem:error:", ignore4),
		m("cameraDeviceDidChangeCapability:", ignore1),
		m("deviceDidBecomeReadyWithCompleteContentCatalog:", ignore1),
		m("cameraDeviceDidRemoveAccessRestriction:", ignore1),
		m("cameraDeviceDidEnableAccessRestriction:", ignore1),
	})
	if err != nil {
		return err
	}
	usb.delegate = objc.ID(class).Send(sel("new"))
	b := objc.ID(objc.GetClass("ICDeviceBrowser")).Send(sel("new"))
	b.Send(sel("setDelegate:"), usb.delegate)
	b.Send(sel("setBrowsedDeviceTypeMask:"), uint(0x1|0x100)) // cameras, plugged into this Mac
	b.Send(sel("start"))
	usb.started = true
	return nil
}

func listUSB() []found {
	usb.Lock()
	defer usb.Unlock()
	out := []found{}
	for _, d := range usb.devices {
		out = append(out, found{Kind: "usb", Name: d.name, Addr: d.key})
	}
	return out
}

func openUSB(key string) (transport, error) {
	var d *usbDevice
	usb.Lock()
	for _, x := range usb.devices {
		if x.key == key || key == "" {
			d = x
		}
	}
	usb.Unlock()
	if d == nil {
		return nil, errors.New("No camera found on the USB cable. Check that USB Connection is set to PC Remote and the camera is on.")
	}
	select {
	case <-d.opened:
	default:
	}
	var already bool
	onMain(func() {
		d.id.Send(sel("setDelegate:"), usb.delegate)
		if already = objc.Send[bool](d.id, sel("hasOpenSession")); !already {
			d.id.Send(sel("requestOpenSession"))
		}
	})
	if !already {
		select {
		case e := <-d.opened:
			if e != "" {
				return nil, errors.New(e)
			}
		case <-time.After(15 * time.Second):
			return nil, errors.New("The camera did not answer. Unplug it, plug it back in and try again.")
		}
	}
	t := &usbLink{dev: d, got: make(chan usbReply, 4)}
	t.block = objc.NewBlock(func(_ objc.Block, a, b, e objc.ID) {
		rc, tid, data, ok := ptpReply(bytesOf(a), bytesOf(b))
		select {
		case t.got <- usbReply{rc, tid, data, ok && e == 0}:
		default:
		}
	})
	return t, nil
}

type usbReply struct {
	rc   uint16
	tid  uint32
	data []byte
	ok   bool
}

type usbLink struct {
	dev   *usbDevice
	tid   uint32
	block objc.Block
	got   chan usbReply
}

func (t *usbLink) send(code uint16, params []uint32, out []byte) (uint16, []byte, error) {
	if deviceFor(t.dev.id) == nil {
		return 0, nil, errors.New("The camera was unplugged")
	}
	for len(t.got) > 0 { // an answer that came after we gave up on it
		<-t.got
	}
	t.tid++
	onMain(func() {
		var o objc.ID
		if out != nil {
			o = nsData(out)
		}
		t.dev.id.Send(sel("requestSendPTPCommand:outData:completion:"), nsData(ptpCommand(code, t.tid, params)), o, t.block)
	})
	select {
	case r := <-t.got:
		if !r.ok {
			return 0, nil, errors.New("The camera did not answer")
		}
		return r.rc, r.data, nil
	case <-time.After(20 * time.Second):
		return 0, nil, errors.New("The camera stopped answering")
	}
}

func (t *usbLink) close() { onMain(func() { t.dev.id.Send(sel("requestCloseSession")) }) }

func mainLoop(quit chan struct{}) {
	// If the USB part ever takes the app down while starting, leave it out next time.
	dir, _ := os.UserConfigDir()
	mark := filepath.Join(dir, "A7S Monitor", "usb-starting")
	if _, err := os.Stat(mark); err == nil {
		os.Remove(mark)
		<-quit
		return
	}
	os.WriteFile(mark, nil, 0o600)
	if startUSB() != nil {
		os.Remove(mark)
		<-quit
		return
	}
	time.AfterFunc(4*time.Second, func() { os.Remove(mark) })
	go func() {
		<-quit
		os.Remove(mark)
		time.Sleep(100 * time.Millisecond)
		os.Exit(0)
	}()
	loop := objc.ID(objc.GetClass("NSRunLoop")).Send(sel("mainRunLoop"))
	pools := objc.GetClass("NSAutoreleasePool")
	for {
		pool := objc.ID(pools).Send(sel("new"))
		until := objc.ID(objc.GetClass("NSDate")).Send(sel("dateWithTimeIntervalSinceNow:"), 1.0)
		loop.Send(sel("runUntilDate:"), until)
		pool.Send(sel("drain"))
	}
}
