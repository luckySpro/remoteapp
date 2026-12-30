//go:build !windows

package main

import (
	"context"
	"net"
	"sync/atomic"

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
}

func (p *private) Mount(ctx context.Context, conn net.Conn, req nfs.MountRequest) (nfs.MountStatus, billy.Filesystem, []nfs.AuthFlavor) {
	status, files, flavors := p.Handler.Mount(ctx, conn, req)
	if p.taken.Load() {
		status = nfs.MountStatusErrAcces // The library sends no handle with an error.
	}
	return status, files, flavors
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
	only := &private{Handler: handler}
	go func() { _ = nfs.Serve(listener, only) }()
	return listener.Addr().(*net.TCPAddr).Port, func() { only.taken.Store(true) }, listener.Close, nil
}
