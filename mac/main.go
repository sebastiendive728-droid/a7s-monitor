// A7S Monitor for Mac. Serves the monitor page to this Mac (and, with a private
// link, to phones on the same network) and talks to the camera on its behalf.
package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	web "a7smonitor"
)

const port = 8737

const version = "3.2"

// feed holds the newest picture and wakes whoever is waiting for the next one.
type feed struct {
	mu   sync.Mutex
	seq  int
	jpg  []byte
	wake chan struct{}
	seen time.Time // last time a phone asked for a picture
}

func (f *feed) put(b []byte) {
	f.mu.Lock()
	f.seq++
	f.jpg = b
	close(f.wake)
	f.wake = make(chan struct{})
	f.mu.Unlock()
}

func (f *feed) next(ctx context.Context, after int, phone bool) ([]byte, int) {
	t := time.NewTimer(2 * time.Second)
	defer t.Stop()
	for {
		f.mu.Lock()
		if phone {
			f.seen = time.Now()
		}
		b, n, w := f.jpg, f.seq, f.wake
		f.mu.Unlock()
		// A smaller number means the page outlived a restart of this app.
		if b != nil && n != after {
			return b, n
		}
		select {
		case <-w:
		case <-t.C:
			return nil, 0
		case <-ctx.Done():
			return nil, 0
		}
	}
}

func (f *feed) watched() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return time.Since(f.seen) < 5*time.Second
}

type server struct {
	token  string
	dir    string
	feeds  map[string]*feed
	client *http.Client
	mu     sync.Mutex
	stops  map[string]context.CancelFunc
	links_ map[string]*link
	state  []byte // what phones need to draw the monitor, written by the page on the Mac
	stateN int
	cmds   chan json.RawMessage
	media  string // library folder
	card   job
	rx     receiver
	quit   chan struct{}
	once   sync.Once
	idle   int  // checks since a page on this Mac last called
	anyCam bool // tests only: allow a camera on this machine
}

// camera addresses must be plain HTTP on a private network.
func (s *server) cameraURL(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "http" {
		return nil, errors.New("not a camera address")
	}
	ip := net.ParseIP(u.Hostname())
	if ip == nil || !(ip.IsPrivate() || ip.IsLinkLocalUnicast() || s.anyCam) {
		return nil, errors.New("not a camera address")
	}
	return u, nil
}

// readStream unpacks Sony's live view: an 8 byte header, a 128 byte payload
// header with the picture size, the JPEG, then padding.
func readStream(r io.Reader, put func([]byte)) error {
	br := bufio.NewReaderSize(r, 1<<16)
	head := make([]byte, 136)
	for {
		if _, err := io.ReadFull(br, head); err != nil {
			return err
		}
		if head[0] != 0xff || !bytes.Equal(head[8:12], []byte{0x24, 0x35, 0x68, 0x79}) {
			return errors.New("lost sync")
		}
		size := int(binary.BigEndian.Uint32(append([]byte{0}, head[12:15]...)))
		body := make([]byte, size+int(head[15]))
		if _, err := io.ReadFull(br, body); err != nil {
			return err
		}
		if head[1] == 1 && size > 0 {
			put(body[:size])
		}
	}
}

// feed returns the picture channel of one camera.
func (s *server) feed(id string) *feed {
	s.mu.Lock()
	defer s.mu.Unlock()
	f := s.feeds[id]
	if f == nil {
		f = &feed{wake: make(chan struct{})}
		s.feeds[id] = f
	}
	return f
}

func (s *server) stopStream(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if c := s.stops[id]; c != nil {
		c()
		delete(s.stops, id)
	}
}

func (s *server) startStream(id, raw string) error {
	if _, err := s.cameraURL(raw); err != nil {
		return err
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.mu.Lock()
	if c := s.stops[id]; c != nil {
		c()
	}
	s.stops[id] = cancel
	s.mu.Unlock()
	f := s.feed(id)
	go func() {
		for try := 0; try < 3 && ctx.Err() == nil; try++ {
			req, _ := http.NewRequestWithContext(ctx, "GET", raw, nil)
			res, err := s.client.Do(req)
			if err == nil {
				err = readStream(res.Body, f.put)
				res.Body.Close()
			}
			time.Sleep(300 * time.Millisecond)
		}
	}()
	return nil
}

func (s *server) storePath() string { return filepath.Join(s.dir, "settings.json") }

// links lists addresses a phone could open.
func (s *server) links() []string {
	out := []string{}
	ifs, _ := net.Interfaces()
	for _, i := range ifs {
		if i.Flags&net.FlagUp == 0 || i.Flags&(net.FlagLoopback|net.FlagPointToPoint) != 0 {
			continue
		}
		as, _ := i.Addrs()
		for _, a := range as {
			if n, ok := a.(*net.IPNet); ok && n.IP.To4() != nil && n.IP.IsPrivate() {
				l := fmt.Sprintf("http://%s:%d/?k=%s", n.IP, port, s.token)
				if strings.HasPrefix(i.Name, "en") {
					out = append([]string{l}, out...)
				} else {
					out = append(out, l)
				}
			}
		}
	}
	return out
}

func (s *server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	host, _, _ := net.SplitHostPort(r.RemoteAddr)
	ip := net.ParseIP(host)
	name, _, err := net.SplitHostPort(r.Host)
	if err != nil {
		name = r.Host
	}
	// Only answer to localhost or a bare IP, so no outside website can pose as us.
	if name != "localhost" && net.ParseIP(name) == nil {
		http.Error(w, "unknown host", 403)
		return
	}
	mine := ip != nil && ip.IsLoopback()
	h := w.Header()
	h.Set("Cache-Control", "no-store")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("X-Frame-Options", "DENY")
	h.Set("Referrer-Policy", "no-referrer")

	if !strings.HasPrefix(r.URL.Path, "/api/") {
		http.FileServerFS(s.files()).ServeHTTP(w, r)
		return
	}
	// The custom header cannot be sent by another site without our permission.
	key := r.Header.Get("X-A7S")
	if r.URL.Path == "/api/media" && r.Method == "GET" { // pictures in the page cannot send headers
		if k := r.URL.Query().Get("key"); k != "" {
			key = k
		}
	}
	hasKey := subtle.ConstantTimeCompare([]byte(key), []byte(s.token)) == 1
	if key == "" || (!mine && !hasKey) {
		http.Error(w, "This link has expired. Scan the code on your Mac again.", 403)
		return
	}
	phone := !mine
	if !phone {
		s.mu.Lock()
		s.idle = 0
		s.mu.Unlock()
	}
	q := r.URL.Query()
	var b request
	if v := q.Get("b"); v != "" {
		d, err := base64.RawURLEncoding.DecodeString(v)
		if err != nil || json.Unmarshal(d, &b) != nil {
			http.Error(w, "bad request", 400)
			return
		}
	}
	reply := func(v any) { h.Set("Content-Type", "application/json"); json.NewEncoder(w).Encode(v) }
	fail := func(err error, code int) bool {
		if err != nil {
			http.Error(w, err.Error(), code)
		}
		return err != nil
	}
	call := strings.TrimPrefix(r.URL.Path, "/api/")

	// Phones may watch, use the library and send button presses. Everything else is for the Mac.
	switch call {
	case "info", "frame", "state", "cmd", "store", "media", "sound":
	default:
		if phone {
			http.Error(w, "Only on the Mac", 403)
			return
		}
	}

	switch call {
	case "info":
		l := []string{}
		if !phone {
			l = s.links()
		}
		reply(map[string]any{"app": "a7s-monitor", "version": version, "kind": "mac", "viewer": phone, "links": l, "mediaKey": s.token, "usb": usbSupported})
	case "find":
		reply(s.find(r.Context()))
	case "rpc":
		u, err := s.cameraURL(b.URL)
		if err != nil || !(strings.HasPrefix(u.Path, "/sony/") || strings.HasPrefix(u.Path, "/ccapi")) {
			http.Error(w, "not a camera address", 400)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), time.Duration(min(max(b.Timeout, 500), 60000))*time.Millisecond)
		defer cancel()
		m := "POST"
		if b.Method == "GET" || b.Method == "PUT" || b.Method == "DELETE" {
			m = b.Method
		}
		req, _ := http.NewRequestWithContext(ctx, m, b.URL, strings.NewReader(b.Body))
		req.Header.Set("Content-Type", "application/json")
		res, err := s.client.Do(req)
		if err != nil {
			http.Error(w, "camera did not answer", 502)
			return
		}
		defer res.Body.Close()
		h.Set("Content-Type", res.Header.Get("Content-Type"))
		h.Set("X-Status", strconv.Itoa(res.StatusCode))
		io.Copy(w, io.LimitReader(res.Body, 32<<20))
	case "stream":
		if q.Get("stop") != "" {
			s.stopStream(q.Get("sid"))
		} else if fail(s.startStream(b.Sid, b.URL), 400) {
			return
		}
		reply(true)
	case "open": // a camera that speaks PTP, by cable or network
		n, err := s.openLink(b)
		if fail(err, 503) {
			return
		}
		reply(map[string]string{"name": n})
	case "close":
		s.closeLink(q.Get("sid"))
		reply(true)
	case "ptp":
		out, _ := base64.StdEncoding.DecodeString(b.Data)
		rc, d, err := s.ptp(b.Sid, b.Code, b.Params, out)
		if fail(err, 503) {
			return
		}
		h.Set("X-Rc", strconv.Itoa(int(rc)))
		h.Set("Content-Type", "application/octet-stream")
		w.Write(d)
	case "save": // camera to library, without passing through the page
		n, err := s.save(b)
		if fail(err, 503) {
			return
		}
		reply(map[string]string{"name": n})
	case "media":
		s.serveMedia(w, r, phone, reply)
	case "cards":
		reply(s.cards())
	case "import":
		if q.Get("path") != "" {
			s.startImport(q.Get("path"), q.Get("since"))
		}
		reply(s.card.status())
	case "receive": // files a camera sends after shooting
		if q.Get("wait") != "" {
			s.rx.mu.Lock()
			s.rx.hunt = time.Now().Add(8 * time.Second)
			s.rx.mu.Unlock()
		}
		if v := q.Get("copy"); v != "" {
			s.choose(v)
		}
		s.rx.mu.Lock()
		st := s.rx.st
		s.rx.mu.Unlock()
		reply(st)
	case "pair":
		if r.Method != "POST" {
			http.Error(w, "bad request", 400)
			return
		}
		if fail(s.pair(), 503) {
			return
		}
		reply(true)
	case "frame":
		after, _ := strconv.Atoi(q.Get("after"))
		j, n := s.feed(q.Get("sid")).next(r.Context(), after, phone || q.Get("watch") != "")
		if j == nil {
			w.WriteHeader(204)
			return
		}
		h.Set("X-Seq", strconv.Itoa(n))
		h.Set("Content-Type", "image/jpeg")
		w.Write(j)
	case "push":
		j, err := io.ReadAll(io.LimitReader(r.Body, 16<<20))
		f := s.feed(q.Get("sid"))
		if err == nil && len(j) > 2 && j[0] == 0xff && j[1] == 0xd8 {
			f.put(j)
		}
		if f.watched() {
			h.Set("X-Viewers", "1")
		}
		reply(true)
	case "state":
		if r.Method == "POST" {
			if phone {
				http.Error(w, "Only on the Mac", 403)
				return
			}
			j, err := io.ReadAll(io.LimitReader(r.Body, 8<<20))
			if err != nil || !json.Valid(j) {
				http.Error(w, "bad state", 400)
				return
			}
			s.mu.Lock()
			s.state = j
			s.stateN++
			s.mu.Unlock()
			reply(true)
			return
		}
		s.mu.Lock()
		j, n := s.state, s.stateN
		s.mu.Unlock()
		if v := q.Get("v"); v == strconv.Itoa(n) {
			w.WriteHeader(204)
			return
		}
		h.Set("X-Seq", strconv.Itoa(n))
		h.Set("Content-Type", "application/json")
		w.Write(j)
	case "sound": // 16 bit mono, 48 kHz, for a phone that is listening
		f := s.feed("sound")
		if r.Method == "POST" {
			if phone {
				http.Error(w, "Only on the Mac", 403)
				return
			}
			if j, err := io.ReadAll(io.LimitReader(r.Body, 1<<20)); err == nil && len(j) > 0 {
				f.put(j)
			}
			if f.watched() {
				h.Set("X-Viewers", "1")
			}
			reply(true)
			return
		}
		after, _ := strconv.Atoi(q.Get("after"))
		j, n := f.next(r.Context(), after, true)
		if j == nil {
			w.WriteHeader(204)
			return
		}
		h.Set("X-Seq", strconv.Itoa(n))
		h.Set("Content-Type", "application/octet-stream")
		w.Write(j)
	case "cmd": // a button pressed on a phone
		d, _ := base64.RawURLEncoding.DecodeString(q.Get("b"))
		select {
		case s.cmds <- json.RawMessage(d):
		default:
		}
		reply(true)
	case "cmds":
		select {
		case c := <-s.cmds:
			reply(c)
		case <-time.After(20 * time.Second):
			w.WriteHeader(204)
		case <-r.Context().Done():
		}
	case "store":
		if r.Method == "POST" {
			// Looks are shared between Mac and phone; the Mac's copy is the one kept.
			if phone {
				http.Error(w, "Only on the Mac", 403)
				return
			}
			j, err := io.ReadAll(io.LimitReader(r.Body, 64<<20))
			if err != nil || !json.Valid(j) {
				http.Error(w, "bad settings", 400)
				return
			}
			tmp := s.storePath() + ".tmp"
			if os.WriteFile(tmp, j, 0o600) != nil || os.Rename(tmp, s.storePath()) != nil {
				http.Error(w, "could not save", 500)
				return
			}
			reply(true)
			return
		}
		j, err := os.ReadFile(s.storePath())
		if err != nil {
			j = []byte("null")
		}
		h.Set("Content-Type", "application/json")
		w.Write(j)
	case "quit":
		reply(true)
		s.once.Do(func() { time.AfterFunc(200*time.Millisecond, func() { close(s.quit) }) })
	default:
		http.NotFound(w, r)
	}
}

type request struct {
	Sid, URL, Body, Method string
	Timeout                int
	Kind, Addr             string // open
	User, Pass, Print      string
	Code                   uint16 // ptp
	Params                 []uint32
	Data                   string
	Name                   string // save
	At, Size               int64
	End, Ptp               bool
}

func (s *server) files() fs.FS { f, _ := fs.Sub(web.Files, "web"); return f }

func openPage(u string) {
	// Chrome handles capture cards most reliably; fall back to the default browser.
	if exec.Command("open", "-a", "Google Chrome", u).Run() != nil {
		exec.Command("open", u).Run()
	}
}

// ask calls the copy of this app that already holds the port.
func ask(what string) []byte {
	req, _ := http.NewRequest("GET", fmt.Sprintf("http://127.0.0.1:%d/api/%s", port, what), nil)
	req.Header.Set("X-A7S", "1")
	res, err := (&http.Client{Timeout: 3 * time.Second, Transport: &http.Transport{Proxy: nil}}).Do(req)
	if err != nil {
		return nil
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(res.Body, 1<<16))
	return b
}

func running() string {
	var v struct{ Version string }
	json.Unmarshal(ask("info"), &v)
	return v.Version
}

// phoneKey is kept between runs so a monitor saved to a phone's Home Screen still works.
func phoneKey(path string) string {
	if b, err := os.ReadFile(path); err == nil && len(b) == 16 {
		return string(b)
	}
	k := make([]byte, 8)
	rand.Read(k)
	t := hex.EncodeToString(k)
	os.WriteFile(path, []byte(t), 0o600)
	return t
}

func main() {
	test := flag.Bool("test", false, "do not open a browser; allow a camera on this machine")
	pair := flag.String("pair", "", "set up a camera for Send to Computer")
	flag.Parse()
	if *pair != "" {
		fmt.Println("PAIR " + runPair(*pair))
		return
	}
	page := fmt.Sprintf("http://localhost:%d/", port)
	ln, err := net.Listen("tcp4", fmt.Sprintf(":%d", port))
	if err != nil { // already running: bring this version's page back, or replace an older one
		if running() == version {
			openPage(page)
			return
		}
		ask("quit")
		for i := 0; i < 50 && err != nil; i++ {
			time.Sleep(100 * time.Millisecond)
			ln, err = net.Listen("tcp4", fmt.Sprintf(":%d", port))
		}
		if err != nil {
			openPage(page)
			return
		}
	}
	conf, _ := os.UserConfigDir()
	dir := filepath.Join(conf, "A7S Monitor")
	os.MkdirAll(dir, 0o700)
	home, _ := os.UserHomeDir()
	lib := filepath.Join(home, "Pictures", "A7S Monitor")
	if v := os.Getenv("A7S_LIBRARY"); v != "" {
		lib = v
	}
	s := &server{token: phoneKey(filepath.Join(dir, "phone-key")), dir: dir, media: lib, quit: make(chan struct{}),
		feeds: map[string]*feed{}, stops: map[string]context.CancelFunc{}, links_: map[string]*link{},
		state: []byte("null"), cmds: make(chan json.RawMessage, 32), anyCam: *test}
	os.MkdirAll(lib, 0o755)
	s.client = &http.Client{Transport: &http.Transport{Proxy: nil, DialContext: (&net.Dialer{Timeout: 4 * time.Second}).DialContext},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	go (&http.Server{Handler: s, ReadHeaderTimeout: 10 * time.Second}).Serve(ln)
	if !*test {
		openPage(page)
	}
	s.startReceiver()
	go s.wait()
	mainLoop(s.quit) // Apple's camera framework needs the first thread
}

func (s *server) wait() {
	// Quit by itself about five minutes after the last page on this Mac is closed.
	for {
		select {
		case <-s.quit:
			return
		case <-time.After(10 * time.Second):
			s.mu.Lock()
			s.idle++
			gone := s.idle > 30
			s.mu.Unlock()
			if gone {
				s.once.Do(func() { close(s.quit) })
				return
			}
		}
	}
}
