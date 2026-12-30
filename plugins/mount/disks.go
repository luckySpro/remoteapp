package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	_ "github.com/rclone/rclone/backend/local" // the file cache
	"github.com/rclone/rclone/backend/sftp"
	"github.com/rclone/rclone/fs"
	"github.com/rclone/rclone/fs/config"
	"github.com/rclone/rclone/fs/config/configmap"
	"github.com/rclone/rclone/fs/rc"
	"github.com/rclone/rclone/vfs"
	"github.com/rclone/rclone/vfs/vfscommon"
)

// Disk is one remembered folder. Wanted disks come back when the program starts again.
type Disk struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	User     string `json:"user"`
	Host     string `json:"host"`
	Port     int    `json:"port"`
	Folder   string `json:"folder"`
	ReadOnly bool   `json:"readOnly"`
	Wanted   bool   `json:"wanted"`
}

type mounted struct {
	vfs     *vfs.VFS
	place   string
	unmount func() error
}

type entry struct {
	Disk
	work  sync.Mutex // one mount or unmount at a time
	state string     // off, busy, on or error
	err   string
	live  *mounted
}

// Status is what the page shows.
type Status struct {
	Disk
	State   string `json:"state"`
	Error   string `json:"error,omitempty"`
	Place   string `json:"place,omitempty"`
	Pending int    `json:"pending"`
}

type Disks struct {
	mu      sync.Mutex
	file    string
	places  string
	entries []*entry
	closing bool
}

func openDisks(dir, places string) (*Disks, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	d := &Disks{file: filepath.Join(dir, "disks.json"), places: places}
	data, err := os.ReadFile(d.file)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	var saved []Disk
	if err == nil {
		if err := json.Unmarshal(data, &saved); err != nil {
			return nil, err
		}
	}
	for _, disk := range saved {
		d.entries = append(d.entries, &entry{Disk: disk, state: "off"})
	}
	// Nothing of the person's own rclone settings is read or changed.
	_ = config.SetConfigPath("")
	cache, err := os.UserCacheDir()
	if err != nil {
		return nil, err
	}
	return d, config.SetCacheDir(filepath.Join(cache, "RemoteApp Mount"))
}

// save is called with the lock held.
func (d *Disks) save() error {
	disks := make([]Disk, 0, len(d.entries))
	for _, e := range d.entries {
		disks = append(disks, e.Disk)
	}
	data, err := json.MarshalIndent(disks, "", "  ")
	if err != nil {
		return err
	}
	if err := os.WriteFile(d.file+".new", data, 0o600); err != nil {
		return err
	}
	return os.Rename(d.file+".new", d.file)
}

func (d *Disks) list() []Status {
	d.mu.Lock()
	defer d.mu.Unlock()
	out := make([]Status, 0, len(d.entries))
	for _, e := range d.entries {
		s := Status{Disk: e.Disk, State: e.state, Error: e.err}
		if e.live != nil {
			s.Place, s.Pending = e.live.place, e.live.pending()
		}
		out = append(out, s)
	}
	return out
}

func (d *Disks) find(id string) (*entry, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, e := range d.entries {
		if e.ID == id {
			return e, nil
		}
	}
	return nil, problem("这个文件夹已经移除，请刷新页面。")
}

func (d *Disks) put(disk Disk) (string, error) {
	disk.Name, disk.User, disk.Host, disk.Folder = strings.TrimSpace(disk.Name), strings.TrimSpace(disk.User), strings.TrimSpace(disk.Host), strings.TrimSpace(disk.Folder)
	if err := disk.check(); err != nil {
		return "", err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	var old *entry
	for _, e := range d.entries {
		if e.ID == disk.ID {
			old = e
		} else if strings.EqualFold(e.Name, disk.Name) {
			return "", problem("已经有同名的文件夹，请换一个名称。")
		}
	}
	if disk.ID != "" && old == nil {
		return "", problem("这个文件夹已经移除，请刷新页面。")
	}
	if old != nil {
		if old.state == "busy" || old.live != nil {
			return "", problem("请先断开，再修改。")
		}
		disk.Wanted = old.Wanted
		old.Disk, old.state, old.err = disk, "off", ""
		return disk.ID, d.save()
	}
	id := make([]byte, 8)
	_, _ = rand.Read(id)
	disk.ID, disk.Wanted = hex.EncodeToString(id), false
	d.entries = append(d.entries, &entry{Disk: disk, state: "off"})
	return disk.ID, d.save()
}

func (d *Disks) remove(id string) error {
	e, err := d.find(id)
	if err != nil {
		return err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if e.state == "busy" || e.live != nil {
		return problem("请先断开，再移除。")
	}
	d.entries = slices.DeleteFunc(d.entries, func(other *entry) bool { return other == e })
	return d.save()
}

func (d *Disks) set(e *entry, state string, err error, live *mounted) {
	d.mu.Lock()
	defer d.mu.Unlock()
	e.state, e.live, e.err = state, live, ""
	if err != nil {
		var known problem
		if errors.As(err, &known) {
			e.err = string(known)
		} else {
			log.Print(err)
			e.err = "系统没有完成挂载：" + firstLine(err.Error())
		}
	}
}

func (d *Disks) want(e *entry, wanted bool) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	e.Wanted = wanted
	return d.save()
}

func (d *Disks) mount(id string) error {
	e, err := d.find(id)
	if err != nil {
		return err
	}
	e.work.Lock()
	defer e.work.Unlock()
	d.mu.Lock()
	if e.live != nil || d.closing {
		d.mu.Unlock()
		return nil
	}
	disk := e.Disk
	e.state, e.err = "busy", ""
	d.mu.Unlock()
	live, err := attach(disk, filepath.Join(d.places, disk.Name))
	if err != nil {
		d.set(e, "error", err, nil)
		return err
	}
	d.set(e, "on", nil, live)
	return d.want(e, true)
}

func (d *Disks) unmount(id string, force bool) error {
	e, err := d.find(id)
	if err != nil {
		return err
	}
	e.work.Lock()
	defer e.work.Unlock()
	if err := d.detach(e, force); err != nil {
		return err
	}
	return d.want(e, false)
}

var errPending = problem("还有文件没有传完。")

func (d *Disks) detach(e *entry, force bool) error {
	d.mu.Lock()
	live := e.live
	d.mu.Unlock()
	if live == nil {
		return nil
	}
	if !force && !live.settle(20*time.Second) {
		return errPending
	}
	if err := live.unmount(); err != nil {
		log.Print(err)
		return problem("有程序正在使用这个文件夹。请关闭里面打开的文件和窗口，再断开。")
	}
	// Files still waiting stay in the local cache and are sent after the next mount.
	live.vfs.Shutdown()
	removePlace(live.place)
	d.set(e, "off", nil, nil)
	return nil
}

// restore brings back what was mounted last time. A computer that is still off gets a few more tries.
func (d *Disks) restore() {
	for _, wait := range []time.Duration{0, 20 * time.Second, time.Minute, 5 * time.Minute} {
		time.Sleep(wait)
		var jobs sync.WaitGroup
		for _, s := range d.list() {
			if s.Wanted && (s.State == "off" || s.State == "error") {
				jobs.Go(func() { _ = d.mount(s.ID) })
			}
		}
		jobs.Wait()
	}
}

func (d *Disks) pending() (count int) {
	for _, s := range d.list() {
		count += s.Pending
	}
	return count
}

func (d *Disks) close() {
	d.mu.Lock()
	d.closing = true
	entries := slices.Clone(d.entries)
	d.mu.Unlock()
	var jobs sync.WaitGroup
	for _, e := range entries {
		jobs.Go(func() {
			e.work.Lock()
			defer e.work.Unlock()
			_ = d.detach(e, true)
		})
	}
	jobs.Wait()
}

// pending counts files changed here that the other computer does not have yet.
func (m *mounted) pending() int {
	cache, _ := m.vfs.Stats()["diskCache"].(rc.Params)
	running, _ := cache["uploadsInProgress"].(int)
	queued, _ := cache["uploadsQueued"].(int)
	return running + queued
}

// settle waits until closed files have reached the other computer.
func (m *mounted) settle(limit time.Duration) bool {
	for end := time.Now().Add(limit); m.pending() > 0; time.Sleep(200 * time.Millisecond) {
		if time.Now().After(end) {
			return false
		}
	}
	return true
}

func attach(disk Disk, place string) (*mounted, error) {
	ctx := context.Background()
	if err := ready(); err != nil {
		return nil, err
	}
	if err := disk.tryLogin(ctx); err != nil {
		return nil, err
	}
	remote, err := disk.open(ctx)
	if err != nil {
		return nil, err
	}
	opt := vfscommon.Opt
	opt.CacheMode = vfscommon.CacheModeFull
	opt.CacheMaxSize = 5 * fs.Gibi
	opt.CacheMaxAge = fs.Duration(7 * 24 * time.Hour)
	opt.WriteBack = fs.Duration(time.Second)
	opt.DirCacheTime = fs.Duration(10 * time.Second) // SFTP does not announce changes made on the other computer.
	opt.PollInterval = 0
	opt.ReadOnly = disk.ReadOnly
	opt.DirPerms, opt.FilePerms = 0o700|vfscommon.FileMode(os.ModeDir), 0o600
	own(&opt)
	view := vfs.New(ctx, remote, &opt)
	real, unmount, err := show(view, disk, place)
	if err != nil {
		view.Shutdown()
		removePlace(place)
		return nil, err
	}
	return &mounted{vfs: view, place: real, unmount: unmount}, nil
}

func (d Disk) open(ctx context.Context) (fs.Fs, error) {
	quoted := fs.SpaceSepList(d.sshArgs())
	// The name keeps the caches of two computers with the same folder apart.
	name := "disk-" + d.ID
	backend, err := fs.Find("sftp")
	if err != nil {
		return nil, err
	}
	remote, err := sftp.NewFs(ctx, name, d.remotePath(), fs.ConfigMap(backend.Prefix, backend.Options, name, configmap.Simple{
		"ssh": quoted.String(), "shell_type": "none", "disable_hashcheck": "true", "connections": "4", "idle_timeout": "0",
		"known_hosts_file": "none", // ssh itself checks the host key.
	}))
	if err != nil {
		if errors.Is(err, fs.ErrorIsFile) {
			return nil, problem("填写的是一个文件，请填写文件夹。")
		}
		return nil, err
	}
	if _, err := remote.List(ctx, ""); err != nil {
		switch {
		case errors.Is(err, fs.ErrorDirNotFound):
			return nil, problem("那台电脑上没有这个文件夹：" + d.Folder)
		case strings.Contains(strings.ToLower(err.Error()), "permission denied"):
			return nil, problem("登录的用户不能读取这个文件夹。Mac 需要在“远程登录”的选项里允许远程用户完全访问磁盘。")
		}
		return nil, err
	}
	return remote, nil
}

func firstLine(s string) string {
	s, _, _ = strings.Cut(strings.TrimSpace(s), "\n")
	if len(s) > 300 {
		s = strings.ToValidUTF8(s[:300], "")
	}
	return s
}
