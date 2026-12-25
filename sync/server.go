package main

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"
)

// The extension keeps this data in localStorage, whose 5M-character quota is at most 15 MB of UTF-8.
const maxBodyBytes = 16 << 20

type server struct {
	cfg    Config
	origin string
	token  string
	mu     sync.Mutex
}

func startServer(cfg Config, origin, token string) error {
	s := &server{cfg: cfg, origin: origin, token: token}
	srv := &http.Server{Handler: s.handler(), ReadTimeout: 10 * time.Second}
	stopped := make(chan error, 2)
	// Browsers try ::1 first for localhost; leaving it free would let another account collect the token there.
	for _, host := range []string{"127.0.0.1", "::1"} {
		ln, err := net.Listen("tcp", net.JoinHostPort(host, strconv.Itoa(cfg.Port)))
		if err != nil {
			return err
		}
		defer ln.Close()
		go func() { stopped <- srv.Serve(ln) }()
	}
	return <-stopped
}

// makePrivate covers files written with a wider mode, which a push would only replace one by one.
func makePrivate(path string) error {
	for _, p := range []string{path, path + ".bak.1", path + ".bak.2"} {
		if err := os.Chmod(p, 0600); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	return nil
}

func (s *server) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/health", handleHealth)
	mux.HandleFunc("/suggestions", s.handleSuggestions)
	return s.guard(mux)
}

// guard sends no CORS headers: the extension's host permission exempts it from CORS, and nothing else may read a reply.
func (s *server) guard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// A rebound DNS name reaches this socket but still shows up in Host.
		if r.Host != fmt.Sprintf("localhost:%d", s.cfg.Port) && r.Host != fmt.Sprintf("127.0.0.1:%d", s.cfg.Port) {
			http.Error(w, "Host not allowed", http.StatusForbidden)
			return
		}
		// Chromium omits Origin on an extension's GETs, so only the token vouches for those.
		origin := r.Header.Get("Origin")
		if origin != s.origin && (origin != "" || r.Method != http.MethodGet) {
			http.Error(w, "Origin not allowed", http.StatusForbidden)
			return
		}
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("X-Asa-Token")), []byte(s.token)) != 1 {
			http.Error(w, "Token missing or wrong", http.StatusUnauthorized)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func handleHealth(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusOK)
	w.Write([]byte("ok"))
}

func (s *server) handleSuggestions(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()

	switch r.Method {
	case "GET":
		data, err := os.ReadFile(s.cfg.FilePath)
		if err != nil {
			if os.IsNotExist(err) {
				w.Header().Set("Content-Type", "application/json")
				w.Write([]byte(`{"version":1,"entries":{}}`))
				return
			}
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write(data)

	case "POST":
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxBodyBytes))
		if err != nil {
			var tooLarge *http.MaxBytesError
			if errors.As(err, &tooLarge) {
				http.Error(w, "Body too large", http.StatusRequestEntityTooLarge)
				return
			}
			http.Error(w, "Failed to read body", http.StatusBadRequest)
			return
		}
		if err := checkSuggestions(body); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		// Another browser may still hold everything a reset erased, and would post it back.
		if erasedAt(body) < s.fileErasedAt() {
			http.Error(w, "The file was erased since this browser last read it", http.StatusConflict)
			return
		}
		if err := replaceWithBackup(s.cfg.FilePath, body); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		w.WriteHeader(http.StatusOK)
		w.Write([]byte("ok"))

	default:
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
	}
}

// checkSuggestions leaves entry fields alone: refusing one odd entry, say from an import, would stop every later push.
func checkSuggestions(body []byte) error {
	var data struct {
		Version int                       `json:"version"`
		Entries map[string]map[string]any `json:"entries"`
	}
	if err := json.Unmarshal(body, &data); err != nil {
		return fmt.Errorf("invalid suggestions: %w", err)
	}
	if data.Version != 1 || data.Entries == nil {
		return errors.New("invalid suggestions: want version 1 and entries")
	}
	return nil
}

// replaceWithBackup copies the current file to .bak.1 instead of moving it, so path always holds a complete file.
func replaceWithBackup(path string, data []byte) error {
	current, err := os.ReadFile(path)
	if err == nil {
		bak1 := path + ".bak.1"
		if err := os.Rename(bak1, path+".bak.2"); err != nil && !os.IsNotExist(err) {
			return err
		}
		if err := writeFileAtomic(bak1, current); err != nil {
			return err
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	return writeFileAtomic(path, data)
}

// writeFileAtomic leaves path readable by its owner only, the mode os.CreateTemp gives.
func writeFileAtomic(path string, data []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".asa-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

// erasedAt is when a reset last erased the data, or 0.
func erasedAt(data []byte) float64 {
	var d struct {
		ErasedAt float64 `json:"erasedAt"`
	}
	json.Unmarshal(data, &d)
	return d.ErasedAt
}

func (s *server) fileErasedAt() float64 {
	current, _ := os.ReadFile(s.cfg.FilePath)
	return erasedAt(current)
}
