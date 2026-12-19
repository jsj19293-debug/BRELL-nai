//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"unsafe"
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

// 웹 채팅 캐릭터: 대표님이 평소 쓰는 Chrome(없으면 Edge)의 기본 프로필로, 주소줄 없는 따로 된 창에 그 채팅을 띄운다.
// 평소 로그인 그대로 열리고, 메신저는 그 창에 글을 넣지도 읽지도 않는다(디버깅 포트를 열지 않는다).
func openChatWin(u string) {
	cands := []string{}
	for _, app := range [][]string{{"Google", "Chrome", "Application", "chrome.exe"}, {"Microsoft", "Edge", "Application", "msedge.exe"}} {
		for _, env := range []string{"ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"} {
			if b := os.Getenv(env); b != "" {
				cands = append(cands, filepath.Join(append([]string{b}, app...)...))
			}
		}
	}
	for _, p := range cands {
		if _, err := os.Stat(p); err == nil {
			if exec.Command(p, "--app="+u, "--window-size=620,900").Start() == nil {
				return
			}
		}
	}
	openURL(u)
}

func openFolder(p string) { exec.Command("explorer.exe", p).Start() }

// 탐색기에서 그 파일을 골라 놓은 채로 폴더를 연다
func revealFile(p string) {
	c := exec.Command("explorer.exe")
	c.SysProcAttr = &syscall.SysProcAttr{CmdLine: `explorer.exe /select,"` + p + `"`}
	c.Start()
}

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
				// 보이지 않게 읽을 때는 그림·그래픽을 꺼서 메모리와 CPU를 적게 쓴다
				args = append(args, "--headless=new", "--disable-gpu", "--mute-audio", "--disable-extensions", "--disable-background-networking", "--blink-settings=imagesEnabled=false", "--window-size=1280,900")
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

// 예전 실행이 남긴 것들을 정리한다: 주인 없는 터널(cloudflared)과 보이지 않는 읽기용 Chrome.
// 대표님이 쓰는 Chrome이나 다른 cloudflared는 건드리지 않는다 (우리 폴더의 것만).
func killStray(tunnel, reader bool) {
	ps := ""
	if tunnel {
		ps += "Get-CimInstance Win32_Process -Filter \"Name='cloudflared.exe'\" | Where-Object { $_.ExecutablePath -eq '" + strings.ReplaceAll(cloudflaredPath(), "'", "''") + "' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue };"
	}
	if reader {
		ps += "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | Where-Object { $_.CommandLine -like '*--headless*' -and $_.CommandLine -like '*" + strings.ReplaceAll(monProfile(), "'", "''") + "*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue };"
	}
	if ps == "" {
		return
	}
	c := exec.Command("powershell", "-NoProfile", "-NonInteractive", "-Command", ps)
	hide(c)
	c.Run()
}

// 부서장 실행(Claude Code·Codex)을 메신저와 한 묶음(Job)으로 묶는다: 메신저가 꺼지면 같이 꺼진다.
// 메신저가 다시 켜질 때 예전 실행이 남아 같은 부서장이 두 번 돌거나(김나희 두 번), 같은 GPT 대화를 두 곳이 잡는 일(active writer)을 막는다.
var (
	k32          = syscall.NewLazyDLL("kernel32.dll")
	ntdll        = syscall.NewLazyDLL("ntdll.dll")
	pCreateJob   = k32.NewProc("CreateJobObjectW")
	pSetJobInfo  = k32.NewProc("SetInformationJobObject")
	pAssignJob   = k32.NewProc("AssignProcessToJobObject")
	pOpenProcess = k32.NewProc("OpenProcess")
	pResume      = ntdll.NewProc("NtResumeProcess")
	jobOnce      sync.Once
	jobH         uintptr
)

func workJob() uintptr {
	jobOnce.Do(func() {
		h, _, _ := pCreateJob.Call(0, 0)
		if h == 0 {
			return
		}
		// JOBOBJECT_EXTENDED_LIMIT_INFORMATION (64비트: 144바이트), LimitFlags는 16바이트 뒤
		var info [144]byte
		const killOnClose = 0x2000
		info[16] = byte(killOnClose & 0xff)
		info[17] = byte(killOnClose >> 8)
		if r, _, _ := pSetJobInfo.Call(h, 9, uintptr(unsafe.Pointer(&info[0])), uintptr(len(info))); r == 0 {
			return
		}
		jobH = h
	})
	return jobH
}

func jobStart(c *exec.Cmd) error {
	j := workJob()
	if j == 0 {
		return c.Start()
	}
	if c.SysProcAttr == nil {
		c.SysProcAttr = &syscall.SysProcAttr{}
	}
	c.SysProcAttr.CreationFlags |= 0x00000004 // CREATE_SUSPENDED: 묶기 전에 하위 실행이 먼저 뜨지 않게
	if err := c.Start(); err != nil {
		return err
	}
	h, _, _ := pOpenProcess.Call(0x0001|0x0100|0x0800, 0, uintptr(c.Process.Pid)) // TERMINATE|SET_QUOTA|SUSPEND_RESUME
	if h != 0 {
		pAssignJob.Call(j, h)
		pResume.Call(h)
		syscall.CloseHandle(syscall.Handle(h))
		return nil
	}
	c.Process.Kill() // 멈춘 채로 둘 수 없으니 끄고 알린다 (거의 없는 경우)
	return syscall.EINVAL
}
