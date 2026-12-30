//go:build !windows

package main

import (
	"os"
	"os/exec"
)

// emptyPlace never mounts over files that are already there.
func emptyPlace(place string) error {
	if err := os.MkdirAll(place, 0o700); err != nil {
		return err
	}
	files, err := os.ReadDir(place)
	if err != nil {
		return err
	}
	for _, file := range files {
		if file.Name() != ".DS_Store" {
			return problem("本机的 " + place + " 里已经有文件，请先移走，或换一个名称。")
		}
	}
	return nil
}

// removePlace deletes the folder only when it is empty.
func removePlace(place string) { _ = os.Remove(place) }

func quiet(*exec.Cmd) {}
