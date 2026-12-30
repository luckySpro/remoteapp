//go:build !windows

package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/rclone/rclone/backend/local"
	"github.com/rclone/rclone/fs"
	"github.com/rclone/rclone/fs/config/configmap"
	"github.com/rclone/rclone/vfs"
	"github.com/rclone/rclone/vfs/vfscommon"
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
	opt := vfscommon.Opt
	opt.DirCacheTime = fs.Duration(10 * time.Millisecond)
	view := vfs.New(context.Background(), remote, &opt)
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
	// A new file changes the date of the top folder, or macOS would not look again.
	date := func() (uint32, uint32) {
		t.Helper()
		info, _, err := target.Lookup(".")
		if err != nil {
			t.Fatal(err)
		}
		mtime := info.(*nfsc.Fattr).Mtime
		return mtime.Seconds, mtime.Nseconds
	}
	s1, n1 := date()
	time.Sleep(30 * time.Millisecond)
	if s2, n2 := date(); s1 != s2 || n1 != n2 {
		t.Fatal("the date changes without a reason")
	}
	if err := os.WriteFile(filepath.Join(dir, "b.txt"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	time.Sleep(30 * time.Millisecond)
	if s2, n2 := date(); s1 == s2 && n1 == n2 {
		t.Fatal("the date of the top folder stays the same")
	}
}
