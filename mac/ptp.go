package main

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
)

// transport runs one PTP transaction at a time.
type transport interface {
	send(code uint16, params []uint32, out []byte) (uint16, []byte, error)
	close()
}

type link struct {
	mu sync.Mutex
	t  transport
}

func (s *server) openLink(b request) (string, error) {
	s.closeLink(b.Sid)
	var t transport
	var err error
	if b.Kind == "usb" {
		t, err = openUSB(b.Addr)
	} else {
		ip := net.ParseIP(b.Addr)
		if ip == nil || !(ip.IsPrivate() || ip.IsLinkLocalUnicast() || s.anyCam) {
			return "", errors.New("not a camera address")
		}
		t, err = dialPTPIP(b.Addr, b.User, b.Pass, b.Print, s.token)
	}
	if err != nil {
		return "", err
	}
	s.mu.Lock()
	s.links_[b.Sid] = &link{t: t}
	s.mu.Unlock()
	name := ""
	if p, ok := t.(*ptpip); ok {
		name = p.name
	}
	return name, nil
}

func (s *server) closeLink(id string) {
	s.mu.Lock()
	l := s.links_[id]
	delete(s.links_, id)
	s.mu.Unlock()
	if l != nil {
		l.t.close()
	}
}

func (s *server) ptp(id string, code uint16, params []uint32, out []byte) (uint16, []byte, error) {
	s.mu.Lock()
	l := s.links_[id]
	s.mu.Unlock()
	if l == nil {
		return 0, nil, errors.New("The camera is not connected")
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.t.send(code, params, out)
}

// ptpip is PTP over a network (CIPA DC-005): one connection for commands, one for events.
type ptpip struct {
	cmd, evt net.Conn
	tid      uint32
	ssh      *ssh.Client
	dead     error
	name     string
}

func packet(kind uint32, body []byte) []byte {
	b := binary.LittleEndian.AppendUint32(nil, uint32(8+len(body)))
	b = binary.LittleEndian.AppendUint32(b, kind)
	return append(b, body...)
}

func readPacket(r io.Reader) (uint32, []byte, error) {
	h := make([]byte, 8)
	if _, err := io.ReadFull(r, h); err != nil {
		return 0, nil, err
	}
	n := binary.LittleEndian.Uint32(h)
	if n < 8 || n > 1<<30 {
		return 0, nil, errors.New("bad packet")
	}
	b := make([]byte, n-8)
	_, err := io.ReadFull(r, b)
	return binary.LittleEndian.Uint32(h[4:]), b, err
}

func fingerprint(k ssh.PublicKey) string { return ssh.FingerprintSHA256(k) }

func dialPTPIP(addr, user, pass, print, seed string) (transport, error) {
	p := &ptpip{}
	d := net.Dialer{Timeout: 5 * time.Second}
	dial := func() (net.Conn, error) {
		return d.DialContext(context.Background(), "tcp", net.JoinHostPort(addr, "15740"))
	}
	if user != "" {
		// Newer bodies hide the port behind SSH. The password is only sent once the
		// camera has proved it is the one whose fingerprint the person confirmed.
		conf := &ssh.ClientConfig{User: user, Timeout: 8 * time.Second,
			Auth: []ssh.AuthMethod{ssh.KeyboardInteractive(func(_, _ string, q []string, _ []bool) ([]string, error) {
				a := make([]string, len(q))
				for i := range a {
					a[i] = pass
				}
				return a, nil
			}), ssh.Password(pass)},
			HostKeyCallback: func(_ string, _ net.Addr, k ssh.PublicKey) error {
				if f := fingerprint(k); f != print {
					return errors.New("fingerprint " + f)
				}
				return nil
			}}
		c, err := ssh.Dial("tcp", net.JoinHostPort(addr, "22"), conf)
		if err != nil {
			if i := strings.Index(err.Error(), "fingerprint SHA256:"); i >= 0 {
				return nil, errors.New(err.Error()[i:])
			}
			if strings.Contains(err.Error(), "unable to authenticate") {
				return nil, errors.New("The camera did not accept that user name or password.")
			}
			return nil, errors.New("The camera did not answer. Check that it is on and on the same network.")
		}
		p.ssh = c
		dial = func() (net.Conn, error) { return c.Dial("tcp", "localhost:15740") }
	}
	var err error
	if p.cmd, err = dial(); err != nil {
		p.close()
		if user == "" {
			if c, e := net.DialTimeout("tcp", net.JoinHostPort(addr, "22"), 2*time.Second); e == nil {
				c.Close()
				return nil, errors.New("needs-login")
			}
		}
		return nil, errors.New("The camera did not answer. Check that PC Remote is on.")
	}
	// The camera remembers this ID when it is paired, so it must stay the same.
	id := sha256.Sum256([]byte("a7s-monitor" + seed))
	body := append([]byte{}, id[:16]...)
	for _, c := range "A7S Monitor\x00" {
		body = append(body, byte(c), 0)
	}
	body = append(body, 0, 0, 1, 0)
	p.cmd.Write(packet(1, body))
	// The first time, someone has to press OK on the camera.
	p.deadline(p.cmd, 40*time.Second)
	kind, ack, err := readPacket(p.cmd)
	if err != nil || kind != 2 || len(ack) < 4 {
		p.close()
		return nil, errors.New("The camera refused the connection. On the camera, open Network, PC Remote Function, Pairing, then try again.")
	}
	for i := 20; i+1 < len(ack) && (ack[i] != 0 || ack[i+1] != 0); i += 2 { // the camera's own name
		p.name += string(rune(binary.LittleEndian.Uint16(ack[i:])))
	}
	if p.evt, err = dial(); err != nil {
		p.close()
		return nil, errors.New("The camera closed the connection. Try again.")
	}
	p.evt.Write(packet(3, ack[:4]))
	p.deadline(p.evt, 10*time.Second)
	if kind, _, err = readPacket(p.evt); err != nil || kind != 4 {
		p.close()
		return nil, errors.New("The camera closed the connection. Try again.")
	}
	p.evt.SetDeadline(time.Time{})
	go func() { // events are not needed, but the camera checks that someone listens
		for {
			k, _, err := readPacket(p.evt)
			if err != nil {
				return
			}
			if k == 13 {
				p.evt.Write(packet(14, nil))
			}
		}
	}()
	rc, _, err := p.send(0x1002, []uint32{1}, nil)
	if err == nil && rc != 0x2001 && rc != 0x201e {
		err = fmt.Errorf("The camera refused the connection (0x%x).", rc)
	}
	if err != nil {
		p.close()
		return nil, err
	}
	return p, nil
}

// SSH channels have no deadlines, so a stuck camera is cut off instead.
func (p *ptpip) deadline(c net.Conn, d time.Duration) {
	if c.SetDeadline(time.Now().Add(d)) == nil {
		return
	}
}

func (p *ptpip) send(code uint16, params []uint32, out []byte) (uint16, []byte, error) {
	if p.dead != nil {
		return 0, nil, p.dead
	}
	guard := time.AfterFunc(35*time.Second, p.close)
	defer guard.Stop()
	p.deadline(p.cmd, 30*time.Second)
	rc, d, err := p.exchange(code, params, out)
	if err != nil {
		p.dead = errors.New("The camera stopped answering")
		p.close()
		return 0, nil, p.dead
	}
	return rc, d, nil
}

func (p *ptpip) exchange(code uint16, params []uint32, out []byte) (uint16, []byte, error) {
	le := binary.LittleEndian
	p.tid++
	phase := uint32(1)
	if out != nil {
		phase = 2
	}
	b := le.AppendUint32(nil, phase)
	b = le.AppendUint16(b, code)
	b = le.AppendUint32(b, p.tid)
	for _, v := range params {
		b = le.AppendUint32(b, v)
	}
	msg := packet(6, b)
	if out != nil {
		t := le.AppendUint32(nil, p.tid)
		msg = append(msg, packet(9, le.AppendUint64(append([]byte{}, t...), uint64(len(out))))...)
		msg = append(msg, packet(12, append(append([]byte{}, t...), out...))...)
	}
	if _, err := p.cmd.Write(msg); err != nil {
		return 0, nil, err
	}
	var data []byte
	for {
		k, body, err := readPacket(p.cmd)
		if err != nil {
			return 0, nil, err
		}
		switch k {
		case 9:
			if len(body) >= 12 {
				if n := le.Uint64(body[4:]); n < 1<<30 {
					data = make([]byte, 0, n)
				}
			}
		case 10, 12:
			if len(body) >= 4 {
				data = append(data, body[4:]...)
			}
		case 7:
			if len(body) < 6 {
				return 0, nil, errors.New("short reply")
			}
			return le.Uint16(body), data, nil
		case 13:
			p.cmd.Write(packet(14, nil))
		}
	}
}

func (p *ptpip) close() {
	if p.evt != nil {
		p.evt.Close()
	}
	if p.cmd != nil {
		p.cmd.Close()
	}
	if p.ssh != nil {
		p.ssh.Close()
	}
}

// ptpCommand and ptpReply handle the container format used over USB.
func ptpCommand(code uint16, tid uint32, params []uint32) []byte {
	le := binary.LittleEndian
	b := le.AppendUint32(nil, uint32(12+4*len(params)))
	b = le.AppendUint16(b, 1)
	b = le.AppendUint16(b, code)
	b = le.AppendUint32(b, tid)
	for _, v := range params {
		b = le.AppendUint32(b, v)
	}
	return b
}

// ptpReply sorts out which block is the response; Apple's order has differed between releases.
func ptpReply(a, b []byte) (rc uint16, tid uint32, data []byte, ok bool) {
	le := binary.LittleEndian
	is := func(d []byte, kind uint16) bool {
		return len(d) >= 12 && int(le.Uint32(d)) == len(d) && le.Uint16(d[4:]) == kind
	}
	r, d := b, a
	if !(is(b, 3) && len(b) <= 32) {
		r, d = a, b
	}
	if !(is(r, 3) && len(r) <= 32) {
		return
	}
	if is(d, 2) {
		d = d[12:]
	}
	return le.Uint16(r[6:]), le.Uint32(r[8:]), d, true
}
