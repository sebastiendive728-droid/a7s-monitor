package main

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

var kinds = map[string]string{".jpg": "photo", ".jpeg": "photo", ".heic": "photo", ".hif": "photo", ".heif": "photo", ".arw": "raw", ".cr2": "raw", ".cr3": "raw", ".crw": "raw", ".dng": "raw", ".png": "photo",
	".mp4": "video", ".mov": "video", ".mts": "video", ".m2ts": "video", ".mxf": "video", ".webm": "video", ".crm": "video"}

func safeName(n string) (string, error) {
	n = filepath.Base(strings.ReplaceAll(n, "\\", "/"))
	if strings.HasPrefix(n, ".") || kinds[strings.ToLower(filepath.Ext(n))] == "" || len(n) > 120 {
		return "", errors.New("not a photo or video name")
	}
	return n, nil
}

// free returns a name that is not taken yet: cameras restart their numbering.
func (s *server) free(n string) string {
	e := filepath.Ext(n)
	for i, t := 2, n; ; i++ {
		if _, err := os.Lstat(filepath.Join(s.media, t)); os.IsNotExist(err) {
			return t
		}
		t = fmt.Sprintf("%s-%d%s", strings.TrimSuffix(n, e), i, e)
	}
}

func part(n string) string { return "." + n + ".part" }

// save fetches one photo or clip from a camera into the library.
func (s *server) save(b request) (string, error) {
	n, err := safeName(b.Name)
	if err != nil {
		return "", err
	}
	tmp := filepath.Join(s.media, part(b.Sid+"-"+n))
	if b.Ptp {
		rc, d, err := s.ptp(b.Sid, b.Code, b.Params, nil)
		if err != nil {
			return "", err
		}
		if rc != 0x2001 {
			return "", fmt.Errorf("The camera kept that file (0x%x)", rc)
		}
		flag := os.O_CREATE | os.O_WRONLY
		if b.At == 0 {
			flag |= os.O_TRUNC
		}
		f, err := os.OpenFile(tmp, flag, 0o644)
		if err != nil {
			return "", err
		}
		_, err = f.WriteAt(d, b.At)
		if e := f.Close(); err == nil {
			err = e
		}
		if err != nil {
			return "", err
		}
		if b.Size > 0 && !b.End {
			return "", nil
		}
		if st, err := os.Stat(tmp); b.Size > 0 && (err != nil || st.Size() != b.Size) {
			os.Remove(tmp)
			return "", errors.New("The clip did not arrive complete")
		}
	} else {
		if _, err := s.cameraURL(b.URL); err != nil {
			return "", err
		}
		res, err := s.client.Get(b.URL)
		if err != nil {
			return "", errors.New("The camera did not send the file")
		}
		defer res.Body.Close()
		if res.StatusCode != 200 {
			return "", errors.New("The camera did not send the file")
		}
		if err := writeFile(tmp, res.Body, res.ContentLength); err != nil {
			return "", err
		}
	}
	return s.keep(tmp, n)
}

var keepMu sync.Mutex

func (s *server) keep(tmp, n string) (string, error) {
	keepMu.Lock()
	defer keepMu.Unlock()
	n = s.free(n)
	return n, os.Rename(tmp, filepath.Join(s.media, n))
}

func writeFile(path string, r io.Reader, want int64) error {
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	n, err := io.Copy(f, r)
	if e := f.Close(); err == nil {
		err = e
	}
	if err == nil && want > 0 && n != want {
		err = errors.New("The file did not arrive complete")
	}
	if err != nil {
		os.Remove(path)
	}
	return err
}

type item struct {
	Name string `json:"name"`
	Kind string `json:"kind"`
	Size int64  `json:"size"`
	Time int64  `json:"time"`
}

func (s *server) serveMedia(w http.ResponseWriter, r *http.Request, phone bool, reply func(any)) {
	q := r.URL.Query()
	if q.Get("name") == "" {
		out := []item{}
		es, _ := os.ReadDir(s.media)
		for _, e := range es {
			k := kinds[strings.ToLower(filepath.Ext(e.Name()))]
			if i, err := e.Info(); err == nil && k != "" && i.Mode().IsRegular() && !strings.HasPrefix(e.Name(), ".") {
				out = append(out, item{e.Name(), k, i.Size(), max(i.ModTime().UnixMilli(), s.receivedAt(e.Name()))})
			}
		}
		sort.Slice(out, func(a, b int) bool { return out[a].Time > out[b].Time })
		reply(out)
		return
	}
	n, err := safeName(q.Get("name"))
	if err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	path := filepath.Join(s.media, n)
	switch q.Get("do") {
	case "":
		w.Header().Set("Cache-Control", "private, max-age=3600")
		http.ServeFile(w, r, path)
	case "thumb":
		t := s.thumb(path, n)
		if t == "" {
			http.Error(w, "no preview", 404)
			return
		}
		w.Header().Set("Cache-Control", "private, max-age=3600")
		http.ServeFile(w, r, t)
	case "put": // recorded in the page, sent in pieces
		if phone || r.Method != "POST" {
			http.Error(w, "Only on the Mac", 403)
			return
		}
		tmp := filepath.Join(s.media, part("rec-"+n))
		flag := os.O_CREATE | os.O_WRONLY | os.O_APPEND
		if q.Get("start") != "" {
			flag |= os.O_TRUNC
		}
		f, err := os.OpenFile(tmp, flag, 0o644)
		if err == nil {
			_, err = io.Copy(f, r.Body)
			f.Close()
		}
		if err == nil && q.Get("end") != "" {
			n, err = s.keep(tmp, n)
		}
		if err != nil {
			http.Error(w, "Could not save the recording: "+err.Error(), 500)
			return
		}
		reply(map[string]string{"name": n})
	case "open", "show", "delete", "resolve":
		if phone || r.Method != "POST" {
			http.Error(w, "Only on the Mac", 403)
			return
		}
		var err error
		switch q.Get("do") {
		case "open":
			err = exec.Command("open", path).Run()
		case "show":
			err = exec.Command("open", "-R", path).Run()
		case "resolve":
			if exec.Command("open", "-a", "DaVinci Resolve").Run() != nil {
				err = errors.New("DaVinci Resolve was not found on this Mac")
			} else {
				err = exec.Command("open", "-R", path).Run()
			}
		case "delete":
			home, _ := os.UserHomeDir()
			bin := filepath.Join(home, ".Trash", fmt.Sprintf("%d %s", time.Now().Unix(), n))
			if err = os.Rename(path, bin); err != nil {
				err = errors.New("Could not move it to the Trash. Delete it in Finder instead.")
			}
		}
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		reply(true)
	}
}

var thumbs = make(chan struct{}, 2)

// thumb has macOS draw a preview; it understands raw photos and videos.
func (s *server) thumb(path, n string) string {
	st, err := os.Stat(path)
	if err != nil {
		return ""
	}
	dir := filepath.Join(s.dir, "thumbs", fmt.Sprintf("%d", st.ModTime().UnixNano()))
	out := filepath.Join(dir, n+".png")
	if _, err := os.Stat(out); err == nil {
		return out
	}
	thumbs <- struct{}{}
	defer func() { <-thumbs }()
	os.MkdirAll(dir, 0o700)
	c := exec.Command("qlmanage", "-t", "-s", "480", "-o", dir, path)
	if c.Start() != nil {
		return ""
	}
	t := time.AfterFunc(15*time.Second, func() { c.Process.Kill() })
	c.Wait()
	t.Stop()
	if _, err := os.Stat(out); err != nil {
		return ""
	}
	return out
}

// ---- memory cards, and cameras plugged in as a drive

type card struct {
	Path  string `json:"path"`
	Name  string `json:"name"`
	Files int    `json:"files"`
	Bytes int64  `json:"bytes"`
	Today int    `json:"today"`
}

func volumesDir() string {
	if v := os.Getenv("A7S_VOLUMES"); v != "" {
		return v
	}
	return "/Volumes"
}

type cardFile struct {
	path, name string
	size       int64
	mod        time.Time
}

// have answers whether a camera file is already in the library, by type, size and time.
func (s *server) have() func(ext string, size int64, t time.Time) bool {
	have := map[string]bool{}
	es, _ := os.ReadDir(s.media)
	id := func(ext string, size int64, t time.Time) string {
		return fmt.Sprintf("%s %d %d", strings.ToLower(ext), size, t.Unix()/3) // card clocks tick in 2 s steps
	}
	for _, e := range es {
		if i, err := e.Info(); err == nil {
			for _, d := range []time.Duration{-3 * time.Second, 0, 3 * time.Second} {
				have[id(filepath.Ext(e.Name()), i.Size(), i.ModTime().Add(d))] = true
			}
		}
	}
	return func(ext string, size int64, t time.Time) bool { return have[id(ext, size, t)] }
}

// newFiles lists photos and videos on a card that the library does not have yet.
func (s *server) newFiles(root string) []cardFile {
	have := s.have()
	var out []cardFile
	for _, d := range []string{"DCIM", "PRIVATE/M4ROOT/CLIP", "PRIVATE/AVCHD/BDMV/STREAM", "MP_ROOT", "CLIP", "CONTENTS", "PRIVATE/XDROOT/Clip", "XDROOT/Clip"} {
		filepath.WalkDir(filepath.Join(root, d), func(p string, e os.DirEntry, err error) error {
			if err != nil || e.IsDir() || strings.HasPrefix(e.Name(), ".") {
				return nil
			}
			n, err := safeName(e.Name())
			if err != nil {
				return nil
			}
			if i, err := e.Info(); err == nil && i.Mode().IsRegular() && !have(filepath.Ext(n), i.Size(), i.ModTime()) {
				out = append(out, cardFile{p, n, i.Size(), i.ModTime()})
			}
			return nil
		})
	}
	sort.Slice(out, func(a, b int) bool { return out[a].mod.After(out[b].mod) })
	return out
}

func isCard(root string) bool {
	for _, d := range []string{"DCIM", "PRIVATE/M4ROOT", "PRIVATE/AVCHD", "MP_ROOT", "CONTENTS/CLIPS001", "PRIVATE/XDROOT", "XDROOT"} {
		if st, err := os.Stat(filepath.Join(root, d)); err == nil && st.IsDir() {
			return true
		}
	}
	return false
}

func today(t time.Time) bool { return t.Format("20060102") == time.Now().Format("20060102") }

func (s *server) cards() []card {
	out := []card{}
	es, _ := os.ReadDir(volumesDir())
	for _, e := range es {
		root := filepath.Join(volumesDir(), e.Name())
		if e.Type()&os.ModeSymlink != 0 || !isCard(root) {
			continue
		}
		c := card{Path: e.Name(), Name: e.Name()}
		for _, f := range s.newFiles(root) {
			c.Files++
			c.Bytes += f.size
			if today(f.mod) {
				c.Today++
			}
		}
		out = append(out, c)
	}
	return out
}

type job struct {
	mu    sync.Mutex
	Busy  bool   `json:"busy"`
	Done  int    `json:"done"`
	Total int    `json:"total"`
	Error string `json:"error"`
}

func (j *job) status() any {
	j.mu.Lock()
	defer j.mu.Unlock()
	return map[string]any{"busy": j.Busy, "done": j.Done, "total": j.Total, "error": j.Error}
}

// startImport copies from a card. Nothing on the card is changed.
func (s *server) startImport(name, since string) {
	root := filepath.Join(volumesDir(), filepath.Base(name))
	j := &s.card
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.Busy || !isCard(root) {
		return
	}
	j.Busy, j.Done, j.Total, j.Error = true, 0, 0, ""
	go func() {
		var list []cardFile
		for _, f := range s.newFiles(root) {
			if since != "today" || today(f.mod) {
				list = append(list, f)
			}
		}
		j.mu.Lock()
		j.Total = len(list)
		j.mu.Unlock()
		problem := ""
		for _, f := range list {
			if err := s.copyIn(f); err != nil {
				problem = "Import stopped: " + err.Error()
				break
			}
			j.mu.Lock()
			j.Done++
			j.mu.Unlock()
		}
		j.mu.Lock()
		j.Busy, j.Error = false, problem
		j.mu.Unlock()
	}()
}

func (s *server) copyIn(f cardFile) error {
	r, err := os.Open(f.path)
	if err != nil {
		return err
	}
	defer r.Close()
	tmp := filepath.Join(s.media, part("card-"+f.name))
	if err := writeFile(tmp, r, f.size); err != nil {
		return err
	}
	os.Chtimes(tmp, f.mod, f.mod)
	_, err = s.keep(tmp, f.name)
	return err
}
