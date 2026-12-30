//go:build !windows

package main

import (
	"context"
	"net"
	"os"
	"path"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/go-git/go-billy/v5"
	rclonenfs "github.com/rclone/rclone/cmd/serve/nfs"
	"github.com/rclone/rclone/vfs"
	nfs "github.com/willscott/go-nfs"
)

// macOS mounts NFS without extra software. The server listens on this computer only, but NFS has no
// password: other accounts here could mount it too. So it accepts one mount, ours. File handles are random.
type private struct {
	nfs.Handler
	taken atomic.Bool
	top   *topFolder
}

func (p *private) Mount(ctx context.Context, conn net.Conn, req nfs.MountRequest) (nfs.MountStatus, billy.Filesystem, []nfs.AuthFlavor) {
	status, files, flavors := p.Handler.Mount(ctx, conn, req)
	if p.taken.Load() {
		status = nfs.MountStatusErrAcces // The library sends no handle with an error.
	}
	return status, files, flavors
}

// macOS reads a folder again only when its date changes. rclone never updates the date of the top folder,
// so changes made there on the other computer would stay invisible. Its date is when its contents last changed.
type nfsFiles struct {
	billy.Filesystem
	top *topFolder
}

type topFolder struct {
	view  *vfs.VFS
	mu    sync.Mutex
	names string
	date  time.Time
}

type dated struct {
	os.FileInfo
	date time.Time
}

func (d dated) ModTime() time.Time { return d.date }

func (t *topFolder) changed() time.Time {
	list, err := t.view.ReadDir("") // Asks the other computer only when the last answer is too old.
	t.mu.Lock()
	defer t.mu.Unlock()
	if err != nil {
		return t.date
	}
	var names strings.Builder
	for _, item := range list {
		names.WriteString(item.Name() + "\n")
	}
	if now := names.String(); now != t.names {
		t.names, t.date = now, time.Now()
	}
	return t.date
}

func (f nfsFiles) info(name string, info os.FileInfo, err error) (os.FileInfo, error) {
	if name = path.Clean("/" + name); err != nil || name != "/" {
		return info, err
	}
	return dated{info, f.top.changed()}, nil
}

func (f nfsFiles) Stat(name string) (os.FileInfo, error) {
	info, err := f.Filesystem.Stat(name)
	return f.info(name, info, err)
}

func (f nfsFiles) Lstat(name string) (os.FileInfo, error) {
	info, err := f.Filesystem.Lstat(name)
	return f.info(name, info, err)
}

// rclone gets its own file system back.
func plain(f billy.Filesystem) billy.Filesystem {
	if own, ok := f.(nfsFiles); ok {
		return own.Filesystem
	}
	return f
}

func (p *private) FromHandle(handle []byte) (billy.Filesystem, []string, error) {
	f, name, err := p.Handler.FromHandle(handle)
	if err != nil {
		return nil, nil, err
	}
	return nfsFiles{f, p.top}, name, nil
}

func (p *private) ToHandle(f billy.Filesystem, name []string) []byte {
	return p.Handler.ToHandle(plain(f), name)
}

func (p *private) InvalidateHandle(f billy.Filesystem, handle []byte) error {
	return p.Handler.InvalidateHandle(plain(f), handle)
}

func (p *private) Change(f billy.Filesystem) billy.Change { return p.Handler.Change(plain(f)) }

func (p *private) FSStat(ctx context.Context, f billy.Filesystem, stat *nfs.FSStat) error {
	return p.Handler.FSStat(ctx, plain(f), stat)
}

func serveNFS(view *vfs.VFS) (port int, lock func(), stop func() error, err error) {
	opt := rclonenfs.Opt
	opt.HandleLimit = 1000000
	handler, err := rclonenfs.NewHandler(context.Background(), view, &opt)
	if err != nil {
		return 0, nil, nil, err
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, nil, nil, err
	}
	only := &private{Handler: handler, top: &topFolder{view: view}}
	go func() { _ = nfs.Serve(listener, only) }()
	return listener.Addr().(*net.TCPAddr).Port, func() { only.taken.Store(true) }, listener.Close, nil
}
