package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestDiskIsCheckedBeforeItReachesSSH(t *testing.T) {
	good := Disk{Name: "Mac mini 文档", User: "me", Host: "10.144.144.2", Port: 22, Folder: "/Users/me/文档 a"}
	if err := good.check(); err != nil {
		t.Fatal(err)
	}
	for _, change := range []func(*Disk){
		func(d *Disk) { d.Name = "a/b" }, func(d *Disk) { d.Name = ".." }, func(d *Disk) { d.Name = " " },
		func(d *Disk) { d.User = "-oProxyCommand=x" }, func(d *Disk) { d.User = "a b" },
		func(d *Disk) { d.Host = "-oProxyCommand=x" }, func(d *Disk) { d.Host = "a@b" }, func(d *Disk) { d.Host = "" },
		func(d *Disk) { d.Port = 0 }, func(d *Disk) { d.Folder = "Documents" }, func(d *Disk) { d.Folder = "/a\nb" },
	} {
		d := good
		change(&d)
		if d.check() == nil {
			t.Errorf("accepted %+v", d)
		}
	}
	for folder, want := range map[string]string{`C:\Users\me\`: "/C:/Users/me/", "D:/a b": "/D:/a b/", "/srv": "/srv", "": ""} {
		d := good
		d.Folder = folder
		if err := d.check(); err != nil || d.remotePath() != want {
			t.Errorf("%q → %q, %v", folder, d.remotePath(), err)
		}
	}
}

func start(t *testing.T) (*Disks, func(method, path, origin string, body any) (int, map[string]any), chan struct{}) {
	disks, err := openDisks(t.TempDir(), filepath.Join(t.TempDir(), "RemoteApp"))
	if err != nil {
		t.Fatal(err)
	}
	stop := make(chan struct{}, 1)
	handler := routes(disks, 4178, stop)
	return disks, func(method, path, origin string, body any) (int, map[string]any) {
		data, _ := json.Marshal(body)
		r := httptest.NewRequest(method, "http://127.0.0.1:4178"+path, bytes.NewReader(data))
		if origin != "" {
			r.Header.Set("Origin", origin)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		var out map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}, stop
}

const (
	page = "http://127.0.0.1:4178"
	app  = "http://127.0.0.1:17591"
)

func TestOnlyItsOwnPageControlsDisks(t *testing.T) {
	_, call, stop := start(t)
	disk := Disk{Name: "a", User: "me", Host: "10.0.0.2", Port: 22}
	for _, origin := range []string{"", app, "https://example.com", "null"} {
		if code, _ := call("POST", "/api/disks", origin, disk); code != http.StatusForbidden {
			t.Errorf("%q could add a disk: %d", origin, code)
		}
	}
	if code, _ := call("GET", "/api/disks", app, nil); code != http.StatusForbidden {
		t.Error("another page can read the list")
	}
	if code, out := call("GET", "/remoteapp-plugin.json", app, nil); code != 200 || out["id"] != "mount" {
		t.Error("RemoteApp cannot read the card")
	}
	if code, _ := call("POST", "/remoteapp-plugin/stop", "https://example.com", nil); code != http.StatusForbidden || len(stop) != 0 {
		t.Error("a web site can stop the program")
	}
	code, out := call("POST", "/api/disks", page, disk)
	if code != 200 || out["id"] == "" {
		t.Fatal(code, out)
	}
	if code, _ := call("POST", "/api/disks", page, disk); code != http.StatusConflict {
		t.Error("two disks can share a name")
	}
	if code, out := call("POST", "/remoteapp-plugin/stop", app, nil); code != 200 || out["stopping"] != true || len(stop) != 1 {
		t.Error("RemoteApp cannot stop the program")
	}
}

// The folder is used from a second process, as in real life. A Go program that reads a mount which it serves
// itself can block: its garbage collector waits for the read, and the read waits for the program.
func TestMain(m *testing.M) {
	step, place := os.Getenv("MOUNT_TEST_STEP"), os.Getenv("MOUNT_TEST_PLACE")
	var err error
	switch step {
	case "":
		os.Exit(m.Run())
	case "work":
		err = work(place)
	case "later":
		for end := time.Now().Add(40 * time.Second); ; time.Sleep(time.Second) {
			if _, err = os.Stat(filepath.Join(place, "later.txt")); err == nil || time.Now().After(end) {
				break
			}
		}
	}
	if err != nil {
		fmt.Println(err)
		os.Exit(1)
	}
}

var big = bytes.Repeat([]byte("0123456789abcdef"), 300000)

func work(place string) error {
	in := func(name ...string) string { return filepath.Join(append([]string{place}, name...)...) }
	if data, err := os.ReadFile(in("hello.txt")); err != nil || string(data) != "remote" {
		return fmt.Errorf("read %q: %v", data, err)
	}
	for _, do := range []func() error{
		func() error { return os.Mkdir(in("文件夹"), 0o755) },
		func() error { return os.WriteFile(in("文件夹", "a.tmp"), big, 0o644) },
		func() error { return os.Rename(in("文件夹", "a.tmp"), in("文件夹", "a.bin")) },
		func() error { return os.WriteFile(in("hello.txt"), []byte("changed here"), 0o644) },
		func() error { return os.WriteFile(in("gone.txt"), []byte("x"), 0o644) },
		func() error { return os.Remove(in("gone.txt")) },
	} {
		if err := do(); err != nil {
			return err
		}
	}
	f, err := os.OpenFile(in("hello.txt"), os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		return err
	}
	if _, err := io.WriteString(f, "!"); err != nil {
		return err
	}
	return f.Close()
}

// Needs an SSH server that lets the current user in without questions: MOUNT_TEST_SSH=user@host:port.
// It uses the real ssh client and the real mount of this system.
func TestRealMount(t *testing.T) {
	target := os.Getenv("MOUNT_TEST_SSH")
	if target == "" {
		t.Skip("MOUNT_TEST_SSH is not set")
	}
	name, address, _ := strings.Cut(target, "@")
	host, number, _ := strings.Cut(address, ":")
	port, _ := strconv.Atoi(number)
	me, err := user.Current()
	if err != nil {
		t.Fatal(err)
	}
	remote, err := os.MkdirTemp(me.HomeDir, "mount-test 中文 ")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(remote)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.WriteFile(filepath.Join(remote, "hello.txt"), []byte("remote"), 0o600))
	disks, call, _ := start(t)
	defer disks.close()
	disk := Disk{Name: "测试 1", User: name, Host: host, Port: port, Folder: remote + "-missing"}
	_, out := call("POST", "/api/disks", page, disk)
	disk.ID, _ = out["id"].(string)
	if code, out := call("POST", "/api/disks/"+disk.ID+"/mount", page, nil); code != http.StatusConflict || !strings.Contains(out["error"].(string), "没有这个文件夹") {
		t.Fatal("a missing folder is not explained: ", out)
	}
	disk.Folder = remote
	if code, out := call("POST", "/api/disks", page, disk); code != 200 {
		t.Fatal(out)
	}
	if code, out := call("POST", "/api/disks/"+disk.ID+"/mount", page, nil); code != 200 {
		t.Fatal(out)
	}
	place := disks.list()[0].Place
	if runtime.GOOS == "windows" {
		place += `\`
	}
	t.Log("mounted at", place)
	use := func(step string) {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
		defer cancel()
		cmd := exec.CommandContext(ctx, os.Args[0])
		cmd.Env = append(os.Environ(), "MOUNT_TEST_STEP="+step, "MOUNT_TEST_PLACE="+place)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("%s: %v %s", step, err, out)
		}
	}
	use("work")
	must(os.WriteFile(filepath.Join(remote, "later.txt"), []byte("later"), 0o600))
	use("later")
	if code, out := call("POST", "/api/disks/"+disk.ID+"/unmount", page, nil); code != 200 {
		t.Fatal(out)
	}
	if data, err := os.ReadFile(filepath.Join(remote, "文件夹", "a.bin")); err != nil || !bytes.Equal(data, big) {
		t.Fatal("the big file is wrong: ", len(data), err)
	}
	if data, _ := os.ReadFile(filepath.Join(remote, "hello.txt")); string(data) != "changed here!" {
		t.Fatalf("changed file is %q", data)
	}
	if _, err := os.Stat(filepath.Join(remote, "gone.txt")); err == nil {
		t.Fatal("the deleted file is still there")
	}
	if runtime.GOOS != "windows" {
		if _, err := os.Stat(place); err == nil {
			t.Fatal("the empty folder is left behind")
		}
	}
	disk.Host = "127.0.0.254"
	if disk.tryLogin(context.Background()) == nil {
		t.Fatal("an unknown computer was accepted")
	}
}
