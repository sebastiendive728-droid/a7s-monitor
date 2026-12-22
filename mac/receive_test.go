package main

import (
	"bytes"
	"encoding/hex"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestPairing(t *testing.T) {
	id, _ := hex.DecodeString("0000000000000000ffff0a0b0c0d0e0f")
	b, c := pairBlock(id), pairCommand()
	if len(b) != 8192 || hex.EncodeToString(b[:5]) != "2501000008" || hex.EncodeToString(b[177:197]) != "10000000"+hex.EncodeToString(id) {
		t.Fatal("block")
	}
	if hex.EncodeToString(c) != "5553424341375331002000000000097a040000000000000000000000000000" {
		t.Fatal("command", hex.EncodeToString(c))
	}
	// one configuration: still image first, then mass storage with interrupt, in and out pipes
	conf, _ := hex.DecodeString("09022e00020100c0fa" + "0904000001060101000705810200020" + "0" + "0904010003080650000705830301000a" + "0705820200020007050302000200")
	if n, in, out, ok := storagePorts(conf); !ok || n != 1 || in != 0x82 || out != 3 {
		t.Fatal(n, in, out, ok)
	}
	if _, _, _, ok := storagePorts(conf[:25]); ok {
		t.Fatal("took a camera in MTP for a drive")
	}
	if pairResult("PAIR OK\n", nil) != nil || !strings.Contains(pairResult("PAIR none", nil).Error(), "Mass Storage") || !strings.Contains(pairResult("execution error: User canceled. (-128)", io.EOF).Error(), "password") {
		t.Fatal("result")
	}
}

func TestBrokenDownload(t *testing.T) {
	h := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", strconv.Itoa(1<<20))
		w.Write(make([]byte, 1000))
	}))
	defer h.Close()
	s := &server{media: t.TempDir(), dir: t.TempDir(), client: h.Client(), anyCam: true}
	s.rx.log, s.rx.arrived = map[string]received{}, map[string]int64{}
	err := s.take("A.MP4", "k", 1<<20, time.Time{}, func(w io.Writer) error {
		return s.download("127.0.0.1", upItem{name: "A.MP4", url: h.URL + "/x"}, w)
	})
	if err == nil || len(s.rx.log) != 0 {
		t.Fatal("kept half a clip")
	}
	if s.download("192.168.122.1", upItem{url: h.URL}, io.Discard) == nil {
		t.Fatal("followed another address")
	}
}

func TestAnnounced(t *testing.T) {
	h := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, "<manufacturer>Sony Corporation</manufacturer>")
	}))
	defer h.Close()
	s := &server{client: h.Client(), anyCam: true}
	s.rx.seen, s.rx.rest = map[string]time.Time{}, map[string]time.Time{}
	msg := "NOTIFY * HTTP/1.1\r\nLOCATION: " + h.URL + "/desc.xml\r\nNT: urn:microsoft-com:service:MtpNullService:1\r\nNTS: ssdp:alive\r\n\r\n"
	s.heardSender([]byte(strings.Replace(msg, "alive", "byebye", 1)))
	if s.rx.sending("127.0.0.1") {
		t.Fatal("goodbye taken for hello")
	}
	s.heardSender([]byte(msg))
	if !s.rx.sending("127.0.0.1") {
		t.Fatal("not noticed")
	}
}

func TestBigFile(t *testing.T) { // pieces go straight to the file, and a closing packet may carry data
	a, b := net.Pipe()
	go func() {
		readPacket(b)
		b.Write(packet(9, make([]byte, 12)))
		for range 300 {
			b.Write(packet(10, append([]byte{1, 0, 0, 0}, bytes.Repeat([]byte{7}, 1<<20)...)))
		}
		b.Write(packet(12, []byte{1, 0, 0, 0, 7}))
		b.Write(packet(7, []byte{1, 0x20, 1, 0, 0, 0}))
	}()
	n := &tally{}
	rc, err := (&ptpip{cmd: a}).fetch(0x1009, []uint32{1}, n)
	if err != nil || rc != 0x2001 || n.n != 300<<20+1 {
		t.Fatal(rc, err, n.n)
	}
}

type tally struct{ n int }

func (t *tally) Write(b []byte) (int, error) { t.n += len(b); return len(b), nil }
