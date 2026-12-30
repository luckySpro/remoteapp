package main

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

var (
	userPattern  = regexp.MustCompile(`^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$`)
	hostPattern  = regexp.MustCompile(`^[a-zA-Z0-9]([a-zA-Z0-9.-]{0,251}[a-zA-Z0-9])?$`)
	drivePattern = regexp.MustCompile(`^[a-zA-Z]:([\\/]|$)`)
)

// Every value becomes one argument of ssh, so none may look like an option or carry a user name.
func (d Disk) check() error {
	switch {
	case strings.TrimSpace(d.Name) == "" || len(d.Name) > 64 || strings.ContainsAny(d.Name, "/\\:*?\"<>|\x00\r\n") || strings.HasPrefix(d.Name, "."):
		return problem("请填写名称，不要用 / \\ : * ? \" < > | 这些符号，也不要以点开头。")
	case !userPattern.MatchString(d.User):
		return problem("请填写那台电脑的登录用户名。")
	case !hostPattern.MatchString(d.Host):
		return problem("请填写那台电脑的地址，例如 10.144.144.2 或 mini.example.ts.net。")
	case d.Port < 1 || d.Port > 65535:
		return problem("端口应在 1 到 65535 之间。")
	case len(d.Folder) > 1024 || strings.ContainsAny(d.Folder, "\x00\r\n"):
		return problem("文件夹路径不正确。")
	case d.Folder != "" && !strings.HasPrefix(d.Folder, "/") && !drivePattern.MatchString(d.Folder):
		return problem("文件夹要写完整路径，例如 /Users/me/Documents 或 C:\\Users\\me。留空表示用户主目录。")
	}
	return nil
}

func sshProgram() string {
	if runtime.GOOS == "windows" {
		return filepath.Join(os.Getenv("SystemRoot"), "System32", "OpenSSH", "ssh.exe")
	}
	return "/usr/bin/ssh"
}

// The same rules as the Develop plugin: the person's own keys, a known host key, and no questions.
func (d Disk) sshArgs() []string {
	return []string{
		sshProgram(), "-F", "none", "-T", "-a", "-x",
		"-oBatchMode=yes", "-oStrictHostKeyChecking=yes", "-oUpdateHostKeys=no", "-oClearAllForwardings=yes",
		"-oConnectTimeout=10", "-oServerAliveInterval=10", "-oServerAliveCountMax=3",
		"-p", strconv.Itoa(d.Port), d.User + "@" + d.Host,
	}
}

// remotePath is the folder as SFTP names it. Windows drives are /C:/… there.
func (d Disk) remotePath() string {
	if drivePattern.MatchString(d.Folder) {
		return "/" + strings.TrimRight(strings.ReplaceAll(d.Folder, `\`, "/"), "/") + "/"
	}
	return d.Folder
}

type problem string

func (p problem) Error() string { return string(p) }

// tryLogin says why a connection fails. rclone would only report that ssh ended.
func (d Disk) tryLogin(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	args := append(d.sshArgs(), "-s", "sftp")
	cmd := exec.CommandContext(ctx, args[0], args[1:]...)
	quiet(cmd)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	// Ask the file service for its version. Waiting for it to end without input takes forever on Windows.
	// The input stays open until the answer is in, or the service ends before it answers.
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err = cmd.Start(); err == nil {
		_, _ = stdin.Write([]byte{0, 0, 0, 5, 1, 0, 0, 0, 3})
		reply := make([]byte, 5)
		_, readErr := io.ReadFull(stdout, reply)
		if readErr == nil {
			cancel()
			_ = cmd.Wait()
			if reply[0] == 0 && reply[4] == 2 {
				return nil
			}
			return problem("那台电脑登录时输出了多余的文字，文件传输无法开始。请检查它的登录脚本，例如 .bashrc 或 .zshrc。")
		}
		if err = cmd.Wait(); err == nil {
			err = readErr
		}
	}
	if errors.Is(err, exec.ErrNotFound) || errors.Is(err, os.ErrNotExist) {
		return problem("这台电脑上没有系统自带的 ssh 程序。")
	}
	said := strings.ToLower(stderr.String())
	has := func(words ...string) bool {
		for _, word := range words {
			if strings.Contains(said, word) {
				return true
			}
		}
		return false
	}
	command := "ssh " + d.User + "@" + d.Host
	if d.Port != 22 {
		command = "ssh -p " + strconv.Itoa(d.Port) + " " + d.User + "@" + d.Host
	}
	switch {
	case has("identification has changed"):
		return problem("那台电脑的 SSH 指纹变了，已停止连接。如果你重装过它的系统，请先删除旧指纹：ssh-keygen -R " + knownHost(d))
	case has("host key verification failed", "no matching host key"):
		return problem("还没有确认过那台电脑的指纹。请在终端运行一次 " + command + "，核对后输入 yes。")
	case has("permission denied", "too many authentication"):
		return problem("那台电脑没有接受登录。请检查用户名，并按“使用说明”配置免密登录。")
	case has("could not resolve"):
		return problem("找不到这个地址，请检查地址，或确认 Tailscale、EasyTier 已连接。")
	case has("connection refused"):
		return problem("那台电脑没有打开 SSH。Mac 在“系统设置 → 通用 → 共享”里打开“远程登录”。")
	case has("subsystem request failed"):
		return problem("那台电脑的 SSH 没有开启文件传输（SFTP）。")
	case ctx.Err() != nil || has("timed out", "no route", "unreachable"):
		return problem("连不上那台电脑，请确认它开着并且网络相通。")
	}
	return problem("SSH 连接失败。请在终端运行 " + command + " 查看原因。")
}

func knownHost(d Disk) string {
	if d.Port == 22 {
		return d.Host
	}
	return `"[` + d.Host + "]:" + strconv.Itoa(d.Port) + `"`
}
