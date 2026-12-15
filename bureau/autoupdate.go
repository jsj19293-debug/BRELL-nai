package main

import (
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// 메신저 혼자 최신판으로 갈아 끼우기.
// 20분마다 GitHub 「messenger」 릴리스의 버전을 보고, 더 새것이 있으면
// 일하는 부서장이 하나도 없을 때 %APPDATA%\BrellMessenger\update 에 받아서 스스로 다시 켠다.
// 화면은 자동 재연결로 다시 붙는다. 나이트메어는 켤 때 이 update 판을 먼저 띄운다.
const relBase = "https://github.com/jsj19293-debug/BRELL-nai/releases/download/messenger/"

var updating bool

func verNums(s string) []int {
	f := strings.Fields(s)
	if len(f) == 0 {
		return nil
	}
	var out []int
	for _, p := range strings.Split(f[len(f)-1], ".") {
		n, err := strconv.Atoi(p)
		if err != nil {
			return nil
		}
		out = append(out, n)
	}
	return out
}

func newer(a, b string) bool { // a가 b보다 새것인가
	x, y := verNums(a), verNums(b)
	if x == nil || y == nil {
		return false
	}
	for i := 0; i < len(x) || i < len(y); i++ {
		var p, q int
		if i < len(x) {
			p = x[i]
		}
		if i < len(y) {
			q = y[i]
		}
		if p != q {
			return p > q
		}
	}
	return false
}

func autoUpdate() {
	if runtime.GOOS != "windows" || os.Getenv("BRELL_NO_AUTOUPDATE") != "" {
		return
	}
	time.Sleep(30 * time.Second)
	for {
		tryUpdate()
		time.Sleep(20 * time.Minute)
	}
}

func tryUpdate() {
	cl := &http.Client{Timeout: 30 * time.Second}
	rs, err := cl.Get(relBase + "messenger-version.txt?t=" + strconv.FormatInt(time.Now().UnixNano(), 36))
	if err != nil {
		return
	}
	b, _ := io.ReadAll(io.LimitReader(rs.Body, 200))
	rs.Body.Close()
	latest := strings.TrimSpace(string(b))
	if rs.StatusCode != 200 || !newer(latest, version) {
		return
	}
	dir := filepath.Join(os.Getenv("APPDATA"), "BrellMessenger", "update")
	os.MkdirAll(dir, 0755)
	next := filepath.Join(dir, "BrellMessenger-next.exe")
	cl.Timeout = 10 * time.Minute
	rs, err = cl.Get(relBase + "BrellMessenger.exe?t=" + strconv.FormatInt(time.Now().UnixNano(), 36))
	if err != nil {
		return
	}
	f, err := os.Create(next)
	if err != nil {
		rs.Body.Close()
		return
	}
	n, err := io.Copy(f, rs.Body)
	rs.Body.Close()
	f.Close()
	if err != nil || rs.StatusCode != 200 || n < 1<<20 {
		os.Remove(next)
		return
	}
	// 일하는 부서장이 다 끝날 때까지 기다린다 (최대 6시간, 그 사이 새 일이 시작되면 또 기다림)
	for i := 0; i < 6*60*6; i++ {
		mu.Lock()
		if running == 0 {
			updating = true
			mu.Unlock()
			break
		}
		mu.Unlock()
		time.Sleep(10 * time.Second)
	}
	mu.Lock()
	ok := updating
	mu.Unlock()
	if !ok {
		return
	}
	dst := filepath.Join(dir, "BrellMessenger.exe")
	args := ""
	if embedded {
		args = " -ArgumentList '--embedded'"
	}
	ps := fmt.Sprintf("Wait-Process -Id %d -Timeout 20 -EA SilentlyContinue; Start-Sleep -Milliseconds 500; Move-Item -Force '%s' '%s'; Start-Process '%s'%s -WindowStyle Hidden",
		os.Getpid(), next, dst, dst, args)
	c := exec.Command("powershell", "-NoProfile", "-WindowStyle", "Hidden", "-Command", ps)
	hide(c)
	if c.Start() != nil {
		mu.Lock()
		updating = false
		mu.Unlock()
		return
	}
	os.Exit(0)
}
