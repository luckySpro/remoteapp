package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"syscall"

	_ "github.com/rclone/rclone/cmd/cmount"
	"github.com/rclone/rclone/cmd/mountlib"
	"github.com/rclone/rclone/vfs"
	"github.com/rclone/rclone/vfs/vfscommon"
	"golang.org/x/sys/windows/registry"
)

func ready() error {
	key, err := registry.OpenKey(registry.LOCAL_MACHINE, `SOFTWARE\WOW6432Node\WinFsp`, registry.QUERY_VALUE)
	if err != nil {
		return problem("Windows 需要先安装 WinFsp。在终端运行：winget install WinFsp.WinFsp，装完再点“挂载”。")
	}
	return key.Close()
}

func own(*vfscommon.Options) {}

// Windows shows the folder as a network drive with the next free letter.
func show(view *vfs.VFS, disk Disk, _ string) (string, func() error, error) {
	opt := mountlib.Opt
	opt.NetworkMode = true
	opt.VolumeName = `\\RemoteApp\` + disk.Name
	_, mount := mountlib.ResolveMountMethod("cmount")
	_, unmount, real, err := mount(view, "*", &opt)
	return real, unmount, err
}

func reveal(place string) error {
	return exec.Command(filepath.Join(os.Getenv("SystemRoot"), "explorer.exe"), place+`\`).Start()
}

func emptyPlace(string) error { return nil }
func removePlace(string)      {}

func quiet(cmd *exec.Cmd) { cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true} }
