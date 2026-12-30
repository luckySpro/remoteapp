package main

import (
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"regexp"
	"runtime"
)

//go:embed web
var files embed.FS

var remoteApp = regexp.MustCompile(`^http://127\.0\.0\.1:\d{1,5}$`)

// routes answers this computer only. RemoteApp's own page may read the card and ask the program to quit.
func routes(disks *Disks, port int, stop chan<- struct{}) http.Handler {
	self := fmt.Sprintf("127.0.0.1:%d", port)
	card := map[string]any{
		"remoteappPlugin": 1, "id": "mount", "name": map[string]string{"zh": "挂载", "en": "Mount"},
		"open": "/#add", "help": "/#help", "os": []string{"macos", "linux", "windows"},
	}
	page, _ := fs.Sub(files, "web")
	own := http.NewServeMux()
	own.Handle("GET /", http.FileServerFS(page))
	own.HandleFunc("GET /api/disks", func(w http.ResponseWriter, _ *http.Request) {
		answer(w, map[string]any{"system": runtime.GOOS, "version": version, "disks": disks.list()}, nil)
	})
	own.HandleFunc("POST /api/disks", func(w http.ResponseWriter, r *http.Request) {
		var disk Disk
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&disk) != nil {
			answer(w, nil, problem("请求格式不正确。"))
			return
		}
		id, err := disks.put(disk)
		answer(w, map[string]string{"id": id}, err)
	})
	own.HandleFunc("POST /api/disks/{id}/{action}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		var err error
		switch r.PathValue("action") {
		case "mount":
			err = disks.mount(id)
		case "unmount":
			err = disks.unmount(id, r.URL.Query().Has("force"))
		case "remove":
			err = disks.remove(id)
		case "open":
			var e *entry
			if e, err = disks.find(id); err == nil {
				for _, s := range disks.list() {
					if s.ID == e.ID && s.Place != "" {
						err = reveal(s.Place)
					}
				}
			}
		default:
			http.NotFound(w, r)
			return
		}
		answer(w, map[string]bool{"ok": true}, err)
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != self || r.Header.Get("X-Forwarded-For") != "" {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		origin := r.Header.Get("Origin")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		cardRequest := r.Method == http.MethodGet && r.URL.Path == "/remoteapp-plugin.json"
		stopRequest := r.Method == http.MethodPost && r.URL.Path == "/remoteapp-plugin/stop"
		if (cardRequest || stopRequest) && remoteApp.MatchString(origin) {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
			switch {
			case cardRequest:
				answer(w, card, nil)
			case !r.URL.Query().Has("force") && disks.pending() > 0:
				answer(w, map[string]bool{"busy": true}, nil)
			default:
				answer(w, map[string]bool{"stopping": true}, nil)
				select {
				case stop <- struct{}{}:
				default:
				}
			}
			return
		}
		if (origin != "" || r.Method != http.MethodGet) && origin != "http://"+self || r.Header.Get("Sec-Fetch-Site") == "cross-site" && r.URL.Path != "/" {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		w.Header().Set("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
		own.ServeHTTP(w, r)
	})
}

func answer(w http.ResponseWriter, value any, err error) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if err != nil {
		w.WriteHeader(http.StatusConflict)
		message := "操作没有完成：" + firstLine(err.Error())
		var known problem
		if errors.As(err, &known) {
			message = string(known)
		}
		value = map[string]any{"error": message, "pending": errors.Is(err, errPending)}
	}
	_ = json.NewEncoder(w).Encode(value)
}
