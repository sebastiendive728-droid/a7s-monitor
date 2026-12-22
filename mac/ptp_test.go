package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"io"
	"net"
	"os/exec"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

// A camera with Access Authentication: port 15740 hidden behind SSH.
func TestLoginOverSSH(t *testing.T) {
	cam := exec.Command("node", "../test/fake-ptp.js", "15999")
	if err := cam.Start(); err != nil {
		t.Skip("node is not installed")
	}
	defer cam.Process.Kill()
	time.Sleep(700 * time.Millisecond)
	k, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	signer, _ := ssh.NewSignerFromKey(k)
	tried := 0
	conf := &ssh.ServerConfig{KeyboardInteractiveCallback: func(c ssh.ConnMetadata, ask ssh.KeyboardInteractiveChallenge) (*ssh.Permissions, error) {
		tried++
		a, err := ask("", "", []string{"Password: "}, []bool{false})
		if err != nil || c.User() != "cam" || a[0] != "secret12" {
			return nil, io.EOF
		}
		return nil, nil
	}}
	conf.AddHostKey(signer)
	l, err := net.Listen("tcp", "127.0.0.1:22")
	if err != nil {
		t.Skip("needs port 22")
	}
	defer l.Close()
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			go func() {
				_, chans, reqs, err := ssh.NewServerConn(c, conf)
				if err != nil {
					return
				}
				go ssh.DiscardRequests(reqs)
				for n := range chans {
					var to struct {
						Host string
						Port uint32
						From string
						FP   uint32
					}
					ssh.Unmarshal(n.ExtraData(), &to)
					if to.Host != "localhost" || to.Port != 15740 {
						n.Reject(ssh.Prohibited, "administratively prohibited")
						continue
					}
					ch, r, _ := n.Accept()
					go ssh.DiscardRequests(r)
					d, _ := net.Dial("tcp", "127.0.0.1:15999")
					go io.Copy(ch, d)
					go io.Copy(d, ch)
				}
			}()
		}
	}()
	if _, err = dialPTPIP("127.0.0.1", "", "", "", "x"); err == nil || err.Error() != "needs-login" {
		t.Fatal("should ask for a login:", err)
	}
	_, err = dialPTPIP("127.0.0.1", "cam", "secret12", "", "x")
	if err == nil || !strings.HasPrefix(err.Error(), "fingerprint SHA256:") || tried != 0 {
		t.Fatal("password must not be sent before the fingerprint is confirmed:", err, tried)
	}
	print := strings.Fields(err.Error())[1]
	if _, err = dialPTPIP("127.0.0.1", "cam", "wrong", print, "x"); err == nil || !strings.Contains(err.Error(), "did not accept") {
		t.Fatal("wrong password:", err)
	}
	c, err := dialPTPIP("127.0.0.1", "cam", "secret12", print, "x")
	if err != nil {
		t.Fatal(err)
	}
	defer c.close()
	if rc, d, err := c.send(0x9201, []uint32{1, 0, 0}, nil); err != nil || rc != 0x2001 || len(d) != 8 {
		t.Fatal(rc, d, err)
	}
	if rc, _, err := c.send(0x9205, []uint32{0xd20d}, []byte{100, 0, 1, 0}); err != nil || rc != 0x2001 {
		t.Fatal(rc, err)
	}
	if rc, d, err := c.send(0x923d, []uint32{0x10000, 1 << 24, 0, 0, 4 << 20}, nil); err != nil || rc != 0x2001 || len(d) != 4<<20 {
		t.Fatal(rc, len(d), err)
	}
}

func TestReplyEitherWayRound(t *testing.T) {
	r := []byte{12, 0, 0, 0, 3, 0, 1, 0x20, 7, 0, 0, 0}
	for _, c := range [][2][]byte{{{1, 2, 3}, r}, {r, {1, 2, 3}}, {{15, 0, 0, 0, 2, 0, 9, 16, 7, 0, 0, 0, 1, 2, 3}, r}} {
		rc, tid, d, ok := ptpReply(c[0], c[1])
		if !ok || rc != 0x2001 || tid != 7 || string(d) != "\x01\x02\x03" {
			t.Fatal(rc, tid, d, ok)
		}
	}
	if _, _, _, ok := ptpReply(nil, nil); ok {
		t.Fatal("empty reply accepted")
	}
}
