package main

import (
	"fmt"
	"os"
	"os/exec"
	"strings"

	"github.com/rclone/rclone/vfs"
	"github.com/rclone/rclone/vfs/vfscommon"
)

func ready() error { return nil }

func own(opt *vfscommon.Options) {
	opt.UID, opt.GID = uint32(os.Getuid()), uint32(os.Getgid())
}

func show(view *vfs.VFS, _ Disk, place string) (string, func() error, error) {
	// A disk left over from a crash would block its own folder.
	_ = exec.Command("/sbin/umount", "-f", place).Run()
	if err := emptyPlace(place); err != nil {
		return "", nil, err
	}
	port, lock, stop, err := serveNFS(view)
	if err != nil {
		return "", nil, err
	}
	// soft and deadtimeout: Finder must not hang when this program is gone.
	// nonegnamecache: a name that was missing a moment ago may exist on the other computer by now.
	options := fmt.Sprintf("port=%d,mountport=%d,tcp,vers=3,soft,intr,locallocks,nonegnamecache,deadtimeout=45,nosuid,nodev", port, port)
	if out, err := exec.Command("/sbin/mount_nfs", "-o", options, "127.0.0.1:/", place).CombinedOutput(); err != nil {
		_ = stop()
		return "", nil, fmt.Errorf("%s (%w)", strings.TrimSpace(string(out)), err)
	}
	lock()
	return place, func() error {
		if out, err := exec.Command("/sbin/umount", place).CombinedOutput(); err != nil {
			// Finder keeps folders open that nobody works in, diskutil asks it to let go.
			if _, err := exec.Command("/usr/sbin/diskutil", "unmount", place).CombinedOutput(); err != nil {
				return fmt.Errorf("%s (%w)", strings.TrimSpace(string(out)), err)
			}
		}
		return stop()
	}, nil
}

func reveal(place string) error { return exec.Command("/usr/bin/open", place).Run() }
