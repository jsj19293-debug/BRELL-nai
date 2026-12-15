package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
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
		tryUpdate(false)
		time.Sleep(20 * time.Minute)
	}
}

var updMu sync.Mutex // 20분 확인과 「지금 업데이트」가 겹쳐 두 번 받지 않게

// 「지금 업데이트」: 누르면 바로 최신판을 확인해 받는다. 일하는 부서장이 있으면 갈아 끼우지 않는다.
func handleUpdateNow(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if r.Method != "POST" {
		http.Error(w, "bad", 400)
		return
	}
	if runtime.GOOS != "windows" {
		json.NewEncoder(w).Encode(map[string]any{"ok": false, "msg": "윈도우 PC에서만 돼요"})
		return
	}
	mu.Lock()
	n := running
	mu.Unlock()
	if n > 0 {
		json.NewEncoder(w).Encode(map[string]any{"ok": false, "msg": fmt.Sprintf("일하는 부서장이 %d명 있어요. 끝난 뒤에 다시 눌러 주세요", n)})
		return
	}
	latest, err := latestVersion()
	if err != nil {
		json.NewEncoder(w).Encode(map[string]any{"ok": false, "msg": "GitHub에서 버전을 못 읽었어요: " + err.Error()})
		return
	}
	if !newer(latest, version) {
		json.NewEncoder(w).Encode(map[string]any{"ok": true, "msg": "이미 최신이에요 (" + version + ")", "cur": version, "latest": latest})
		return
	}
	json.NewEncoder(w).Encode(map[string]any{"ok": true, "updating": true, "msg": latest + " 받는 중… 다 받으면 메신저가 다시 켜지고 화면이 저절로 다시 붙어요", "cur": version, "latest": latest})
	go tryUpdate(true)
}

func latestVersion() (string, error) {
	cl := &http.Client{Timeout: 30 * time.Second}
	rs, err := cl.Get(relBase + "messenger-version.txt?t=" + strconv.FormatInt(time.Now().UnixNano(), 36))
	if err != nil {
		return "", err
	}
	b, _ := io.ReadAll(io.LimitReader(rs.Body, 200))
	rs.Body.Close()
	if rs.StatusCode != 200 {
		return "", fmt.Errorf("HTTP %d", rs.StatusCode)
	}
	return strings.TrimSpace(string(b)), nil
}

// now: 「지금 업데이트」로 불렀을 때 — 받은 뒤 일하는 부서장이 생겼으면 기다리지 않고 그만둔다(다음 20분 확인 때 다시)
func tryUpdate(now bool) {
	if !updMu.TryLock() {
		return
	}
	defer updMu.Unlock()
	latest, err := latestVersion()
	if err != nil || !newer(latest, version) {
		return
	}
	cl := &http.Client{}
	dir := filepath.Join(os.Getenv("APPDATA"), "BrellMessenger", "update")
	os.MkdirAll(dir, 0755)
	next := filepath.Join(dir, "BrellMessenger-next.exe")
	cl.Timeout = 10 * time.Minute
	rs, err := cl.Get(relBase + "BrellMessenger.exe?t=" + strconv.FormatInt(time.Now().UnixNano(), 36))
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
	wait := 6 * 60 * 6
	if now {
		wait = 1
	}
	for i := 0; i < wait; i++ {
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
