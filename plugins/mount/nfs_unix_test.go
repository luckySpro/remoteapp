//go:build !windows

package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/rclone/rclone/backend/local"
	"github.com/rclone/rclone/fs/config/configmap"
	"github.com/rclone/rclone/vfs"
	nfsc "github.com/willscott/go-nfs-client/nfs"
	"github.com/willscott/go-nfs-client/nfs/rpc"
)

func TestNFSServesOneMountOnly(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("hi"), 0o600); err != nil {
		t.Fatal(err)
	}
	remote, err := local.NewFs(context.Background(), "test", dir, configmap.Simple{})
	if err != nil {
		t.Fatal(err)
	}
	view := vfs.New(context.Background(), remote, nil)
	defer view.Shutdown()
	port, lock, stop, err := serveNFS(view)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = stop() }()
	mount := func() (*nfsc.Target, error) {
		client, err := rpc.DialTCP("tcp", fmt.Sprintf("127.0.0.1:%d", port), false)
		if err != nil {
			return nil, err
		}
		m := nfsc.Mount{Client: client}
		return m.Mount("/", rpc.AuthNull)
	}
	target, err := mount()
	if err != nil {
		t.Fatal(err)
	}
	lock()
	if _, err := mount(); err == nil {
		t.Fatal("a second mount was accepted")
	}
	if _, _, err := target.Lookup("a.txt"); err != nil {
		t.Fatal("the first mount stopped working: ", err)
	}
}
