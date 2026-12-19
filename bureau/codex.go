package main

// GPT 부서장: Claude Code 대신 OpenAI Codex CLI(ChatGPT 구독 로그인)로 돌린다. API 키는 쓰지 않는다.
// 화면은 Claude Code와 같은 모양의 이벤트(stream-json)를 받도록 여기서 Codex 이벤트를 바꿔서 내보낸다.
// Codex는 일하는 도중 말을 끼워 넣을 수 없어서, 대표님 말이 오면(급함) 지금 차례를 멈추고 같은 세션으로 그 말부터 이어 간다.

import (
	"archive/tar"
	"bufio"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

func codexDir() string { return filepath.Join(dataDir(), "codex") }

// 메신저가 깐 Codex가 있으면 그걸, 없으면 PC에 원래 깔린 codex를 쓴다.
func codexBin() string {
	exe := "codex"
	if runtime.GOOS == "windows" {
		exe = "codex.exe"
	}
	if p := filepath.Join(codexDir(), "bin", exe); fileExists(p) {
		return p
	}
	if p, err := exec.LookPath("codex"); err == nil {
		return p
	}
	return ""
}

func fileExists(p string) bool { _, err := os.Stat(p); return err == nil }

// API 키가 PC 환경에 있어도 넘기지 않는다 → 늘 ChatGPT 로그인으로 돈다.
func codexEnv() []string {
	out := []string{}
	for _, e := range os.Environ() {
		k := strings.ToUpper(strings.SplitN(e, "=", 2)[0])
		if k == "OPENAI_API_KEY" || k == "CODEX_API_KEY" || strings.HasPrefix(k, "CODEX_MANAGED_BY") {
			continue
		}
		out = append(out, e)
	}
	return out
}

func codexCommand(args ...string) *exec.Cmd { return codexCommandCtx(context.Background(), args...) }

func codexCommandCtx(ctx context.Context, args ...string) *exec.Cmd {
	b := codexBin()
	var c *exec.Cmd
	if strings.HasSuffix(strings.ToLower(b), ".cmd") {
		c = exec.CommandContext(ctx, "cmd", append([]string{"/c", b}, args...)...)
	} else {
		c = exec.CommandContext(ctx, b, args...)
	}
	c.Env = codexEnv()
	hide(c)
	return c
}

// ---------- 설치: npm 레지스트리의 공식 Codex 윈도우 판을 메신저 폴더에 푼다 (Node 없이) ----------

var codexInstMu sync.Mutex

func codexInstall(progress func(string)) error {
	codexInstMu.Lock()
	defer codexInstMu.Unlock()
	if runtime.GOOS != "windows" {
		return fmt.Errorf("윈도우 PC에서만 설치해요")
	}
	var meta struct{ Version string }
	var err error
	if meta.Version, err = codexLatest(); err != nil {
		return err
	}
	cl := &http.Client{}
	arch, triple := "x64", "x86_64-pc-windows-msvc"
	if runtime.GOARCH == "arm64" {
		arch, triple = "arm64", "aarch64-pc-windows-msvc"
	}
	url := "https://registry.npmjs.org/@openai/codex/-/codex-" + meta.Version + "-win32-" + arch + ".tgz"
	progress("Codex " + meta.Version + " 받는 중 (약 170MB)")
	cl.Timeout = 20 * time.Minute
	rs, err := cl.Get(url)
	if err != nil {
		return err
	}
	defer rs.Body.Close()
	if rs.StatusCode != 200 {
		return fmt.Errorf("Codex 받기 실패 (HTTP %d)", rs.StatusCode)
	}
	tmp := codexDir() + ".new"
	os.RemoveAll(tmp)
	gz, err := gzip.NewReader(rs.Body)
	if err != nil {
		return err
	}
	tr := tar.NewReader(gz)
	pre := "package/vendor/" + triple + "/"
	n := 0
	for {
		h, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		if !strings.HasPrefix(h.Name, pre) || h.Typeflag != tar.TypeReg {
			continue
		}
		rel := filepath.FromSlash(strings.TrimPrefix(h.Name, pre))
		if rel == "" || strings.Contains(rel, "..") {
			continue
		}
		dst := filepath.Join(tmp, rel)
		os.MkdirAll(filepath.Dir(dst), 0o755)
		f, err := os.Create(dst)
		if err != nil {
			return err
		}
		_, err = io.Copy(f, tr)
		f.Close()
		if err != nil {
			return err
		}
		n++
	}
	if n == 0 || !fileExists(filepath.Join(tmp, "bin", "codex.exe")) {
		return fmt.Errorf("받은 파일에 codex.exe가 없어요")
	}
	os.RemoveAll(codexDir())
	if err := os.Rename(tmp, codexDir()); err != nil {
		return err
	}
	progress("Codex " + meta.Version + " 설치함")
	return nil
}

// npm에 올라온 Codex 최신 버전
func codexLatest() (string, error) {
	cl := &http.Client{Timeout: 30 * time.Second}
	rs, err := cl.Get("https://registry.npmjs.org/@openai/codex/latest")
	if err != nil {
		return "", err
	}
	defer rs.Body.Close()
	var meta struct {
		Version string `json:"version"`
	}
	json.NewDecoder(rs.Body).Decode(&meta)
	if meta.Version == "" || !safeTok(meta.Version) {
		return "", fmt.Errorf("Codex 최신 버전을 못 읽었어요")
	}
	return meta.Version, nil
}

// 지금 PC의 Codex 버전 (codex --version → "codex-cli 0.178.0")
func codexVersion() string {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	f := strings.Fields(string(func() []byte { b, _ := codexCommandCtx(ctx, "--version").Output(); return b }()))
	if len(f) == 0 {
		return ""
	}
	return f[len(f)-1]
}

// ---------- 로그인 ----------

// 로그인 상태: codex login status (로그인돼 있으면 0으로 끝남)
func codexStatus() (found, loggedIn bool, out string) {
	if codexBin() == "" {
		return false, false, "Codex가 아직 없어요"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	b, err := codexCommandCtx(ctx, "login", "status").CombinedOutput()
	s := strings.TrimSpace(string(b))
	return true, err == nil && !strings.Contains(strings.ToLower(s), "not logged in"), s
}

// GET /api/codex/status · POST /api/codex/login (없으면 깔고, ChatGPT 로그인 창을 연다)
func handleCodex(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	switch strings.TrimPrefix(r.URL.Path, "/api/codex/") {
	case "status":
		found, ok, out := codexStatus()
		json.NewEncoder(w).Encode(map[string]any{"found": found, "loggedIn": ok, "out": out})
	case "login":
		if r.Method != "POST" {
			http.Error(w, "POST", 405)
			return
		}
		if codexBin() == "" {
			if err := codexInstall(func(string) {}); err != nil {
				json.NewEncoder(w).Encode(map[string]any{"ok": false, "msg": "Codex 설치 실패: " + err.Error()})
				return
			}
		}
		if runtime.GOOS != "windows" {
			json.NewEncoder(w).Encode(map[string]any{"ok": false, "msg": "윈도우 PC에서만 돼요"})
			return
		}
		// 새 창에서 로그인. codex가 직접 여는 브라우저는 윈도우 「http 기본 프로그램」(엣지일 수 있음)이라,
		// 기기 코드 방식으로 주소와 코드만 받아서 크롬으로 직접 연다(크롬이 없으면 기본 브라우저). 코드는 클립보드에 넣어 둔다.
		ps := codexLoginPS(codexBin())
		c := exec.Command("cmd", "/c", "start", "", "powershell", "-NoExit", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encPS(ps))
		hide(c)
		if err := c.Start(); err != nil {
			json.NewEncoder(w).Encode(map[string]any{"ok": false, "msg": err.Error()})
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"ok": true, "msg": "GPT 로그인 창을 열었어요. 브라우저에서 ChatGPT 계정으로 승인해 주세요."})
	default:
		http.NotFound(w, r)
	}
}

// 「연결 점검」 끝에 GPT도 같이: 없으면 깔고, 로그인 안 돼 있으면 로그인 창을 연다
func setupCodex(emit func(step, st, msg string)) {
	if runtime.GOOS != "windows" {
		return
	}
	if codexBin() == "" {
		emit("gpt", "run", "GPT(Codex)가 없어서 설치하는 중이에요 (1~3분)")
		if err := codexInstall(func(s string) { emit("gpt", "run", s) }); err != nil {
			emit("gpt", "fail", "GPT(Codex) 설치 실패: "+err.Error())
			return
		}
	}
	// 새 버전이 나왔으면 바꾼다 (GPT가 일하는 중이면 다음 점검 때)
	if lv, err := codexLatest(); err == nil {
		if cv := codexVersion(); cv != lv {
			codexMu.Lock()
			n := len(codexRuns)
			codexMu.Unlock()
			if n == 0 {
				emit("gpt", "run", "GPT(Codex) "+cv+" → "+lv+" 업데이트 중")
				if err := codexInstall(func(s string) { emit("gpt", "run", s) }); err != nil {
					emit("gpt", "fail", "GPT(Codex) 업데이트 실패: "+err.Error())
				}
			}
		}
	}
	emit("gpt", "ok", "GPT(Codex) 있음 "+codexVersion())
	_, ok, _ := codexStatus()
	if ok {
		emit("gptlogin", "ok", "GPT 로그인됨 (ChatGPT 구독)")
		return
	}
	emit("gptlogin", "need", "GPT 로그인이 필요해요. 왼쪽 위 「GPT 연결」을 누르면 로그인 창이 열려요.")
}

// ---------- 실행 ----------

type codexRun struct {
	mu     sync.Mutex
	q      []string
	cmd    *exec.Cmd
	closed bool
	cut    bool // 대표님 말로 지금 차례를 끊었다
	ans    bool // 끊고 대표님 말에 답하는 중 (이 답은 다음 긴급이 와도 끊지 않는다)
}

var (
	codexMu   sync.Mutex
	codexRuns = map[string]*codexRun{}
)

// 일하는 중에 온 말: 줄에 세워 두고, 급하면(대표님 말) 지금 차례를 끊는다 → 같은 세션으로 바로 이어서 읽는다
func (c *codexRun) push(text string, urgent bool) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return false
	}
	c.q = append(c.q, text)
	if urgent && c.cmd != nil && !c.ans { // 대표님 말에 답하는 중이면 그 답을 또 끊지 않는다
		c.cut = true
		go killTree(c.cmd)
	}
	return true
}

func codexInject(room, text string, urgent bool) (handled, ok bool) {
	codexMu.Lock()
	c := codexRuns[room]
	codexMu.Unlock()
	if c == nil {
		return false, false
	}
	return true, c.push(text, urgent)
}

func runCodex(w http.ResponseWriter, r *http.Request, q cliReq, cwd string) {
	if codexBin() == "" {
		http.Error(w, "GPT(Codex)가 이 PC에 없어요. 왼쪽 위 「GPT 연결」을 눌러 주세요", 500)
		return
	}
	wlog("시작 %s GPT resume=%v", q.Room, q.Resume != "")
	sessOK, sessDone := sessTake(q.Resume)
	if !sessOK {
		wlog("거절 %s 같은 대화가 이미 실행 중", q.Room)
		http.Error(w, "이 부서장의 같은 대화가 이미 다른 화면에서 도는 중이에요. 그 일이 끝나거나 멈춘 뒤 다시 보내 주세요", 409)
		return
	}
	defer sessDone()
	mu.Lock()
	if updating {
		mu.Unlock()
		http.Error(w, "메신저를 새 판으로 바꾸는 중이에요. 몇 초 뒤 다시 보내 주세요", 503)
		return
	}
	running++
	mu.Unlock()
	defer func() { mu.Lock(); running--; lastPing = time.Now(); mu.Unlock() }()

	cr := &codexRun{}
	if q.Room != "" {
		rk := runKey(q.Room, q.P)
		codexMu.Lock()
		codexRuns[rk] = cr
		codexMu.Unlock()
		defer func() {
			codexMu.Lock()
			if codexRuns[rk] == cr {
				delete(codexRuns, rk)
			}
			codexMu.Unlock()
		}()
	}
	w.Header().Set("Content-Type", "application/x-ndjson; charset=utf-8")
	fl, _ := w.(http.Flusher)
	out := func(v any) {
		b, _ := json.Marshal(v)
		w.Write(append(b, '\n'))
		if fl != nil {
			fl.Flush()
		}
	}
	tid := ""
	if safeTok(q.Resume) {
		tid = q.Resume
	}
	prompt := q.Prompt
	lastErr, code := "", 0
	busyTry := 0
	for {
		args := []string{"exec", "--json", "--skip-git-repo-check", "-C", cwd}
		if isRemote(r) {
			args = append(args, "--sandbox", "workspace-write")
		} else {
			args = append(args, "--dangerously-bypass-approvals-and-sandbox")
		}
		if tid != "" {
			args = append(args, "resume", tid)
		}
		cmd := codexCommand(args...)
		cmd.Dir = cwd
		stdin, _ := cmd.StdinPipe()
		stdout, err := cmd.StdoutPipe()
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		var errBuf strings.Builder
		cmd.Stderr = &limitWriter{b: &errBuf, n: 4000}
		if err := jobStart(cmd); err != nil {
			out(map[string]any{"type": "__exit", "code": -1, "err": "GPT(Codex)를 실행하지 못했어요: " + err.Error()})
			return
		}
		cr.mu.Lock()
		cr.cmd, cr.cut = cmd, false
		cr.mu.Unlock()
		go func() { io.WriteString(stdin, prompt); stdin.Close() }()
		done := make(chan struct{})
		go func() {
			select {
			case <-r.Context().Done():
				killTree(cmd)
			case <-done:
			}
		}()
		turnText := ""
		sc := bufio.NewScanner(stdout)
		sc.Buffer(make([]byte, 1024*1024), 64*1024*1024)
		for sc.Scan() {
			var ev struct {
				Type     string `json:"type"`
				ThreadID string `json:"thread_id"`
				Message  string `json:"message"`
				Error    struct {
					Message string `json:"message"`
				} `json:"error"`
				Item struct {
					Type    string `json:"type"`
					Text    string `json:"text"`
					Command string `json:"command"`
					Query   string `json:"query"`
					Server  string `json:"server"`
					Tool    string `json:"tool"`
					Message string `json:"message"`
					Changes []struct {
						Path string `json:"path"`
					} `json:"changes"`
				} `json:"item"`
			}
			if json.Unmarshal(sc.Bytes(), &ev) != nil {
				continue
			}
			tool := func(name, arg string) {
				out(map[string]any{"type": "assistant", "session_id": tid, "message": map[string]any{"content": []map[string]any{{"type": "tool_use", "name": name, "input": map[string]string{"command": arg}}}}})
			}
			switch ev.Type {
			case "thread.started":
				if safeTok(ev.ThreadID) {
					tid = ev.ThreadID
				}
				out(map[string]any{"type": "system", "subtype": "init", "session_id": tid, "model": "gpt (codex)"})
			case "turn.started":
				out(map[string]any{"type": "stream_event", "session_id": tid, "event": map[string]any{"type": "message_start"}})
			case "item.started":
				switch ev.Item.Type {
				case "command_execution":
					tool("명령", ev.Item.Command)
				case "web_search":
					tool("검색", ev.Item.Query)
				case "mcp_tool_call":
					tool(ev.Item.Server+"/"+ev.Item.Tool, "")
				}
			case "item.completed":
				switch ev.Item.Type {
				case "agent_message":
					cr.mu.Lock()
					cr.ans = false // 답 글이 나왔다 → 다음 긴급은 다시 끊을 수 있다
					cr.mu.Unlock()
					t := ev.Item.Text
					if turnText != "" {
						t = "\n\n" + t
					}
					turnText += t
					out(map[string]any{"type": "stream_event", "session_id": tid, "event": map[string]any{"type": "content_block_delta", "delta": map[string]string{"type": "text_delta", "text": t}}})
				case "file_change":
					p := ""
					if len(ev.Item.Changes) > 0 {
						p = ev.Item.Changes[0].Path
					}
					tool("파일 수정", p)
				case "error":
					lastErr = ev.Item.Message
				}
			case "turn.completed":
				out(map[string]any{"type": "result", "subtype": "success", "is_error": false, "result": turnText, "session_id": tid})
				turnText = ""
			case "turn.failed":
				lastErr = ev.Error.Message
				out(map[string]any{"type": "result", "subtype": "error", "is_error": true, "result": "GPT 오류: " + ev.Error.Message, "session_id": tid})
			case "error":
				lastErr = ev.Message
			}
		}
		werr := cmd.Wait()
		close(done)
		code = 0
		if werr != nil {
			code = -1
			if ee, ok := werr.(*exec.ExitError); ok {
				code = ee.ExitCode()
			}
		}
		if e := strings.TrimSpace(errBuf.String()); e != "" && code != 0 {
			lastErr = e
		}
		if r.Context().Err() != nil {
			break
		}
		// 같은 GPT 대화를 아직 다른 실행이 잡고 있으면(막 끊은 실행이 덜 꺼짐 등) 잠깐 기다렸다 같은 말로 다시 붙는다
		if tid != "" && strings.Contains(lastErr+errBuf.String(), "active writer") && busyTry < 20 {
			busyTry++
			wlog("GPT active writer %s %d번째 다시 붙기", q.Room, busyTry)
			time.Sleep(3 * time.Second)
			lastErr, code = "", 0
			continue
		}
		// 일하는 중에 들어온 말이 있으면 같은 세션으로 바로 이어 간다
		cr.mu.Lock()
		cut := cr.cut
		if len(cr.q) > 0 {
			prompt = strings.Join(cr.q, "\n\n")
			if tid == "" { // 첫 차례가 세션도 못 열고 끝났으면 처음 말까지 같이 새 세션으로 보낸다
				prompt = q.Prompt + "\n\n" + prompt
			}
			if cut {
				prompt = "(대표님 긴급 말이 와서 하던 차례를 여기서 잠깐 멈췄다. 아래 말부터 읽고 한두 줄로 답한 뒤, 하던 일을 끝까지 마저 한다. 하던 일은 버리지 않는다.)\n\n" + prompt
			}
			cr.q, cr.cmd = nil, nil
			cr.mu.Unlock()
			lastErr, code = "", 0
			cr.mu.Lock()
			cr.ans = cut
			cr.mu.Unlock()
			if cut {
				time.Sleep(1500 * time.Millisecond) // 끊은 실행이 대화 기록을 놓을 때까지
			}
			continue
		}
		cr.closed, cr.cmd = true, nil
		cr.mu.Unlock()
		break
	}
	if le := strings.ToLower(lastErr); strings.Contains(le, "not logged in") || strings.Contains(le, "401") || strings.Contains(le, "unauthorized") || strings.Contains(le, "refresh token") || strings.Contains(le, "token expired") || strings.Contains(le, "log in again") || strings.Contains(le, "login again") {
		lastErr = "GPT 로그인이 안 돼 있어요. 왼쪽 위 「GPT 연결」을 눌러 ChatGPT 계정으로 로그인해 주세요."
	}
	out(map[string]any{"type": "__exit", "code": code, "err": lastErr})
}

// 로그인 창에서 도는 PowerShell (테스트하려고 따로 뺐다)
func codexLoginPS(bin string) string {
	bin = strings.ReplaceAll(bin, "'", "''")
	return `$env:OPENAI_API_KEY=$null; $env:CODEX_API_KEY=$null
Write-Host 'GPT 연결: 크롬이 열리면 ChatGPT 계정으로 로그인하고, 나오는 칸에 코드를 붙여 넣으세요(Ctrl+V). API 키는 안 써요.' -ForegroundColor Yellow
function OpenChrome($u){ $c=@("$env:ProgramFiles\Google\Chrome\Application\chrome.exe","${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe","$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") | ?{Test-Path $_} | Select-Object -First 1; if($c){ Start-Process -FilePath $c -ArgumentList @('--new-window',('"'+$u+'"')) } else { Start-Process $u } }
function RunLogin($a){
 $psi=New-Object Diagnostics.ProcessStartInfo; $psi.FileName='` + bin + `'; $psi.Arguments=$a; $psi.UseShellExecute=$false
 $psi.RedirectStandardOutput=$true; $psi.RedirectStandardError=$true; $psi.CreateNoWindow=$true; $psi.StandardOutputEncoding=[Text.Encoding]::UTF8; $psi.StandardErrorEncoding=[Text.Encoding]::UTF8
 $psi.EnvironmentVariables.Remove('OPENAI_API_KEY'); $psi.EnvironmentVariables.Remove('CODEX_API_KEY')
 $p=[Diagnostics.Process]::Start($psi); $buf=''; $opened=$false
 $o=$p.StandardOutput.ReadLineAsync(); $e=$p.StandardError.ReadLineAsync()
 while($true){
  $got=$false
  if($o -and $o.IsCompleted){ $l=$o.Result; if($l -ne $null){ $buf+=$l+"` + "`n" + `"; Write-Host ($l -replace '\x1b\[[0-9;]*m',''); $o=$p.StandardOutput.ReadLineAsync(); $got=$true } else { $o=$null } }
  if($e -and $e.IsCompleted){ $l=$e.Result; if($l -ne $null){ $buf+=$l+"` + "`n" + `"; Write-Host ($l -replace '\x1b\[[0-9;]*m',''); $e=$p.StandardError.ReadLineAsync(); $got=$true } else { $e=$null } }
  $t=$buf -replace '\x1b\[[0-9;]*m',''
  if(-not $opened -and $t -match '(https://auth\.openai\.com\S+|https://\S*openai\S+)'){ $u=$Matches[1]; if($a -notmatch 'device' -or $t -match '([A-Z0-9]{4,}-[A-Z0-9]{4,})'){ $opened=$true; if($t -match '([A-Z0-9]{4,}-[A-Z0-9]{4,})'){ $code=$Matches[1]; try{ Set-Clipboard $code }catch{}; Write-Host ''; Write-Host ('코드: '+$code+'  (클립보드에 넣어 뒀어요. 크롬 칸에 Ctrl+V)') -ForegroundColor Green }; OpenChrome $u } }
  if($p.HasExited -and -not $o -and -not $e){ break }
  if(-not $got){ Start-Sleep -Milliseconds 200 }
 }
 return @($p.ExitCode,$t)
}
$r=RunLogin 'login --device-auth'
if($r[0] -ne 0){ Write-Host '기기 코드 방식이 안 돼서 일반 로그인으로 다시 열어요.' -ForegroundColor Yellow; $r=RunLogin 'login' }
Write-Host ''; Write-Host '--- GPT 로그인 상태 ---' -ForegroundColor Yellow; & '` + bin + `' login status
Write-Host '로그인됐으면 이 창은 닫아도 돼요.' -ForegroundColor Yellow`
}
