package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf16"
)

// Receives what a camera hands over after shooting: Sony's own "Send to Smartphone" and
// "Send to Computer". Both bring the original files from the memory card, not the monitor picture.
type receiver struct {
	mu      sync.Mutex
	st      rxState
	hunt    time.Time            // someone is waiting on the Receive page: look harder until then
	rest    map[string]time.Time // cameras to leave alone until then
	seen    map[string]time.Time // cameras that announced Send to Computer
	list    []upItem             // everything on the card, waiting for a choice
	at      string               // the camera that list came from
	log     map[string]received
	arrived map[string]int64 // by name, so new arrivals come first whatever the camera’s clock says
	idHex   string
}

type rxState struct {
	Phase string `json:"phase"` // "", connecting, copying, choose, pair, done, error
	From  string `json:"from"`  // phone or computer: which menu item the camera is using
	Name  string `json:"name"`
	File  string `json:"file"`
	Done  int    `json:"done"`
	Total int    `json:"total"`
	Bytes int64  `json:"bytes"` // of the file being copied
	Size  int64  `json:"size"`
	New   int    `json:"new"` // to choose from
	Day   int    `json:"day"` // of those, from the last day of shooting
	Error string `json:"error"`
	Count int    `json:"count"` // files received since this app started
	Last  string `json:"last"`
}

type received struct {
	Name string `json:"name"`
	At   int64  `json:"at"`
}

func (s *server) rxSet(fn func(*rxState)) { s.rx.mu.Lock(); fn(&s.rx.st); s.rx.mu.Unlock() }

func (s *server) rxLogPath() string { return filepath.Join(s.dir, "received.json") }

func (s *server) startReceiver() {
	r := &s.rx
	r.rest, r.seen, r.log = map[string]time.Time{}, map[string]time.Time{}, map[string]received{}
	if b, err := os.ReadFile(s.rxLogPath()); err == nil {
		json.Unmarshal(b, &r.log)
	}
	r.arrived = map[string]int64{}
	for _, g := range r.log {
		r.arrived[g.Name] = g.At
	}
	r.idHex = computerID(filepath.Join(s.dir, "computer-id"))
	go s.listenSSDP()
	go func() {
		for {
			s.lookForSender()
			select {
			case <-s.quit:
				return
			case <-time.After(2 * time.Second):
			}
		}
	}()
}

// computerID is what the camera stores when it is set up for this Mac. It has the shape Sony's own
// software uses: eight zeros, ff ff, then a network address. It is kept, so it never changes.
func computerID(file string) string {
	if b, err := os.ReadFile(file); err == nil && len(b) == 32 {
		return string(b)
	}
	id := append(make([]byte, 8), 0xff, 0xff)
	mac := make([]byte, 6)
	rand.Read(mac)
	mac[0] = mac[0]&0xfc | 2
	ifs, _ := net.Interfaces()
	for _, i := range ifs {
		if i.Name == "en0" && len(i.HardwareAddr) == 6 {
			mac = i.HardwareAddr
		}
	}
	h := hex.EncodeToString(append(id, mac...))
	os.WriteFile(file, []byte(h), 0o600)
	return h
}

// knownIDs lists every ID a camera may have been given: ours, then what Sony's software on this Mac
// would have used, then the open setting, then the usual one of the free Linux tool.
func (s *server) knownIDs() [][]byte {
	out := [][]byte{}
	add := func(b []byte) {
		for _, o := range out {
			if bytes.Equal(o, b) {
				return
			}
		}
		out = append(out, b)
	}
	own, _ := hex.DecodeString(s.rx.idHex)
	add(own)
	ifs, _ := net.Interfaces()
	for _, i := range ifs {
		if len(i.HardwareAddr) == 6 && strings.HasPrefix(i.Name, "en") && len(out) < 6 {
			add(append(append(make([]byte, 8), 0xff, 0xff), i.HardwareAddr...))
		}
	}
	add(make([]byte, 16))
	d, _ := hex.DecodeString("ffff525400b6fda9ffff523c2807a93a")
	add(d)
	return out
}

func (r *receiver) resting(addr string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return time.Now().Before(r.rest[addr])
}

func (r *receiver) pause(addr string, d time.Duration) {
	r.mu.Lock()
	r.rest[addr] = time.Now().Add(d)
	delete(r.seen, addr)
	r.mu.Unlock()
}

// sending tells the camera search to keep its hands off: a camera allows one connection per transfer.
func (r *receiver) sending(addr string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return time.Since(r.seen[addr]) < 30*time.Second || time.Now().Before(r.rest[addr])
}

func (s *server) lookForSender() {
	r := &s.rx
	r.mu.Lock()
	hunting, choosing, at := time.Now().Before(r.hunt), r.st.Phase == "choose", r.at
	var heard []string
	for a, t := range r.seen {
		if time.Since(t) < 10*time.Second && !time.Now().Before(r.rest[a]) {
			heard = append(heard, a)
		}
	}
	r.mu.Unlock()
	if choosing { // the camera stays connected while someone decides
		if s.describe(at) == "" && s.describe(at) == "" {
			s.rxSet(func(t *rxState) {
				if t.Phase == "choose" {
					t.Phase, t.Error = "error", "The camera left. Choose Send to Smartphone again."
				}
			})
		}
		return
	}
	own := ownAddresses()
	for _, ip := range own {
		a := net.IPv4(ip[0], ip[1], ip[2], 1).String()
		// The addresses Sony cameras give themselves; any other network only while someone is waiting.
		if (hunting || strings.HasPrefix(a, "192.168.122.") || strings.HasPrefix(a, "10.0.0.")) && a != ip.String() && !r.resting(a) && s.fromPhone(a) {
			return
		}
	}
	if s.anyCam && !r.resting("127.0.0.1") && s.fromPhone("127.0.0.1") {
		return
	}
	for _, ip := range own {
		go askSSDP(ip, s.heardSender)
	}
	for _, a := range heard {
		if s.fromComputer(a, nil) {
			return
		}
	}
	if hunting {
		s.sweep(own)
	}
}

func ownAddresses() (out []net.IP) {
	ifs, _ := net.Interfaces()
	for _, i := range ifs {
		if i.Flags&net.FlagUp == 0 || i.Flags&(net.FlagLoopback|net.FlagPointToPoint) != 0 {
			continue
		}
		as, _ := i.Addrs()
		for _, a := range as {
			if n, ok := a.(*net.IPNet); ok && n.IP.To4() != nil && (n.IP.IsPrivate() || n.IP.IsLinkLocalUnicast()) {
				out = append(out, n.IP.To4())
			}
		}
	}
	return
}

// sweep finds a sending camera on networks that swallow announcements, as many home routers do.
func (s *server) sweep(own []net.IP) {
	hosts := map[string]bool{}
	for _, ip := range own {
		for h := 1; h < 255; h++ {
			if t := net.IPv4(ip[0], ip[1], ip[2], byte(h)).String(); t != ip.String() {
				hosts[t] = true
			}
		}
	}
	if s.anyCam {
		hosts["127.0.0.1"] = true
	}
	got, gate := make(chan net.Conn, len(hosts)), make(chan struct{}, 100)
	var wg sync.WaitGroup
	for h := range hosts {
		if s.rx.resting(h) || s.linked(h) {
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			gate <- struct{}{}
			defer func() { <-gate }()
			if c, err := net.DialTimeout("tcp", net.JoinHostPort(h, "15740"), 500*time.Millisecond); err == nil {
				got <- c
			}
		}()
	}
	wg.Wait()
	close(got)
	done := false
	for c := range got {
		if done {
			c.Close()
			continue
		}
		done = s.fromComputer(c.RemoteAddr().(*net.TCPAddr).IP.String(), c)
	}
}

// linked says whether the monitor itself is using that camera.
func (s *server) linked(addr string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, l := range s.links_ {
		if p, ok := l.t.(*ptpip); ok && p.addr == addr {
			return true
		}
	}
	return false
}

// ---- keeping files

// already says whether this very file is here, whichever way it came.
func (s *server) already(key, name string, size int64) bool {
	if st, err := os.Stat(filepath.Join(s.media, name)); err == nil && size > 0 && st.Size() == size {
		return true
	}
	s.rx.mu.Lock()
	g, ok := s.rx.log[key]
	s.rx.mu.Unlock()
	if !ok {
		return false
	}
	_, err := os.Stat(filepath.Join(s.media, g.Name))
	return err == nil
}

func (s *server) receivedAt(name string) int64 {
	s.rx.mu.Lock()
	defer s.rx.mu.Unlock()
	return s.rx.arrived[name]
}

type counted struct {
	w io.Writer
	s *server
	n int64
}

func (c *counted) Write(b []byte) (int, error) {
	n, err := c.w.Write(b)
	c.n += int64(n)
	c.s.rxSet(func(t *rxState) { t.Bytes = c.n })
	return n, err
}

// take stores one file. get writes the contents; size is 0 when the camera did not say.
func (s *server) take(name, key string, size int64, when time.Time, get func(io.Writer) error) error {
	n, err := safeName(name)
	if err != nil {
		return nil // something that is not a photo or video
	}
	s.rxSet(func(t *rxState) { t.File, t.Size, t.Bytes = n, size, 0 })
	tmp := filepath.Join(s.media, part("rx-"+n))
	f, err := os.Create(tmp)
	if err != nil {
		return errors.New("This Mac could not save the file. Check the free space.")
	}
	c := &counted{w: f, s: s}
	err = get(c)
	if e := f.Close(); err == nil && e != nil {
		err = errors.New("This Mac could not save the file. Check the free space.")
	}
	if err == nil && (c.n == 0 || size > 0 && c.n != size) {
		err = errors.New(n + " did not arrive complete. Send it again.")
	}
	if err != nil {
		os.Remove(tmp)
		return err
	}
	if !when.IsZero() {
		os.Chtimes(tmp, when, when)
	}
	if n, err = s.keep(tmp, n); err != nil {
		return err
	}
	s.rx.mu.Lock()
	now := time.Now().UnixMilli()
	s.rx.log[key] = received{n, now}
	s.rx.arrived[n] = now
	b, _ := json.Marshal(s.rx.log)
	s.rx.st.Done++
	s.rx.st.Count++
	s.rx.st.Last = n
	s.rx.mu.Unlock()
	os.WriteFile(s.rxLogPath(), b, 0o600)
	return nil
}

func (s *server) finish(addr string, err error, rest time.Duration) {
	s.rx.pause(addr, rest)
	s.rxSet(func(t *rxState) {
		t.Phase, t.File, t.Error = "done", "", ""
		if err != nil {
			t.Phase, t.Error = "error", err.Error()
		}
	})
}

// ---- Send to Smartphone: the camera makes its own Wi-Fi network and offers files by UPnP

type upItem struct {
	name, key, url, date string
	size                 int64
}

func (s *server) describe(addr string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
	defer cancel()
	b := string(s.get(ctx, "http://"+addr+":64321/DmsDescPush.xml"))
	if !strings.Contains(b, "ContentDirectory") && !strings.Contains(b, "XPushList") {
		return ""
	}
	if m := reName.FindStringSubmatch(b); m != nil {
		return html.UnescapeString(m[1])
	}
	return "Sony camera"
}

func (s *server) soap(addr, service, kind, action, args string) ([]byte, error) {
	urn := "urn:schemas-" + kind + ":service:" + service + ":1"
	body := `<?xml version="1.0" encoding="UTF-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:` + action + ` xmlns:u="` + urn + `">` + args + `</u:` + action + `></s:Body></s:Envelope>`
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "POST", "http://"+addr+":64321/upnp/control/"+service, strings.NewReader(body))
	req.Header["SOAPACTION"] = []string{`"` + urn + "#" + action + `"`}
	req.Header.Set("Content-Type", `text/xml; charset="utf-8"`)
	res, err := s.client.Do(req)
	if err != nil {
		return nil, errors.New("The camera stopped answering")
	}
	defer res.Body.Close()
	b, err := io.ReadAll(io.LimitReader(res.Body, 64<<20))
	if err == nil && res.StatusCode != 200 {
		err = errRefused
	}
	return b, err
}

type didl struct {
	Containers []struct {
		ID string `xml:"id,attr"`
	} `xml:"container"`
	Items []struct {
		Title string `xml:"title"`
		Date  string `xml:"date"`
		Res   []struct {
			Info string `xml:"protocolInfo,attr"`
			Size string `xml:"size,attr"`
			URL  string `xml:",chardata"`
		} `xml:"res"`
	} `xml:"item"`
}

func parseDIDL(b []byte) (list []upItem, folders []string, got, total int, err error) {
	var env struct {
		Result string `xml:"Body>BrowseResponse>Result"`
		Got    int    `xml:"Body>BrowseResponse>NumberReturned"`
		Total  int    `xml:"Body>BrowseResponse>TotalMatches"`
	}
	var d didl
	read := func(b []byte, v any) error { // forgiving: cameras do not always escape names
		x := xml.NewDecoder(bytes.NewReader(b))
		x.Strict = false
		return x.Decode(v)
	}
	if err = read(b, &env); err == nil && env.Result != "" {
		err = read([]byte(env.Result), &d)
	}
	for _, c := range d.Containers {
		folders = append(folders, c.ID)
	}
	for _, i := range d.Items {
		best, large, most := -1, -1, int64(0)
		for n, r := range i.Res { // the original is the largest; a raw photo comes as its large JPEG
			if v, _ := strconv.ParseInt(r.Size, 10, 64); v > most {
				best, most = n, v
			}
			if strings.Contains(r.Info, "_LRG") {
				large = n
			}
		}
		if best < 0 {
			best = large
		}
		if best < 0 {
			best = len(i.Res) - 1
		}
		if best < 0 {
			continue
		}
		r := i.Res[best]
		u := strings.TrimSpace(r.URL)
		list = append(list, upItem{name: upName(i.Title, r.Info, u), url: u, size: most, date: i.Date, key: fmt.Sprintf("%s|%d|%s", i.Title, most, i.Date)})
	}
	return list, folders, env.Got, env.Total, err
}

// upName gives the file the ending that matches what is really being sent.
func upName(title, info, u string) string {
	n := strings.TrimSpace(title)
	if n == "" {
		if p, err := url.Parse(u); err == nil {
			n = path.Base(p.Path)
		}
	}
	want := ""
	if p := strings.Split(info, ":"); len(p) > 2 {
		want = map[string]string{"image/jpeg": ".JPG", "video/mp4": ".MP4", "image/x-sony-arw": ".ARW", "video/mpeg": ".MTS", "video/vnd.dlna.mpeg-tts": ".MTS"}[strings.ToLower(p[2])]
	}
	e := path.Ext(n)
	same := strings.EqualFold(e, want) || want == ".JPG" && strings.EqualFold(e, ".jpeg") || want == ".MTS" && strings.EqualFold(e, ".m2ts")
	if want != "" && !same {
		if kinds[strings.ToLower(e)] != "" {
			n = strings.TrimSuffix(n, e)
		}
		n += want
	}
	return n
}

// browse lists a folder on the camera and everything below it.
func (s *server) browse(addr, id string, depth int) ([]upItem, error) {
	var out []upItem
	for at := 0; ; {
		b, err := s.soap(addr, "ContentDirectory", "upnp-org", "Browse", "<ObjectID>"+html.EscapeString(id)+"</ObjectID><BrowseFlag>BrowseDirectChildren</BrowseFlag><Filter>*</Filter><StartingIndex>"+strconv.Itoa(at)+"</StartingIndex><RequestedCount>9999</RequestedCount><SortCriteria></SortCriteria>")
		if err != nil {
			return out, err
		}
		list, folders, got, total, err := parseDIDL(b)
		if err != nil {
			return out, errors.New("The camera sent a list this app can’t read.")
		}
		out = append(out, list...)
		for _, f := range folders {
			if depth < 6 {
				l, err := s.browse(addr, f, depth+1)
				if err != nil {
					return out, err
				}
				out = append(out, l...)
			}
		}
		if at += got; got == 0 || at >= total {
			return out, nil
		}
	}
}

func (s *server) fromPhone(addr string) bool {
	name := s.describe(addr)
	if name == "" {
		return false
	}
	s.rxSet(func(t *rxState) {
		*t = rxState{Phase: "connecting", From: "phone", Name: name, Count: t.Count, Last: t.Last}
	})
	s.soap(addr, "XPushList", "sony-com", "X_TransferStart", "") // the camera shows that it is sending
	// Files picked on the camera wait in PushRoot. Without a pick, the whole card is open instead.
	list, err := s.browse(addr, "PushRoot", 0)
	if err == nil && len(list) > 0 {
		s.getAll(addr, list)
		return true
	}
	if err == nil || err == errRefused {
		list, err = s.browse(addr, "PhotoRoot", 0)
	}
	if err != nil {
		if err == errRefused {
			err = errors.New("The camera did not show its files. Choose Send to Smartphone, then Select on This Device.")
		}
		s.finish(addr, err, 10*time.Second)
		return true
	}
	var fresh []upItem
	last, day := "", 0
	for _, i := range list {
		if !s.already(i.key, i.name, i.size) {
			fresh = append(fresh, i)
			last = max(last, dayOf(i.date))
		}
	}
	for _, i := range fresh {
		if last != "" && dayOf(i.date) == last {
			day++
		}
	}
	if len(fresh) == 0 {
		s.getAll(addr, nil)
		return true
	}
	s.rx.mu.Lock()
	s.rx.list, s.rx.at = fresh, addr
	s.rx.st.Phase, s.rx.st.New, s.rx.st.Day = "choose", len(fresh), day
	s.rx.mu.Unlock()
	return true
}

func dayOf(d string) string {
	if len(d) < 10 {
		return ""
	}
	return d[:10]
}

// choose copies from an open card: everything new, or the last day of shooting.
func (s *server) choose(what string) {
	s.rx.mu.Lock()
	list, addr := s.rx.list, s.rx.at
	if s.rx.st.Phase != "choose" {
		s.rx.mu.Unlock()
		return
	}
	s.rx.list, s.rx.st.Phase = nil, "copying"
	s.rx.mu.Unlock()
	last := ""
	for _, i := range list {
		last = max(last, dayOf(i.date))
	}
	var pick []upItem
	for _, i := range list {
		if what == "all" || what == "day" && dayOf(i.date) == last {
			pick = append(pick, i)
		}
	}
	go s.getAll(addr, pick)
}

func (s *server) getAll(addr string, list []upItem) {
	s.rxSet(func(t *rxState) { t.Phase, t.Done, t.Total = "copying", 0, len(list) })
	var err error
	for _, i := range list {
		if s.already(i.key, i.name, i.size) {
			s.rxSet(func(t *rxState) { t.Done++ })
			continue
		}
		var when time.Time
		for _, f := range []string{"2006-01-02T15:04:05", "2006-01-02"} {
			if when, err = time.ParseInLocation(f, i.date[:min(len(i.date), len(f))], time.Local); err == nil {
				break
			}
		}
		if err = s.take(i.name, i.key, i.size, when, func(w io.Writer) error { return s.download(addr, i, w) }); err != nil {
			break
		}
	}
	s.soap(addr, "XPushList", "sony-com", "X_TransferEnd", "<ErrCode>0</ErrCode>") // the camera leaves the mode by itself
	s.finish(addr, err, 6*time.Second)
}

func (s *server) download(addr string, i upItem, w io.Writer) error {
	u, err := s.cameraURL(i.url)
	if err != nil || u.Hostname() != addr {
		return errors.New("The camera gave an address this app can’t use.")
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stuck := time.AfterFunc(25*time.Second, cancel) // since the last piece, not in all
	defer stuck.Stop()
	req, _ := http.NewRequestWithContext(ctx, "GET", i.url, nil)
	res, err := s.client.Do(req)
	if err != nil {
		return errors.New("The camera stopped answering")
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return errors.New("The camera did not send " + i.name)
	}
	if res.ContentLength > 0 {
		s.rxSet(func(t *rxState) { t.Size = res.ContentLength })
	}
	b, n := make([]byte, 1<<18), int64(0)
	for {
		k, err := res.Body.Read(b)
		stuck.Reset(25 * time.Second)
		if k > 0 {
			if _, e := w.Write(b[:k]); e != nil {
				return errors.New("This Mac could not save the file. Check the free space.")
			}
			n += int64(k)
		}
		if err == io.EOF && (res.ContentLength < 0 || n == res.ContentLength) {
			return nil
		}
		if err != nil {
			return errors.New("The connection to the camera broke. Stay close to it and send again.")
		}
	}
}

// ---- Send to Computer: the camera joins the home network and offers its card by PTP/IP

const nullService = "MtpNullService"

func (s *server) heardSender(msg []byte) {
	if !bytes.Contains(msg, []byte(nullService)) || bytes.Contains(msg, []byte("ssdp:byebye")) {
		return
	}
	m := reLoc.FindSubmatch(msg)
	if m == nil {
		return
	}
	u, err := s.cameraURL(string(m[1]))
	if err != nil || s.linked(u.Hostname()) || s.rx.resting(u.Hostname()) {
		return
	}
	s.rx.mu.Lock()
	known := !s.rx.seen[u.Hostname()].IsZero()
	s.rx.mu.Unlock()
	if !known { // other makers use the same announcement
		ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
		defer cancel()
		if !strings.Contains(string(s.get(ctx, u.String())), "Sony") {
			return
		}
	}
	s.rx.mu.Lock()
	s.rx.seen[u.Hostname()] = time.Now()
	s.rx.mu.Unlock()
}

// askSSDP asks aloud on one network; the camera answers directly.
func askSSDP(from net.IP, heard func([]byte)) {
	c, err := net.ListenUDP("udp4", &net.UDPAddr{IP: from})
	if err != nil {
		return
	}
	defer c.Close()
	c.WriteTo([]byte("M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 1\r\nST: urn:microsoft-com:service:MtpNullService:1\r\n\r\n"), &net.UDPAddr{IP: net.IPv4(239, 255, 255, 250), Port: 1900})
	c.SetReadDeadline(time.Now().Add(1900 * time.Millisecond))
	for b := make([]byte, 4096); ; {
		n, _, err := c.ReadFrom(b)
		if err != nil {
			return
		}
		heard(b[:n])
	}
}

// listenSSDP hears the camera announce itself. Networks come and go, so the list is refreshed.
func (s *server) listenSSDP() {
	on := map[string]bool{}
	var mu sync.Mutex
	for {
		ifs, _ := net.Interfaces()
		for _, i := range ifs {
			mu.Lock()
			skip := on[i.Name] || i.Flags&net.FlagUp == 0 || i.Flags&net.FlagMulticast == 0 || i.Flags&net.FlagLoopback != 0
			mu.Unlock()
			if skip {
				continue
			}
			c, err := net.ListenMulticastUDP("udp4", &i, &net.UDPAddr{IP: net.IPv4(239, 255, 255, 250), Port: 1900})
			if err != nil {
				continue
			}
			mu.Lock()
			on[i.Name] = true
			mu.Unlock()
			go func() {
				defer func() { c.Close(); mu.Lock(); delete(on, i.Name); mu.Unlock() }()
				c.SetReadDeadline(time.Now().Add(time.Minute)) // then join again, in case the network changed
				for b := make([]byte, 4096); ; {
					n, _, err := c.ReadFrom(b)
					if err != nil {
						return
					}
					s.heardSender(b[:n])
				}
			}()
		}
		select {
		case <-s.quit:
			return
		case <-time.After(5 * time.Second):
		}
	}
}

// fromComputer copies everything new from a camera in Send to Computer. first is a connection already open, if any.
func (s *server) fromComputer(addr string, first net.Conn) bool {
	announced := first == nil
	if announced {
		s.rxSet(func(t *rxState) {
			*t = rxState{Phase: "connecting", From: "computer", Name: "Sony camera", Count: t.Count, Last: t.Last}
		})
	}
	dial := func() (net.Conn, error) {
		return net.DialTimeout("tcp", net.JoinHostPort(addr, "15740"), 5*time.Second)
	}
	var p *ptpip
	var err error
	for _, id := range s.knownIDs() {
		p = &ptpip{addr: addr, cmd: first}
		if first = nil; p.cmd == nil {
			if p.cmd, err = dial(); err != nil {
				err = errors.New("The camera did not answer. Choose Send to Computer again.")
				break
			}
		}
		if err = p.hello(dial, id, 12*time.Second); err == nil {
			break
		}
		p.close()
		if err != errRefused {
			break
		}
		time.Sleep(300 * time.Millisecond)
	}
	if err != nil {
		if !announced && err != errRefused {
			s.rx.pause(addr, 15*time.Second)
			return false // something else that happens to use this port
		}
		s.rx.pause(addr, 12*time.Second)
		s.rxSet(func(t *rxState) {
			t.From, t.Phase, t.Error = "computer", "error", err.Error()
			if err == errRefused {
				t.Phase, t.Error = "pair", ""
			}
		})
		return true
	}
	defer p.close()
	_, d, _ := p.send(0x1001, nil, nil)
	model, ops := deviceInfo(d)
	own := ops[0x9280] && ops[0x9281]
	if !announced && !own {
		s.rx.pause(addr, time.Minute)
		return false
	}
	if model == "" {
		model = "Sony camera"
	}
	s.rxSet(func(t *rxState) {
		*t = rxState{Phase: "copying", From: "computer", Name: model, Count: t.Count, Last: t.Last}
	})
	tell := func(b []byte) {
		if own { // each notice must be followed by a read, or the camera stays busy
			p.send(0x9280, []uint32{4}, b)
			p.send(0x9281, []uint32{4}, nil)
		}
	}
	le := binary.LittleEndian
	notice := func(a, b, c, d uint32, rest ...byte) []byte {
		x := le.AppendUint32(nil, a)
		x = le.AppendUint32(x, b)
		x = le.AppendUint32(x, c)
		return append(le.AppendUint32(x, d), rest...)
	}
	tell(notice(2, 2, 0, 0, 1, 0, 2, 0, 0)) // "Sending..."
	err = s.copyPTP(p)
	if p.dead == nil {
		tell(notice(0, 5, 0, 0, 2, 0, 0x30)) // finished: the camera closes Send to Computer
		p.send(0x1003, nil, nil)
	}
	s.finish(addr, err, 15*time.Second)
	return true
}

type ptpFile struct {
	handle uint32
	name   string
	date   string
	size   int64
}

func (s *server) copyPTP(p *ptpip) error {
	le := binary.LittleEndian
	numbers := func(code uint16, params ...uint32) ([]uint32, error) {
		rc, d, err := p.send(code, params, nil)
		if err != nil {
			return nil, err
		}
		if rc != 0x2001 || len(d) < 4 {
			return nil, nil
		}
		var out []uint32
		for i := 4; i+4 <= len(d) && len(out) < int(le.Uint32(d)); i += 4 {
			out = append(out, le.Uint32(d[i:]))
		}
		return out, nil
	}
	stores, err := numbers(0x1004)
	if err != nil {
		return err
	}
	var files []ptpFile
	seen := map[uint32]bool{}
	for _, st := range stores {
		todo, err := numbers(0x1007, st, 0, 0)
		if err != nil {
			return err
		}
		for len(todo) > 0 {
			h := todo[0]
			todo = todo[1:]
			if seen[h] {
				continue
			}
			seen[h] = true
			rc, d, err := p.send(0x1008, []uint32{h}, nil)
			if err != nil {
				return err
			}
			if rc != 0x2001 || len(d) < 53 {
				continue
			}
			if le.Uint16(d[4:]) == 0x3001 { // a folder
				more, err := numbers(0x1007, st, 0, h)
				if err != nil {
					return err
				}
				todo = append(todo, more...)
				continue
			}
			f := ptpFile{handle: h, size: int64(le.Uint32(d[8:]))}
			var at int
			f.name, at = ptpText(d, 52)
			f.date, _ = ptpText(d, at)
			if f.size == 0xffffffff { // over 4 GB: ask for the long number
				f.size = 0
				if rc, v, err := p.send(0x9803, []uint32{h, 0xdc04}, nil); err == nil && rc == 0x2001 && len(v) >= 8 {
					f.size = int64(le.Uint64(v))
				}
			}
			if _, err := safeName(f.name); err == nil {
				files = append(files, f)
			}
		}
	}
	have := s.have()
	var fresh []ptpFile
	for _, f := range files {
		if !s.already(f.key(), f.name, f.size) && !have(filepath.Ext(f.name), f.size, f.when()) {
			fresh = append(fresh, f)
		}
	}
	s.rxSet(func(t *rxState) { t.Total = len(fresh) })
	for _, f := range fresh {
		err := s.take(f.name, f.key(), f.size, f.when(), func(w io.Writer) error {
			rc, err := p.fetch(0x1009, []uint32{f.handle}, w)
			if err == nil && rc != 0x2001 {
				err = fmt.Errorf("The camera kept %s (0x%x)", f.name, rc)
			}
			return err
		})
		if err != nil {
			return err
		}
	}
	return nil
}

func (f ptpFile) key() string { return fmt.Sprintf("%s|%d|%s", f.name, f.size, f.date) }

func (f ptpFile) when() time.Time {
	t, err := time.ParseInLocation("20060102T150405", f.date[:min(15, len(f.date))], time.Local)
	if err != nil {
		return time.Time{}
	}
	return t
}

// ptpText reads a counted UTF-16 string and returns where the next field starts.
func ptpText(d []byte, at int) (string, int) {
	if at >= len(d) {
		return "", at
	}
	n := int(d[at])
	end := at + 1 + n*2
	if end > len(d) {
		return "", len(d)
	}
	var u []uint16
	for i := at + 1; i < end; i += 2 {
		if v := binary.LittleEndian.Uint16(d[i:]); v != 0 {
			u = append(u, v)
		}
	}
	return string(utf16.Decode(u)), end
}

func deviceInfo(d []byte) (model string, ops map[uint32]bool) {
	ops = map[uint32]bool{}
	le := binary.LittleEndian
	if len(d) < 9 {
		return
	}
	_, at := ptpText(d, 8)
	at += 2
	for i := 0; i < 5; i++ { // operations, events, properties, capture formats, image formats
		if at+4 > len(d) {
			return
		}
		n := int(le.Uint32(d[at:]))
		at += 4
		if n < 0 || at+n*2 > len(d) {
			return
		}
		for k := 0; i == 0 && k < n; k++ {
			ops[uint32(le.Uint16(d[at+k*2:]))] = true
		}
		at += n * 2
	}
	_, at = ptpText(d, at)
	model, _ = ptpText(d, at)
	return
}
