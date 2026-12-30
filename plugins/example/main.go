// A complete RemoteApp plugin to start from: it measures how fast a port of another computer answers.
// The rules it follows are in docs/PLUGINS.md. Change the five constants and the page first.
package main

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"regexp"
	"syscall"
	"time"
)

const (
	id     = "example"
	nameZh = "测速" // on the button, at most 12 characters
	nameEn = "Latency"
	open   = "/#computer" // RemoteApp adds ?name=…&host=…&os=…
	help   = "/#help"
)

//go:embed web
var files embed.FS

var remoteApp = regexp.MustCompile(`^http://127\.0\.0\.1:\d{1,5}$`)

func main() {
	port := flag.Int("port", 4179, "local port, 4179 while developing")
	flag.Parse()
	// This computer only. When the port is taken, another copy is already running.
	listener, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", *port))
	if err != nil {
		log.Fatal(err)
	}
	ctx, quit := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer quit()
	server := &http.Server{Handler: routes(*port, quit), ReadHeaderTimeout: 10 * time.Second}
	go func() {
		if err := server.Serve(listener); !errors.Is(err, http.ErrServerClosed) {
			log.Fatal(err)
		}
	}()
	fmt.Printf("http://127.0.0.1:%d\n", *port)
	<-ctx.Done()
	end, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_ = server.Shutdown(end)
}

func routes(port int, quit func()) http.Handler {
	self := fmt.Sprintf("127.0.0.1:%d", port)
	page, _ := fs.Sub(files, "web")
	own := http.NewServeMux()
	own.Handle("GET /", http.FileServerFS(page))
	own.HandleFunc("POST /api/measure", measure)

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// A website can point its own name at 127.0.0.1. Then Host is wrong.
		if r.Host != self {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		origin := r.Header.Get("Origin")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")

		// The two addresses RemoteApp uses. Its window is a page of this computer, on another port.
		if remoteApp.MatchString(origin) {
			switch r.Method + " " + r.URL.Path {
			case "GET /remoteapp-plugin.json":
				allow(w, origin)
				answer(w, map[string]any{
					"remoteappPlugin": 1, "id": id, "name": map[string]string{"zh": nameZh, "en": nameEn},
					"open": open, "help": help, "os": []string{"macos", "windows", "linux"},
				})
				return
			case "POST /remoteapp-plugin/stop":
				// Work that must not be cut off: answer {"busy": true} unless the address has ?force.
				allow(w, origin)
				answer(w, map[string]bool{"stopping": true})
				quit()
				return
			}
		}

		// Everything else belongs to the plugin's own page.
		if (origin != "" || r.Method != http.MethodGet) && origin != "http://"+self {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		w.Header().Set("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
		own.ServeHTTP(w, r)
	})
}

func allow(w http.ResponseWriter, origin string) {
	w.Header().Set("Access-Control-Allow-Origin", origin)
	w.Header().Set("Vary", "Origin")
}

func measure(w http.ResponseWriter, r *http.Request) {
	var ask struct {
		Host string `json:"host"`
		Port uint16 `json:"port"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&ask) != nil || ask.Host == "" || ask.Port == 0 {
		http.Error(w, "Bad request", http.StatusBadRequest)
		return
	}
	began := time.Now()
	conn, err := net.DialTimeout("tcp", net.JoinHostPort(ask.Host, fmt.Sprint(ask.Port)), 5*time.Second)
	if err != nil {
		answer(w, map[string]string{"error": err.Error()})
		return
	}
	took := time.Since(began)
	conn.Close()
	answer(w, map[string]float64{"ms": float64(took.Microseconds()) / 1000})
}

func answer(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(value)
}
