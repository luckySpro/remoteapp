package main

import (
	"os"
	"os/exec"

	_ "github.com/rclone/rclone/cmd/mount"
	"github.com/rclone/rclone/cmd/mountlib"
	"github.com/rclone/rclone/vfs"
	"github.com/rclone/rclone/vfs/vfscommon"
)

func ready() error {
	for _, name := range []string{"fusermount3", "fusermount"} {
		if _, err := exec.LookPath(name); err == nil {
			return nil
		}
	}
	return problem("需要先安装 FUSE：sudo apt install fuse3")
}

func own(opt *vfscommon.Options) {
	opt.UID, opt.GID = uint32(os.Getuid()), uint32(os.Getgid())
}

func show(view *vfs.VFS, disk Disk, place string) (string, func() error, error) {
	_ = exec.Command("fusermount3", "-uz", place).Run()
	if err := emptyPlace(place); err != nil {
		return "", nil, err
	}
	opt := mountlib.Opt
	opt.DeviceName = "RemoteApp:" + disk.Host
	_, mount := mountlib.ResolveMountMethod("mount")
	_, unmount, real, err := mount(view, place, &opt)
	return real, unmount, err
}

func reveal(place string) error { return exec.Command("xdg-open", place).Start() }
