package main

import (
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

const (
	testHost   = "localhost:29532"
	testOrigin = "chrome-extension://djeoodmcflpggcdjjbkdnimpjkcdddgb"
	testToken  = "0123456789abcdef0123456789abcdef"
	validBody  = `{"version":1,"entries":{"https://a.example":{"url":"https://a.example","title":"A","visitCount":2,"lastVisit":1.5,"frecency":200,"source":"seed"}},"exportedAt":1}`
)

func newTestServer(t *testing.T) (*server, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "suggestions.json")
	return &server{cfg: Config{FilePath: path, Port: 29532}, origin: testOrigin, token: testToken}, path
}

func send(s *server, method, path, host, origin, token, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.Host = host
	if origin != "" {
		r.Header.Set("Origin", origin)
	}
	if token != "" {
		r.Header.Set("X-Asa-Token", token)
	}
	w := httptest.NewRecorder()
	s.handler().ServeHTTP(w, r)
	return w
}

func mustWrite(t *testing.T, path, data string, mode os.FileMode) {
	t.Helper()
	if err := os.WriteFile(path, []byte(data), mode); err != nil {
		t.Fatal(err)
	}
}

func wantFile(t *testing.T, path, want string) {
	t.Helper()
	got, err := os.ReadFile(path)
	if err != nil || string(got) != want {
		t.Errorf("%s = %.80q, %v; want %.80q", filepath.Base(path), got, err, want)
	}
}

func TestGuard(t *testing.T) {
	const stored = `{"version":1,"entries":{},"stored":true}`
	tests := []struct {
		name, method, path, host, origin, token string
		want                                    int
	}{
		{"extension read, which has no Origin", "GET", "/suggestions", testHost, "", testToken, 200},
		{"extension read with Origin", "GET", "/suggestions", testHost, testOrigin, testToken, 200},
		{"extension read by address", "GET", "/suggestions", "127.0.0.1:29532", "", testToken, 200},
		{"extension health", "GET", "/health", testHost, "", testToken, 200},
		{"read without token", "GET", "/suggestions", testHost, "", "", 401},
		{"read with wrong token", "GET", "/suggestions", testHost, "", strings.Repeat("0", 32), 401},
		{"write without token", "POST", "/suggestions", testHost, testOrigin, "", 401},
		{"health without token", "GET", "/health", testHost, "", "", 401},
		{"hostile origin read", "GET", "/suggestions", testHost, "https://evil.example", testToken, 403},
		{"hostile origin write", "POST", "/suggestions", testHost, "https://evil.example", testToken, 403},
		{"opaque origin write", "POST", "/suggestions", testHost, "null", testToken, 403},
		{"other extension", "POST", "/suggestions", testHost, "chrome-extension://" + strings.Repeat("a", 32), testToken, 403},
		{"write without Origin", "POST", "/suggestions", testHost, "", testToken, 403},
		{"preflight", "OPTIONS", "/suggestions", testHost, "https://evil.example", "", 403},
		{"rebound host", "GET", "/suggestions", "evil.example:29532", "", testToken, 403},
		{"rebound host write", "POST", "/suggestions", "evil.example:29532", testOrigin, testToken, 403},
		{"loopback host on another port", "GET", "/suggestions", "localhost:80", "", testToken, 403},
		{"loopback host as a prefix", "GET", "/suggestions", "localhost:29532.evil.example", "", testToken, 403},
		{"path and port change", "PATCH", "/config", testHost, testOrigin, testToken, 404},
		{"config read", "GET", "/config", testHost, "", testToken, 404},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s, path := newTestServer(t)
			mustWrite(t, path, stored, 0600)
			w := send(s, tt.method, tt.path, tt.host, tt.origin, tt.token, validBody)
			if w.Code != tt.want {
				t.Errorf("status = %d, want %d", w.Code, tt.want)
			}
			if w.Code != 200 && strings.Contains(w.Body.String(), "stored") {
				t.Error("refusal leaks the stored data")
			}
			if h := w.Header().Get("Access-Control-Allow-Origin"); h != "" {
				t.Errorf("Access-Control-Allow-Origin = %q, want none", h)
			}
			wantFile(t, path, stored)
		})
	}
}

func TestPushKeepsBackupsPrivate(t *testing.T) {
	s, path := newTestServer(t)
	mustWrite(t, path, "old", 0644)
	mustWrite(t, path+".bak.1", "older", 0644)
	if err := makePrivate(path); err != nil {
		t.Fatal(err)
	}

	if w := send(s, "POST", "/suggestions", testHost, testOrigin, testToken, validBody); w.Code != 200 {
		t.Fatalf("status = %d: %s", w.Code, w.Body)
	}
	wantFile(t, path, validBody)
	wantFile(t, path+".bak.1", "old")
	wantFile(t, path+".bak.2", "older")
	for _, p := range []string{path, path + ".bak.1", path + ".bak.2"} {
		info, err := os.Stat(p)
		if err != nil || info.Mode().Perm() != 0600 {
			t.Errorf("%s mode = %v, %v; want 0600", filepath.Base(p), info.Mode(), err)
		}
	}
	if w := send(s, "GET", "/suggestions", testHost, "", testToken, ""); w.Body.String() != validBody {
		t.Errorf("read back %q", w.Body)
	}
}

func TestPushKeepsOddEntries(t *testing.T) {
	s, path := newTestServer(t)
	const odd = `{"version":1,"entries":{"a":{"url":"a","visitCount":"3"}}}`
	if w := send(s, "POST", "/suggestions", testHost, testOrigin, testToken, odd); w.Code != 200 {
		t.Errorf("status = %d: %s", w.Code, w.Body)
	}
	wantFile(t, path, odd)
}

func freePort(t *testing.T) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	return ln.Addr().(*net.TCPAddr).Port
}

func TestServesBothLoopbacksOnly(t *testing.T) {
	port := strconv.Itoa(freePort(t))
	number, _ := strconv.Atoi(port)
	go startServer(Config{FilePath: filepath.Join(t.TempDir(), "s.json"), Port: number}, testOrigin, testToken)
	for _, host := range []string{"127.0.0.1", "::1"} {
		r, _ := http.NewRequest("GET", "http://"+net.JoinHostPort(host, port)+"/suggestions", nil)
		r.Host = "localhost:" + port
		var res *http.Response
		var err error
		for i := 0; i < 50; i++ {
			if res, err = http.DefaultClient.Do(r); err == nil {
				break
			}
			time.Sleep(20 * time.Millisecond)
		}
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != 401 {
			t.Errorf("%s without token = %d, want 401", host, res.StatusCode)
		}
	}
	addrs, _ := net.InterfaceAddrs()
	for _, addr := range addrs {
		ip := addr.(*net.IPNet).IP
		if ip.IsLoopback() || ip.IsLinkLocalUnicast() {
			continue
		}
		if conn, err := net.DialTimeout("tcp", net.JoinHostPort(ip.String(), port), time.Second); err == nil {
			conn.Close()
			t.Errorf("reachable from the network at %s", ip)
		}
	}
}

func TestRefusesToStartBesideAnotherListener(t *testing.T) {
	port := freePort(t)
	ln, err := net.Listen("tcp", net.JoinHostPort("::1", strconv.Itoa(port)))
	if err != nil {
		t.Skip("no IPv6 loopback")
	}
	defer ln.Close()
	stopped := make(chan error, 1)
	go func() { stopped <- startServer(Config{Port: port}, testOrigin, testToken) }()
	select {
	case <-stopped:
	case <-time.After(2 * time.Second):
		t.Error("kept running while another program holds ::1")
	}
}

func TestReadBeforeFirstPush(t *testing.T) {
	s, _ := newTestServer(t)
	if w := send(s, "GET", "/suggestions", testHost, "", testToken, ""); w.Code != 200 || w.Body.String() != `{"version":1,"entries":{}}` {
		t.Errorf("got %d %q", w.Code, w.Body)
	}
}

func TestFailedWriteKeepsFile(t *testing.T) {
	s, path := newTestServer(t)
	mustWrite(t, path, "old", 0600)
	dir := filepath.Dir(path)
	os.Chmod(dir, 0500)
	defer os.Chmod(dir, 0700)
	if w := send(s, "POST", "/suggestions", testHost, testOrigin, testToken, validBody); w.Code != 500 {
		t.Errorf("status = %d, want 500", w.Code)
	}
	wantFile(t, path, "old")
}

func TestPushRejectsBadBodies(t *testing.T) {
	tests := []struct {
		name, body string
		want       int
	}{
		{"not JSON", "a=b", 400},
		{"array", "[]", 400},
		{"empty object", "{}", 400},
		{"unknown version", `{"version":2,"entries":{}}`, 400},
		{"entries not an object", `{"version":1,"entries":[]}`, 400},
		{"entry not an object", `{"version":1,"entries":{"a":"b"}}`, 400},
		{"trailing data", validBody + "x", 400},
		{"too large", `{"version":1,"entries":{},"x":"` + strings.Repeat("x", maxBodyBytes) + `"}`, 413},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s, path := newTestServer(t)
			mustWrite(t, path, "old", 0600)
			if w := send(s, "POST", "/suggestions", testHost, testOrigin, testToken, tt.body); w.Code != tt.want {
				t.Errorf("status = %d, want %d", w.Code, tt.want)
			}
			wantFile(t, path, "old")
		})
	}
}

func TestLoadToken(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "token")
	first, err := loadToken(dir)
	if err != nil || len(first) != 64 {
		t.Fatalf("new token %q, %v", first, err)
	}
	if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0600 {
		t.Errorf("token file: %v, %v; want 0600", info, err)
	}
	if again, err := loadToken(dir); err != nil || again != first {
		t.Errorf("second load = %q, %v; want the same token", again, err)
	}
	if err := os.Chmod(path, 0644); err != nil {
		t.Fatal(err)
	}
	if again, err := loadToken(dir); err != nil || again != first {
		t.Errorf("load of a 0644 token = %q, %v; want the same token", again, err)
	}
	if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0600 {
		t.Errorf("0644 token file after load: %v, %v; want 0600", info, err)
	}
	if other, err := loadToken(t.TempDir()); err != nil || other == first {
		t.Errorf("another folder got %q, %v; want a different token", other, err)
	}
	mustWrite(t, path, testToken[:31], 0600)
	if token, err := loadToken(dir); err == nil {
		t.Errorf("short token file accepted as %q", token)
	}
}

func TestExtensionOrigin(t *testing.T) {
	if got := unpackedExtensionID("/Users/you/asa"); "chrome-extension://"+got != testOrigin {
		t.Errorf("id = %s", got)
	}
	if got, err := extensionOrigin(Config{ExtensionID: "abc"}); err != nil || got != "chrome-extension://abc" {
		t.Errorf("configured origin = %q, %v", got, err)
	}
}

func TestPushFromBeforeAnEraseIsRefused(t *testing.T) {
	s, path := newTestServer(t)
	const erased = `{"version":1,"entries":{},"erasedAt":5}`
	const later = `{"version":1,"entries":{"https://b.example":{}},"erasedAt":5}`
	for _, step := range []struct {
		body string
		want int
		file string
	}{
		{validBody, 200, validBody},
		{erased, 200, erased},
		{validBody, 409, erased},
		{later, 200, later},
		{validBody, 409, later},
	} {
		if w := send(s, "POST", "/suggestions", testHost, testOrigin, testToken, step.body); w.Code != step.want {
			t.Errorf("push of %.60s = %d, want %d", step.body, w.Code, step.want)
		}
		wantFile(t, path, step.file)
	}
}
