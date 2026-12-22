package main

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
)

// found is a camera that can be connected with one tap.
type found struct {
	Kind string `json:"kind"` // sony, ptp, login, canon, usb
	Name string `json:"name"`
	Addr string `json:"addr"`
	URL  string `json:"url,omitempty"`
}

var (
	reName  = regexp.MustCompile(`<friendlyName>([^<]+)</friendlyName>`)
	reModel = regexp.MustCompile(`<modelName>([^<]+)</modelName>`)
	reURL   = regexp.MustCompile(`ScalarWebAPI_ActionList_URL>([^<]+)<`)
	reLoc   = regexp.MustCompile(`(?im)^location:\s*(\S+)`)
)

func (s *server) get(ctx context.Context, u string) []byte {
	if _, err := s.cameraURL(u); err != nil {
		return nil
	}
	req, _ := http.NewRequestWithContext(ctx, "GET", u, nil)
	res, err := s.client.Do(req)
	if err != nil {
		return nil
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if res.StatusCode != 200 {
		return nil
	}
	return b
}

// find looks for cameras on every network this Mac is on: Sony's own announcement,
// then a quick knock on each address for the ports cameras use.
func (s *server) find(parent context.Context) []found {
	ctx, cancel := context.WithTimeout(parent, 4*time.Second)
	defer cancel()
	out := listUSB()
	var mu sync.Mutex
	add := func(f found) {
		mu.Lock()
		defer mu.Unlock()
		for i, o := range out {
			if o.Addr == f.Addr && o.Kind == f.Kind {
				if f.URL != "" && len(f.Name) > len(o.Name) {
					out[i] = f
				}
				return
			}
		}
		out = append(out, f)
	}
	var wg sync.WaitGroup
	do := func(fn func()) { wg.Add(1); go func() { defer wg.Done(); fn() }() }

	ifs, _ := net.Interfaces()
	gate := make(chan struct{}, 200)
	hosts := map[string]bool{}
	for _, i := range ifs {
		if i.Flags&net.FlagUp == 0 || i.Flags&net.FlagLoopback != 0 {
			continue
		}
		as, _ := i.Addrs()
		for _, a := range as {
			n, ok := a.(*net.IPNet)
			if !ok || n.IP.To4() == nil || !(n.IP.IsPrivate() || n.IP.IsLinkLocalUnicast()) {
				continue
			}
			ip := n.IP.To4()
			do(func() { s.announced(ctx, ip, add) })
			for h := 1; h < 255; h++ {
				if t := net.IPv4(ip[0], ip[1], ip[2], byte(h)).String(); t != ip.String() {
					hosts[t] = true
				}
			}
		}
	}
	if s.anyCam {
		hosts["127.0.0.1"] = true
	}
	for h := range hosts {
		do(func() {
			gate <- struct{}{}
			defer func() { <-gate }()
			s.knock(ctx, h, add)
		})
	}
	wg.Wait()
	return out
}

func (s *server) knock(ctx context.Context, h string, add func(found)) {
	up := func(port string) bool {
		c, err := (&net.Dialer{Timeout: 350 * time.Millisecond}).DialContext(ctx, "tcp", net.JoinHostPort(h, port))
		if err == nil {
			c.Close()
		}
		return err == nil
	}
	if !s.rx.sending(h) && up("15740") {
		add(found{Kind: "ptp", Name: "Sony camera", Addr: h})
	}
	if up("8080") {
		if b := s.get(ctx, "http://"+h+":8080/ccapi"); b != nil && strings.Contains(string(b), "/ccapi/ver") {
			name := "Canon camera"
			var d struct{ Productname string }
			if json.Unmarshal(s.get(ctx, "http://"+h+":8080/ccapi/ver100/deviceinformation"), &d) == nil && d.Productname != "" {
				name = d.Productname
			}
			add(found{Kind: "canon", Name: name, Addr: h, URL: "http://" + h + ":8080/ccapi"})
		} else {
			s.sony(ctx, h, "http://"+h+":8080/sony", "Sony camera", add)
		}
	}
	if up("10000") {
		s.sony(ctx, h, "http://"+h+":10000/sony", "Sony camera", add)
	}
}

// sony confirms that the camera's control service answers at base.
func (s *server) sony(ctx context.Context, h, base, name string, add func(found)) {
	if _, err := s.cameraURL(base); err != nil {
		return
	}
	req, _ := http.NewRequestWithContext(ctx, "POST", base+"/camera", strings.NewReader(`{"method":"getAvailableApiList","params":[],"id":1,"version":"1.0"}`))
	res, err := s.client.Do(req)
	if err != nil {
		return
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if strings.Contains(string(b), `"result"`) {
		if name == "Sony camera" {
			d := s.get(ctx, "http://"+h+":64321/scalarwebapi_dd.xml")
			if x := reName.FindSubmatch(d); x != nil {
				name = string(x[1])
			}
		}
		add(found{Kind: "sony", Name: name, Addr: h, URL: base + "/camera"})
	}
}

// announced asks Sony cameras to introduce themselves (SSDP) and reads their description.
func (s *server) announced(ctx context.Context, from net.IP, add func(found)) {
	c, err := net.ListenUDP("udp4", &net.UDPAddr{IP: from})
	if err != nil {
		return
	}
	defer c.Close()
	to := &net.UDPAddr{IP: net.IPv4(239, 255, 255, 250), Port: 1900}
	for range 2 {
		c.WriteTo([]byte("M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 1\r\nST: urn:schemas-sony-com:service:ScalarWebAPI:1\r\n\r\n"), to)
	}
	c.SetReadDeadline(time.Now().Add(2 * time.Second))
	b := make([]byte, 4096)
	seen := map[string]bool{}
	for {
		n, _, err := c.ReadFrom(b)
		if err != nil {
			return
		}
		m := reLoc.FindSubmatch(b[:n])
		if m == nil || seen[string(m[1])] {
			continue
		}
		seen[string(m[1])] = true
		d := s.get(ctx, string(m[1]))
		u := reURL.FindSubmatch(d)
		if u == nil {
			continue
		}
		name := "Sony camera"
		if x := reName.FindSubmatch(d); x != nil {
			name = string(x[1])
		} else if x := reModel.FindSubmatch(d); x != nil {
			name = string(x[1])
		}
		base := strings.TrimSuffix(string(u[1]), "/")
		if p, err := s.cameraURL(base); err == nil {
			s.sony(ctx, p.Hostname(), base, name, add)
		}
	}
}
