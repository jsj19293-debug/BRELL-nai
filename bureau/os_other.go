//go:build !windows

package main

import (
	"path/filepath"
	"os"
	"os/exec"
)

func hide(c *exec.Cmd)                                  {}
func shellCommand(name string, args []string) *exec.Cmd { return exec.Command(name, args...) }
func killTree(c *exec.Cmd) {
	if c.Process != nil {
		c.Process.Kill()
	}
}
func openURL(u string) { exec.Command("xdg-open", u).Start() }
func openApp(u string) { openURL(u) }
func openChatWin(u string) { openURL(u) }

func openFolder(p string) { exec.Command("xdg-open", p).Start() }
func revealFile(p string) { openFolder(filepath.Dir(p)) }
func openChromeExt()      {}

func launchMonChrome(visible bool, u string) error { return os.ErrNotExist }
func killStray(tunnel, reader bool)                {}
func monProfileBusy() bool                         { return false }
func jobStart(c *exec.Cmd) error { return c.Start() }
