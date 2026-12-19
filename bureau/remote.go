package main

import (
	"bufio"
	"bytes"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// ---------- 휴대폰(바깥) 연결: 클라우드플레어 터널 + 접속 열쇠 ----------

type remoteConf struct {
	Host        string `json:"host"`        // 예: m.brell.uk
	Key         string `json:"key"`         // 휴대폰 접속 열쇠(64자)
	TunnelToken string `json:"tunnelToken"` // cloudflared 실행 토큰
}

var (
	rcMu    sync.Mutex
	rc      remoteConf
	cfProc  *exec.Cmd
	cfState = "off"
)

func rcPath() string { return filepath.Join(dataDir(), "remote.json") }

func loadRemote() {
	rcMu.Lock()
	defer rcMu.Unlock()
	b, err := os.ReadFile(rcPath())
	if err == nil {
		json.Unmarshal(b, &rc)
	}
}

func saveRemote() error {
	b, _ := json.MarshalIndent(rc, "", "  ")
	return os.WriteFile(rcPath(), b, 0o600)
}

func newKey() string {
	b := make([]byte, 32)
	rand.Read(b)
	return hex.EncodeToString(b)
}

func cloudflaredPath() string { return filepath.Join(dataDir(), "cloudflared.exe") }

func ensureCloudflared() error {
	p := cloudflaredPath()
	if st, err := os.Stat(p); err == nil && st.Size() > 1<<20 {
		return nil
	}
	resp, err := http.Get("https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe")
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return &httpErr{resp.Status}
	}
	tmp := p + ".part"
	f, err := os.Create(tmp)
	if err != nil {
		return err
	}
	if _, err := io.Copy(f, resp.Body); err != nil {
		f.Close()
		return err
	}
	f.Close()
	return os.Rename(tmp, p)
}

type httpErr struct{ s string }

func (e *httpErr) Error() string { return e.s }

func startTunnel() {
	rcMu.Lock()
	tok := rc.TunnelToken
	rcMu.Unlock()
	if tok == "" {
		cfState = "off"
		return
	}
	stopTunnel()
	killStray(true, false) // 예전 실행이 남긴 터널이 쌓이지 않게
	cfState = "starting"
	if err := ensureCloudflared(); err != nil {
		cfState = "cloudflared 받기 실패: " + err.Error()
		return
	}
	c := exec.Command(cloudflaredPath(), "tunnel", "--no-autoupdate", "run", "--token", tok)
	hide(c)
	if err := c.Start(); err != nil {
		cfState = "터널 실행 실패: " + err.Error()
		return
	}
	cfProc = c
	cfState = "on"
	go func(c *exec.Cmd) {
		c.Wait()
		if cfProc == c {
			cfState = "꺼짐(다시 켜는 중)"
			time.Sleep(10 * time.Second)
			if cfProc == c {
				startTunnel()
			}
		}
	}(c)
}

func stopTunnel() {
	if cfProc != nil && cfProc.Process != nil {
		p := cfProc
		cfProc = nil
		p.Process.Kill()
	}
}

func remoteEnabled() bool {
	rcMu.Lock()
	defer rcMu.Unlock()
	return rc.Host != "" && rc.Key != "" && rc.TunnelToken != ""
}

// 바깥(휴대폰)에서 쓸 수 있는 것만 연다.
var remoteAllowed = map[string]bool{
	"/api/load": true, "/api/save": true, "/api/share": true, "/api/share/relay": true, "/api/cli": true, "/api/file": true,
	"/api/ping": true, "/api/usage": true, "/api/usage/jjam": true, "/api/limits": true, "/api/ctx": true, "/api/attach": true, "/api/cli/inject": true, "/api/cli/stop": true, "/api/cli/forget": true, "/api/cli/retire": true, "/api/own": true,
	"/api/push/key": true, "/api/push/sub": true, "/api/push/latest": true,
	"/api/mon/state": true, "/api/mon/read": true, "/api/mon/refresh": true, "/api/mon/login": true, "/api/mon/reset": true, "/api/mon/reply": true,
}

var remotePublic = map[string]bool{"/manifest.json": true, "/icon-192.png": true, "/icon-512.png": true, "/sw.js": true}

func isRemote(r *http.Request) bool {
	// 터널(클라우드플레어)을 거쳐 온 요청은 주소가 무엇이든 바깥 요청으로 본다
	if r.Header.Get("Cf-Ray") != "" || r.Header.Get("Cf-Connecting-Ip") != "" || r.Header.Get("Cf-Warp-Tag-Id") != "" {
		return true
	}
	rcMu.Lock()
	h := rc.Host
	rcMu.Unlock()
	return h != "" && strings.EqualFold(r.Host, h)
}

// 바깥 요청 검사: 열쇠 쿠키가 맞아야 하고, 허락한 길만 지난다.
func remoteGate(w http.ResponseWriter, r *http.Request) bool {
	rcMu.Lock()
	key, host := rc.Key, rc.Host
	rcMu.Unlock()
	if key == "" {
		http.Error(w, "forbidden", 403)
		return false
	}
	// 처음 한 번: /?k=열쇠 → 쿠키로 저장하고 주소에서 지운다
	if k := r.URL.Query().Get("k"); k != "" && r.URL.Path == "/" {
		if subtle.ConstantTimeCompare([]byte(k), []byte(key)) == 1 {
			// QR·카톡처럼 바깥 앱에서 열면 Strict 쿠키는 다음 이동에 안 실린다 → Lax + 같은 사이트 안에서 다시 이동
			http.SetCookie(w, &http.Cookie{Name: "bm_k", Value: key, Path: "/", HttpOnly: true, Secure: true, SameSite: http.SameSiteLaxMode, MaxAge: 60 * 60 * 24 * 365})
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("Referrer-Policy", "no-referrer")
			io.WriteString(w, `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>브렐 메신저 연결 중</title><p style="font:16px sans-serif;padding:20px">연결했어요. 여는 중…</p><script>location.replace('/')</script>`)
			return false
		}
		time.Sleep(800 * time.Millisecond)
		http.Error(w, "열쇠가 맞지 않아요", 403)
		return false
	}
	// 앱 설치에 쓰는 파일(아이콘·앱 정보·서비스 워커)은 열쇠 없이도 준다. 내용에 비밀은 없다.
	if r.Method == "GET" && remotePublic[r.URL.Path] {
		return true
	}
	c, err := r.Cookie("bm_k")
	if err != nil || subtle.ConstantTimeCompare([]byte(c.Value), []byte(key)) != 1 {
		time.Sleep(800 * time.Millisecond)
		http.Error(w, "PC 메신저의 「휴대폰 연결」 링크로 처음 한 번 열어 주세요.", 403)
		return false
	}
	if strings.HasPrefix(r.URL.Path, "/api/") {
		if !remoteAllowed[r.URL.Path] {
			http.Error(w, "휴대폰에서는 쓸 수 없는 기능이에요", 403)
			return false
		}
		if r.Method != "GET" && r.Header.Get("Origin") != "https://"+host {
			http.Error(w, "forbidden", 403)
			return false
		}
	}
	return true
}

// PC에서만: 휴대폰 연결 설정 보기/저장
func handleRemote(w http.ResponseWriter, r *http.Request) {
	if r.Method == "POST" {
		var q struct {
			Host        string `json:"host"`
			TunnelToken string `json:"tunnelToken"`
			NewKey      bool   `json:"newKey"`
			Off         bool   `json:"off"`
		}
		json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&q)
		rcMu.Lock()
		if q.Off {
			rc.TunnelToken = ""
		}
		if q.Host != "" {
			rc.Host = strings.ToLower(strings.TrimSpace(q.Host))
		}
		if q.TunnelToken != "" {
			rc.TunnelToken = strings.TrimSpace(q.TunnelToken)
		}
		if rc.Key == "" || q.NewKey {
			rc.Key = newKey()
		}
		err := saveRemote()
		rcMu.Unlock()
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		if q.Off {
			stopTunnel()
			cfState = "off"
		} else if q.TunnelToken != "" {
			go startTunnel()
		}
	}
	rcMu.Lock()
	out := map[string]any{"host": rc.Host, "on": rc.TunnelToken != "", "state": cfState}
	if rc.Host != "" && rc.Key != "" {
		out["link"] = "https://" + rc.Host + "/?k=" + rc.Key
	}
	rcMu.Unlock()
	json.NewEncoder(w).Encode(out)
}

// ---------- 사용량 기록 (PC·휴대폰이 같은 값을 본다) ----------

type usageDay struct {
	In, Out, CacheR, CacheW int64
	Cost                    float64
	N                       int
	Jjam                    int
	Rooms                   map[string]int64 `json:",omitempty"`
}

var usMu sync.Mutex

func usagePath() string { return filepath.Join(dataDir(), "usage.json") }

func loadUsage() map[string]map[string]*usageDay {
	m := map[string]map[string]*usageDay{}
	if b, err := os.ReadFile(usagePath()); err == nil {
		json.Unmarshal(b, &m)
	}
	return m
}

func addUsage(acct, room string, fn func(d *usageDay)) {
	usMu.Lock()
	defer usMu.Unlock()
	m := loadUsage()
	day := time.Now().Format("2006-01-02")
	if m[day] == nil {
		m[day] = map[string]*usageDay{}
	}
	d := m[day][acct]
	if d == nil {
		d = &usageDay{}
		m[day][acct] = d
	}
	fn(d)
	// 35일만 남긴다
	cut := time.Now().AddDate(0, 0, -35).Format("2006-01-02")
	for k := range m {
		if k < cut {
			delete(m, k)
		}
	}
	b, _ := json.Marshal(m)
	os.WriteFile(usagePath(), b, 0o644)
}

func recordResult(acct, room string, line []byte) {
	var ev struct {
		Type  string  `json:"type"`
		Cost  float64 `json:"total_cost_usd"`
		Usage struct {
			In     int64 `json:"input_tokens"`
			Out    int64 `json:"output_tokens"`
			CacheR int64 `json:"cache_read_input_tokens"`
			CacheW int64 `json:"cache_creation_input_tokens"`
		} `json:"usage"`
	}
	if json.Unmarshal(line, &ev) != nil || ev.Type != "result" {
		return
	}
	addUsage(acct, room, func(d *usageDay) {
		d.In += ev.Usage.In
		d.Out += ev.Usage.Out
		d.CacheR += ev.Usage.CacheR
		d.CacheW += ev.Usage.CacheW
		d.Cost += ev.Cost
		d.N++
		if room != "" {
			if d.Rooms == nil {
				d.Rooms = map[string]int64{}
			}
			d.Rooms[room] += ev.Usage.In + ev.Usage.Out + ev.Usage.CacheW
		}
	})
}

func handleUsage(w http.ResponseWriter, r *http.Request) {
	usMu.Lock()
	m := loadUsage()
	usMu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{"days": m, "scan": scanUsage()})
}

func bufioScanner(f *os.File) *bufio.Scanner {
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 1024*1024), 32*1024*1024)
	return sc
}

func handleJjam(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		http.Error(w, "POST", 405)
		return
	}
	acct := r.URL.Query().Get("acct")
	if acct != "2" {
		acct = "1"
	}
	addUsage("gpt", "", func(d *usageDay) { d.Jjam++ })
	w.WriteHeader(204)
}

// ---------- 계정 2 ----------

func acctDir(acct int) string {
	if acct != 2 {
		return ""
	}
	h, _ := os.UserHomeDir()
	return filepath.Join(h, ".claude-2")
}

// PC에서만: 계정 2 로그인 창 열기
func handleLogin2(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		http.Error(w, "POST", 405)
		return
	}
	bin := claudeCmd("")
	// 로그인 페이지를 브라우저에 바로 띄운다(claude auth login). 끝나면 로그인 상태를 같은 창에 보여 준다.
	ps := ""
	label := "계정 1"
	if r.URL.Query().Get("acct") != "1" {
		d := acctDir(2)
		os.MkdirAll(d, 0o755)
		os.WriteFile(filepath.Join(d, "CLAUDE.md"), []byte(speedRules), 0o644) // 속도 규칙도 같이
		ps = "$env:CLAUDE_CONFIG_DIR='" + d + "'; "
		label = "계정 2"
	}
	// 창이 다른 창 뒤에 깔려 뜨지 않게 맨 앞으로 올린다
	ps += "try{Add-Type -Namespace W -Name U -MemberDefinition '[DllImport(\"kernel32.dll\")]public static extern IntPtr GetConsoleWindow();[DllImport(\"user32.dll\")]public static extern bool SetWindowPos(IntPtr h,IntPtr a,int x,int y,int cx,int cy,uint f);[DllImport(\"user32.dll\")]public static extern bool SetForegroundWindow(IntPtr h);';$h=[W.U]::GetConsoleWindow();[void][W.U]::SetWindowPos($h,[IntPtr](-1),0,0,0,0,3);[void][W.U]::SetForegroundWindow($h)}catch{}; "
	// 로그인 주소를 받아 브라우저를 직접 연다. 계정 2는 평소 브라우저(계정 1로 로그인돼 있음)와 섞이지 않게
	// 따로 떨어진 Chrome 창(계정 2 전용 프로필)으로 연다. Chrome이 없으면 Edge 시크릿 창으로 연다.
	open := "Start-Process $u"
	if label == "계정 2" {
		prof := filepath.Join(dataDir(), "acct2-browser")
		open = "$c=@(\"$env:ProgramFiles\\Google\\Chrome\\Application\\chrome.exe\",\"${env:ProgramFiles(x86)}\\Google\\Chrome\\Application\\chrome.exe\",\"$env:LOCALAPPDATA\\Google\\Chrome\\Application\\chrome.exe\") | ?{Test-Path $_} | Select-Object -First 1; " +
			"if($c){Start-Process -FilePath $c -ArgumentList @('--user-data-dir=\"" + prof + "\"','--no-first-run','--no-default-browser-check','--new-window',('\"'+$u+'\"'))}else{Start-Process msedge -ArgumentList @('--inprivate',('\"'+$u+'\"'))}"
	}
	// 검은 창에 코드를 붙여 넣는 게 잘 안 돼서: 브라우저에서 「코드 복사」만 누르면 이 창이 복사된 코드를 받아 로그인 프로그램에 직접 넣는다.
	ps += `Write-Host '` + label + ` 로그인: 로그인용 브라우저 창이 열려요. 거기서 ` + label + `(으)로 쓸 계정으로 로그인하고 승인한 뒤, 「코드 복사」 버튼만 누르세요. 여기에 붙여 넣을 필요 없어요.' -ForegroundColor Yellow
$psi=New-Object Diagnostics.ProcessStartInfo
$psi.FileName='cmd.exe'; $psi.Arguments='/c ""` + bin + `" auth login"'; $psi.UseShellExecute=$false
$psi.RedirectStandardInput=$true; $psi.RedirectStandardOutput=$true; $psi.CreateNoWindow=$true
$psi.StandardOutputEncoding=[Text.Encoding]::UTF8
$p=[Diagnostics.Process]::Start($psi)
$clip={ try{ ((Get-Clipboard -Raw) -replace '\s','') }catch{ '' } }
$last=& $clip; $buf=''; $done=$false; $fed=$false
$chars=New-Object char[] 4096; $t=$p.StandardOutput.ReadAsync($chars,0,4096)
while(-not $p.HasExited){
  if($t.IsCompleted){ $n=$t.Result; if($n -gt 0){ $s=New-Object string($chars,0,$n); $buf+=$s; if($s -notmatch 'Paste code'){ Write-Host $s -NoNewline } }; $t=$p.StandardOutput.ReadAsync($chars,0,4096) }
  if(-not $done -and $buf -match '(https://\S+)'){ $done=$true; $u=$Matches[1]; try{ ` + open + ` }catch{ Write-Host '브라우저를 못 열었어요. 위 주소를 복사해 브라우저에 붙여 넣어 주세요.' -ForegroundColor Red }; Write-Host ''; Write-Host '브라우저에서 승인한 뒤 「코드 복사」를 누르면 여기서 알아서 받아요. 기다리는 중...' -ForegroundColor Yellow }
  $c=& $clip
  if($c -and $c -ne $last){ $last=$c; if($c -match '^[A-Za-z0-9_\-]{20,}#[A-Za-z0-9_\-]{20,}$'){ $fed=$true; Write-Host '코드를 받았어요. 로그인하는 중...' -ForegroundColor Yellow; $p.StandardInput.WriteLine($c); $p.StandardInput.Flush() } }
  Start-Sleep -Milliseconds 300
}
Write-Host ''; Write-Host '--- 로그인 상태 ---' -ForegroundColor Yellow; & '` + bin + `' auth status
Write-Host '위에 loggedIn 이 true 면 끝났어요. 이 창은 닫아도 돼요. false 면 「` + label + ` 로그인」을 다시 눌러 주세요.' -ForegroundColor Yellow`
	// 새 콘솔 창으로 띄운다. 그냥 띄우면 입력이 비어 있는 채로 물려받아 창이 떴다가 바로 닫힌다.
	c := exec.Command("cmd", "/c", "start", "", "powershell", "-NoExit", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encPS(ps))
	hide(c)
	if err := c.Start(); err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	w.WriteHeader(204)
}

// ---------- Claude Code 기록에서 사용량 읽기 (메신저 밖에서 쓴 것까지) ----------

type scanDay struct{ In, Out, CacheR, CacheW, N int64 }

var (
	scanMu    sync.Mutex
	scanCache map[string]map[string]*scanDay
	scanAt    time.Time
)

// 파일마다 어디까지 읽었는지 기억해 두고, 늘어난 부분만 읽는다 (예전엔 1분마다 기록 전체를 다시 읽어서 렉이 걸렸다)
type scanEnt struct {
	id  string
	at  time.Time
	day string
	u   scanDay
}

type scanFile struct {
	size, off int64
	mod       time.Time
	ents      []scanEnt
}

var scanFiles = map[string]*scanFile{}

func scanRead(p string, sf *scanFile) {
	f, err := os.Open(p)
	if err != nil {
		return
	}
	defer f.Close()
	if _, err := f.Seek(sf.off, io.SeekStart); err != nil {
		return
	}
	br := bufio.NewReaderSize(f, 1024*1024)
	for {
		b, err := br.ReadBytes('\n')
		if err != nil { // 끝에 아직 덜 쓴 줄은 다음에 읽는다
			break
		}
		sf.off += int64(len(b))
		if !bytes.Contains(b, []byte(`"usage"`)) {
			continue
		}
		var ev struct {
			Type      string `json:"type"`
			Timestamp string `json:"timestamp"`
			Message   struct {
				ID    string `json:"id"`
				Usage struct {
					In     int64 `json:"input_tokens"`
					Out    int64 `json:"output_tokens"`
					CacheR int64 `json:"cache_read_input_tokens"`
					CacheW int64 `json:"cache_creation_input_tokens"`
				} `json:"usage"`
			} `json:"message"`
		}
		if json.Unmarshal(b, &ev) != nil || ev.Type != "assistant" || len(ev.Timestamp) < 10 {
			continue
		}
		t, err := time.Parse(time.RFC3339Nano, ev.Timestamp)
		if err != nil {
			continue
		}
		u := ev.Message.Usage
		sf.ents = append(sf.ents, scanEnt{id: ev.Message.ID, at: t, day: t.Local().Format("2006-01-02"), u: scanDay{In: u.In, Out: u.Out, CacheR: u.CacheR, CacheW: u.CacheW, N: 1}})
	}
}

func scanAccount(dir string, since time.Time, out map[string]*scanDay) {
	root := filepath.Join(dir, "projects")
	seen := map[string]bool{}
	filepath.Walk(root, func(p string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() || !strings.HasSuffix(p, ".jsonl") || info.ModTime().Before(since) {
			return nil
		}
		sf := scanFiles[p]
		if sf == nil || info.Size() < sf.off || (info.Size() == sf.size && !info.ModTime().Equal(sf.mod)) {
			sf = &scanFile{} // 처음 보거나 파일이 바뀌어 짧아졌으면 처음부터
			scanFiles[p] = sf
		}
		if info.Size() != sf.size || !info.ModTime().Equal(sf.mod) {
			scanRead(p, sf)
			sf.size, sf.mod = info.Size(), info.ModTime()
		}
		for i := range sf.ents {
			e := &sf.ents[i]
			if e.at.Before(since) {
				continue
			}
			if e.id != "" {
				if seen[e.id] {
					continue
				}
				seen[e.id] = true
			}
			d := out[e.day]
			if d == nil {
				d = &scanDay{}
				out[e.day] = d
			}
			d.In += e.u.In
			d.Out += e.u.Out
			d.CacheR += e.u.CacheR
			d.CacheW += e.u.CacheW
			d.N++
		}
		return nil
	})
}

func scanUsage() map[string]map[string]*scanDay {
	scanMu.Lock()
	defer scanMu.Unlock()
	if scanCache != nil && time.Since(scanAt) < 30*time.Second {
		return scanCache
	}
	h, _ := os.UserHomeDir()
	since := time.Now().AddDate(0, 0, -8)
	res := map[string]map[string]*scanDay{"1": {}, "2": {}}
	scanAccount(filepath.Join(h, ".claude"), since, res["1"])
	scanAccount(filepath.Join(h, ".claude-2"), since, res["2"])
	scanCache, scanAt = res, time.Now()
	return res
}
