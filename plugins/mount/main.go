// RemoteApp Mount shows a folder of another computer as a disk on this one. It reads and writes over the
// system's own ssh client; rclone's file cache and mount code do the rest.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"
)

var version = "dev"

func main() {
	port := flag.Int("port", 4178, "local port of the page")
	flag.Parse()
	config, err := os.UserConfigDir()
	if err != nil {
		log.Fatal(err)
	}
	home, err := os.UserHomeDir()
	if err != nil {
		log.Fatal(err)
	}
	// Only one copy may run: the port is taken before any disk is touched.
	listener, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", *port))
	if err != nil {
		log.Fatal("Already running, or the port is in use: ", err)
	}
	disks, err := openDisks(filepath.Join(config, "RemoteApp Mount"), filepath.Join(home, "RemoteApp"))
	if err != nil {
		log.Fatal(err)
	}
	stop := make(chan struct{}, 1)
	server := &http.Server{Handler: routes(disks, *port, stop), ReadHeaderTimeout: 10 * time.Second}
	go func() {
		if err := server.Serve(listener); !errors.Is(err, http.ErrServerClosed) {
			log.Fatal(err)
		}
	}()
	fmt.Printf("RemoteApp Mount %s → http://127.0.0.1:%d\n", version, *port)
	go disks.restore()

	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	select {
	case <-signals:
	case <-stop:
	}
	disks.close()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_ = server.Shutdown(ctx)
}
