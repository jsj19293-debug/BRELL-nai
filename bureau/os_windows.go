//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

func hide(c *exec.Cmd) {
	c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
}

func shellCommand(name string, args []string) *exec.Cmd {
	// claude가 .cmd(npm)이어도 돌도록 cmd /c 로 실행
	return exec.Command("cmd", append([]string{"/c", name}, args...)...)
}

func killTree(c *exec.Cmd) {
	if c.Process == nil {
		return
	}
	k := exec.Command("taskkill", "/T", "/F", "/PID", strconv.Itoa(c.Process.Pid))
	hide(k)
	k.Run()
}

func openURL(u string) {
	c := exec.Command("rundll32", "url.dll,FileProtocolHandler", u)
	hide(c)
	c.Start()
}

func openApp(u string) {
	prof := filepath.Join(dataDir(), "window")
	cands := []string{}
	for _, env := range []string{"ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"} {
		if b := os.Getenv(env); b != "" {
			cands = append(cands, filepath.Join(b, "Google", "Chrome", "Application", "chrome.exe"))
		}
	}
	for _, env := range []string{"ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"} {
		if b := os.Getenv(env); b != "" {
			cands = append(cands, filepath.Join(b, "Microsoft", "Edge", "Application", "msedge.exe"))
		}
	}
	for _, p := range cands {
		if _, err := os.Stat(p); err == nil {
			pf := prof
			if strings.Contains(strings.ToLower(p), "chrome.exe") {
				pf = prof + "-chrome"
			}
			c := exec.Command(p, "--app="+u, "--user-data-dir="+pf, "--window-size=1200,820", "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=9223", "--remote-allow-origins=*")
			if c.Start() == nil {
				return
			}
		}
	}
	openURL(u)
}

func openFolder(p string) { exec.Command("explorer.exe", p).Start() }

func openChromeExt() {
	for _, env := range []string{"ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"} {
		if b := os.Getenv(env); b != "" {
			p := filepath.Join(b, "Google", "Chrome", "Application", "chrome.exe")
			if _, err := os.Stat(p); err == nil {
				exec.Command(p, "chrome://extensions/").Start()
				return
			}
		}
	}
}

// 🔔·Claude 맞추기용 메신저 전용 Chrome (메신저 창과 같은 프로필, 포트 9223).
// 나이트메어 안(--embedded)에서는 메신저 창이 없으니, 읽을 때는 보이지 않게(headless) 띄우고
// 로그인할 때는 보이는 창으로 띄운다.
func launchMonChrome(visible bool, u string) error {
	prof := monProfile()
	for _, env := range []string{"ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"} {
		if b := os.Getenv(env); b != "" {
			p := filepath.Join(b, "Google", "Chrome", "Application", "chrome.exe")
			if _, err := os.Stat(p); err != nil {
				continue
			}
			args := []string{"--user-data-dir=" + prof, "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=9223", "--remote-allow-origins=*"}
			if !visible {
				args = append(args, "--headless=new")
			}
			args = append(args, u)
			return exec.Command(p, args...).Start()
		}
	}
	return os.ErrNotExist
}

// 나이트메어 안이면 「플랫폼 연결」과 같은 로그인 프로필을 쓴다
func monProfile() string {
	if p := os.Getenv("BUREAU_CHROME_PROFILE"); p != "" {
		os.MkdirAll(p, 0o755)
		return p
	}
	return filepath.Join(dataDir(), "window") + "-chrome"
}

// 다른 브라우저(로그인 창)가 그 프로필을 쓰고 있는가
func monProfileBusy() bool {
	f, err := os.OpenFile(filepath.Join(monProfile(), "lockfile"), os.O_RDWR, 0)
	if err == nil {
		f.Close()
		return false
	}
	return !os.IsNotExist(err)
}
