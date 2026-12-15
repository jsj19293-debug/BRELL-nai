package main

import (
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// 받아서 켠 메신저가 이미 떠 있는 옛 판보다 새것이면, 옛 판을 내리고 자리를 넘겨받는다.
// (예전에는 옛 판 창만 다시 열어서 "새로 받아도 구버전이 뜨는" 일이 생겼다)
// 옛 판에서 부서장이 일하는 중이면 끝날 때까지 기다린다.
func takeOver() net.Listener {
	if runtime.GOOS != "windows" {
		return nil
	}
	cl := &http.Client{Timeout: 5 * time.Second}
	rs, err := cl.Get("http://" + addr + "/")
	if err != nil {
		return nil
	}
	b, _ := io.ReadAll(io.LimitReader(rs.Body, 4<<20))
	rs.Body.Close()
	theirs := regexp.MustCompile(`브렐 메신저 [0-9.]+`).Find(b)
	if theirs == nil || !newer(version, string(theirs)) {
		return nil
	}
	me := os.Getpid()
	for i := 0; i < 6*60*6; i++ { // 최대 6시간
		ps := `$m=@(Get-CimInstance Win32_Process -Filter "Name='BrellMessenger.exe'"|?{$_.ProcessId -ne ` + strconv.Itoa(me) + `});$ids=@($m|%{$_.ProcessId});$h=@(Get-CimInstance Win32_Process|?{$ids -contains $_.ParentProcessId -and $_.Name -match 'claude|node'});if($h.Count){'BUSY'}else{$ids|%{Stop-Process -Id $_ -Force -EA SilentlyContinue};'DONE'}`
		c := exec.Command("powershell", "-NoProfile", "-Command", ps)
		hide(c)
		out, _ := c.Output()
		if strings.Contains(string(out), "DONE") {
			for j := 0; j < 20; j++ {
				time.Sleep(500 * time.Millisecond)
				if ln, err := net.Listen("tcp", addr); err == nil {
					return ln
				}
			}
			return nil
		}
		time.Sleep(10 * time.Second)
	}
	return nil
}

// 지금 켜진 이 파일을 update 폴더에도 둔다 → 새 나이트메어는 다음에 켤 때도 이 판을 띄운다
func keepCopy() {
	if runtime.GOOS != "windows" {
		return
	}
	self, err := os.Executable()
	if err != nil {
		return
	}
	dir := filepath.Join(os.Getenv("APPDATA"), "BrellMessenger", "update")
	dst := filepath.Join(dir, "BrellMessenger.exe")
	if a, _ := filepath.Abs(self); strings.EqualFold(a, dst) {
		return
	}
	os.MkdirAll(dir, 0755)
	src, err := os.Open(self)
	if err != nil {
		return
	}
	defer src.Close()
	tmp := dst + ".tmp"
	f, err := os.Create(tmp)
	if err != nil {
		return
	}
	_, err = io.Copy(f, src)
	f.Close()
	if err != nil {
		os.Remove(tmp)
		return
	}
	if os.Rename(tmp, dst) != nil {
		os.Remove(tmp)
	}
}
