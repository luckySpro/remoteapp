package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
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
	data, err := os.ReadFile(filepath.Join(place, "hello.txt"))
	if err != nil || string(data) != "remote" {
		t.Fatal(string(data), err)
	}
	big := bytes.Repeat([]byte("0123456789abcdef"), 300000)
	must(os.Mkdir(filepath.Join(place, "文件夹"), 0o755))
	must(os.WriteFile(filepath.Join(place, "文件夹", "a.tmp"), big, 0o644))
	must(os.Rename(filepath.Join(place, "文件夹", "a.tmp"), filepath.Join(place, "文件夹", "a.bin")))
	must(os.WriteFile(filepath.Join(place, "hello.txt"), []byte("changed here"), 0o644))
	must(os.WriteFile(filepath.Join(place, "gone.txt"), []byte("x"), 0o644))
	must(os.Remove(filepath.Join(place, "gone.txt")))
	f, err := os.OpenFile(filepath.Join(place, "hello.txt"), os.O_APPEND|os.O_WRONLY, 0)
	must(err)
	_, err = io.WriteString(f, "!")
	must(err)
	must(f.Close())
	must(os.WriteFile(filepath.Join(remote, "later.txt"), []byte("later"), 0o600))
	for end := time.Now().Add(40 * time.Second); ; time.Sleep(time.Second) {
		if _, err := os.Stat(filepath.Join(place, "later.txt")); err == nil {
			break
		} else if time.Now().After(end) {
			t.Fatal("a file made on the other computer does not show up: ", err)
		}
	}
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
