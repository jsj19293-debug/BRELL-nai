package main

import (
	"bufio"
	"embed"
	"encoding/base64"
	"encoding/json"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

//go:embed web
var webFS embed.FS

const addr = "127.0.0.1:47321"
const version = "브렐 메신저 3.14.81"

var (
	lastPing = time.Now()
	pinged   = false
	mu       sync.Mutex
	refsMu   sync.Mutex
	running  int
)

// 화면 파일 덮어쓰기 폴더: 여기 있는 파일이 프로그램 안 파일보다 먼저 쓰인다(프로그램을 다시 받지 않고 화면만 갈아 끼우기).
func webDir() string { return filepath.Join(dataDir(), "web") }

func readWeb(rel string) ([]byte, error) {
	rel = filepath.FromSlash(strings.TrimPrefix(rel, "/"))
	if b, err := os.ReadFile(filepath.Join(webDir(), rel)); err == nil {
		return b, nil
	}
	return webFS.ReadFile("web/" + filepath.ToSlash(rel))
}

// 지금 내보내는 화면 파일의 표시. 덮어쓴 화면 파일이 있으면 그 파일의 시각·크기, 없으면 내장 화면.
func webStamp() string {
	if fi, err := os.Stat(filepath.Join(webDir(), "index.html")); err == nil {
		return "o" + strconv.FormatInt(fi.ModTime().UnixNano(), 36) + "-" + strconv.FormatInt(fi.Size(), 36)
	}
	return "e"
}

// claude 명령을 못 찾으면 공식 설치 위치를 쓴다.
func claudeCmd(c string) string {
	if c != "" && c != "claude" {
		return c
	}
	if _, err := exec.LookPath("claude"); err == nil {
		return "claude"
	}
	h, _ := os.UserHomeDir()
	for _, p := range []string{filepath.Join(h, ".local", "bin", "claude.exe"), filepath.Join(h, ".local", "bin", "claude")} {
		if _, err := os.Stat(p); err == nil {
			return p
		}
	}
	return "claude"
}

func dataDir() string {
	d, err := os.UserConfigDir()
	if err != nil {
		d = "."
	}
	p := filepath.Join(d, "BrellMessenger")
	os.MkdirAll(p, 0o755)
	return p
}

func expand(p string) string {
	if strings.HasPrefix(p, "~") {
		h, _ := os.UserHomeDir()
		p = h + p[1:]
	}
	return filepath.Clean(filepath.FromSlash(strings.ReplaceAll(p, "\\", "/")))
}

func syncRefs(cwd, projName, memo, ctxNote string) error {
	refsMu.Lock()
	defer refsMu.Unlock()
	root := filepath.Join(cwd, ".brell-messenger")
	err := fs.WalkDir(webFS, "web/refs", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		rel := strings.TrimPrefix(p, "web/")
		dst := filepath.Join(root, filepath.FromSlash(rel))
		os.MkdirAll(filepath.Dir(dst), 0o755)
		b, _ := webFS.ReadFile(p)
		return os.WriteFile(dst, b, 0o644)
	})
	if err != nil {
		return err
	}
	os.WriteFile(filepath.Join(root, "VERSION.txt"), []byte(version), 0o644)
	bt, _ := basicsText()
	os.WriteFile(filepath.Join(root, "basics.md"), []byte("# 브렐 기본 사항 (모든 프로젝트·모든 방·모든 부서 공통, 어떤 일을 하든 항상 먼저 지킨다)\n\n판정 순서: 기본 사항 > 컨텍스트(컨텍스트 파일·프로젝트 메모). 무슨 사항이 있어도 기본 사항이 컨텍스트보다 위 판정 지침이다. 둘이 어긋나면 기본 사항을 따르고, 어긋난 곳을 대표님께 한 줄로 알린다.\n\n"+bt+"\n"), 0o644)
	return os.WriteFile(filepath.Join(root, "project.md"), []byte("# "+projName+"\n\n(이 파일의 프로젝트 메모와 컨텍스트 파일은 브렐 기본 사항보다 아래다. 판정 순서: 기본 사항 > 컨텍스트(컨텍스트 파일·프로젝트 메모). 무슨 사항이 있어도 기본 사항이 컨텍스트보다 위 판정 지침이다. 둘이 어긋나면 기본 사항을 따르고, 어긋난 곳을 대표님께 한 줄로 알린다.)\n\n"+memo+"\n"+ctxIndex(cwd)+ctxNote), 0o644)
}

type cliReq struct {
	Cmd     string `json:"cmd"`
	Cwd     string `json:"cwd"`
	Home    string `json:"home"` // 프로젝트 폴더. cwd가 부서장의 세션 폴더일 때, 그 안에 이 폴더의 컨텍스트를 연결한다
	Mode    string `json:"mode"`
	Resume  string `json:"resume"`
	Prompt  string `json:"prompt"`
	Account int    `json:"account"`
	Model   string `json:"model"` // 부서장 설정에서 고른 모델(없으면 Claude Code 설정 그대로). claude --model 로 넘긴다
	Room    string `json:"room"`
	P       string `json:"p"`      // 프로젝트 id: 같은 부서장이라도 프로젝트마다 실행을 따로 본다
	Engine  string `json:"engine"` // "codex"면 GPT 부서장
	Project struct {
		Name string `json:"name"`
		Memo string `json:"memo"`
	} `json:"project"`
}

func safeTok(s string) bool {
	for _, c := range s {
		if !(c == '-' || c == '_' || c == '.' || (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')) {
			return false
		}
	}
	return s != ""
}

var bootID = strconv.FormatInt(time.Now().UnixNano(), 36)

func handleCLI(w http.ResponseWriter, r *http.Request) {
	var q cliReq
	if err := json.NewDecoder(r.Body).Decode(&q); err != nil {
		http.Error(w, "bad request", 400)
		return
	}
	if isRemote(r) {
		q.Cmd = ""
		if q.Mode == "bypassPermissions" {
			q.Mode = "acceptEdits"
		}
	}
	q.Cmd = claudeCmd(q.Cmd)
	if !safeTok(q.Mode) {
		q.Mode = "acceptEdits"
	}
	cwd := expand(q.Cwd)
	if err := os.MkdirAll(cwd, 0o755); err != nil {
		http.Error(w, "작업 폴더를 만들 수 없어요: "+err.Error(), 500)
		return
	}
	ctxNote := ""
	if home := expand(q.Home); strings.TrimSpace(q.Home) != "" && home != cwd {
		if !linkCtx(cwd, home) { // 연결이 안 되는 PC: 컨텍스트 자리를 전체 경로로 알려 준다
			wlog("컨텍스트 연결 실패 %s → 전체 경로로 안내", q.Room)
			ctxNote = "\n## 컨텍스트 파일\n이 세션 폴더에는 「" + ctxDirName + "」 폴더가 연결돼 있지 않다. 프로젝트 컨텍스트 파일은 아래 폴더에 있다. 일을 시작하기 전에 이 폴더의 파일 목록을 보고 관련된 파일을 먼저 읽는다.\n- " + ctxDir(home) + "\n"
		}
	}
	if err := syncRefs(cwd, q.Project.Name, q.Project.Memo, ctxNote); err != nil {
		http.Error(w, "브렐 파일을 깔지 못했어요: "+err.Error(), 500)
		return
	}
	if q.Engine == "codex" {
		runCodex(w, r, q, cwd)
		return
	}
	args := []string{"-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--permission-mode", q.Mode}
	// 부서장이 대표님 Chrome(이미 로그인된 탭)을 직접 쓸 수 있게 한다 — 댓글 답글처럼 로그인이 필요한 일
	if !isRemote(r) {
		args = append(args, "--chrome")
	}
	// 기본 사항은 시스템 프롬프트에 붙여서 어떤 방·어떤 일에서도, 대화가 정리된 뒤에도 빠지지 않게 한다
	args = append(args, "--append-system-prompt-file", filepath.Join(cwd, ".brell-messenger", "basics.md"))
	if q.Resume != "" && safeTok(q.Resume) {
		ensureSessionHere(q.Account, cwd, q.Resume)
		args = append(args, "--resume", q.Resume)
	}
	if q.Model != "" && safeTok(q.Model) { // 부서장 설정에서 고른 모델
		args = append(args, "--model", q.Model)
	}
	wlog("시작 %s Claude resume=%v model=%s", q.Room, q.Resume != "", q.Model)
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
	cmd := shellCommand(q.Cmd, args)
	cmd.Dir = cwd
	if d := acctDir(q.Account); d != "" {
		os.MkdirAll(d, 0o755)
		cmd.Env = append(os.Environ(), "CLAUDE_CONFIG_DIR="+d)
	}
	acctName := "1"
	if q.Account == 2 {
		acctName = "2"
	}
	hide(cmd)
	stdin, _ := cmd.StdinPipe()
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	var errBuf strings.Builder
	cmd.Stderr = &limitWriter{b: &errBuf, n: 4000}
	if err := jobStart(cmd); err != nil {
		http.Error(w, "Claude Code를 실행하지 못했어요: "+err.Error(), 500)
		return
	}
	// 입력을 열어 두고, 일하는 중에 대표님이 더 보낸 말은 /api/cli/inject로 이어 넣는다.
	lr := &liveRun{w: stdin, cmd: cmd}
	lr.send(q.Prompt)
	if q.Room != "" {
		rk := runKey(q.Room, q.P)
		liveMu.Lock()
		liveRuns[rk] = lr
		liveMu.Unlock()
		defer func() {
			liveMu.Lock()
			if liveRuns[rk] == lr {
				delete(liveRuns, rk)
			}
			liveMu.Unlock()
		}()
	}
	defer lr.close()
	done := make(chan struct{})
	go func() {
		select {
		case <-r.Context().Done():
			killTree(cmd)
		case <-done:
		}
	}()
	w.Header().Set("Content-Type", "application/x-ndjson; charset=utf-8")
	fl, _ := w.(http.Flusher)
	sc := bufio.NewScanner(stdout)
	sc.Buffer(make([]byte, 1024*1024), 64*1024*1024)
	for sc.Scan() {
		lr.activity(strings.Contains(sc.Text(), `"type":"result"`), strings.HasPrefix(sc.Text(), `{"type":"assistant"`) && strings.Contains(sc.Text(), `"type":"text"`))
		if b := sc.Bytes(); len(b) > 9 && strings.Contains(string(b), `"total_cost_usd"`) {
			recordResult(acctName, q.Room, b)
		}
		if b := sc.Bytes(); strings.Contains(string(b), `"rate_limit_event"`) {
			recordLimit(acctName, b)
		}
		w.Write(sc.Bytes())
		w.Write([]byte("\n"))
		if fl != nil {
			fl.Flush()
		}
	}
	werr := cmd.Wait()
	close(done)
	code := 0
	defer func() { wlog("끝 %s Claude code=%d", q.Room, code) }()
	if werr != nil {
		code = -1
		if ee, ok := werr.(*exec.ExitError); ok {
			code = ee.ExitCode()
		}
	}
	b, _ := json.Marshal(map[string]any{"type": "__exit", "code": code, "err": strings.TrimSpace(errBuf.String())})
	w.Write(b)
	w.Write([]byte("\n"))
	if fl != nil {
		fl.Flush()
	}
}

type limitWriter struct {
	b *strings.Builder
	n int
}

func (l *limitWriter) Write(p []byte) (int, error) {
	if l.b.Len() < l.n {
		l.b.Write(p)
	}
	return len(p), nil
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func handleVersion(w http.ResponseWriter, r *http.Request) {
	var q struct{ Cmd string }
	json.NewDecoder(r.Body).Decode(&q)
	q.Cmd = claudeCmd(q.Cmd)
	cmd := shellCommand(q.Cmd, []string{"--version"})
	hide(cmd)
	out, err := cmd.CombinedOutput()
	json.NewEncoder(w).Encode(map[string]any{"ok": err == nil, "out": strings.TrimSpace(string(out))})
}

var fileTypes = map[string]string{
	".webp": "image/webp", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
	".mp4": "video/mp4", ".webm": "video/webm", ".svg": "image/svg+xml",
	".jsx": "text/plain; charset=utf-8", ".tsx": "text/plain; charset=utf-8", ".js": "text/plain; charset=utf-8",
	".html": "text/plain; charset=utf-8", ".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8",
	".zip": "application/zip", // 부서장이 만든 압축 파일을 채팅창에서 바로 받기
}

// 답장에 나온 파일을 메신저에서 미리 보기. 사용자 폴더 안, 정해진 확장자만.
func handleFile(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Query().Get("p")
	cwd := r.URL.Query().Get("cwd")
	if p == "" {
		http.Error(w, "no path", 400)
		return
	}
	var full string
	isRel := false
	if filepath.IsAbs(filepath.FromSlash(p)) || strings.HasPrefix(p, "~") || (len(p) > 1 && p[1] == ':') {
		full = expand(p)
	} else {
		isRel = true
		full = filepath.Join(expand(cwd), filepath.FromSlash(strings.ReplaceAll(p, "\\", "/")))
	}
	full = filepath.Clean(full)
	h, _ := os.UserHomeDir()
	rel, err := filepath.Rel(h, full)
	if err != nil || strings.HasPrefix(rel, "..") {
		http.Error(w, "outside", 403)
		return
	}
	ct, ok := fileTypes[strings.ToLower(filepath.Ext(full))]
	if !ok {
		http.Error(w, "type", 403)
		return
	}
	st, err := os.Stat(full)
	if err != nil || st.IsDir() {
		// 리셋으로 세션 폴더가 보관 자리로 옮겨졌으면 거기서 찾는다(옛 답의 미리보기·받기가 끊기지 않게)
		if alt := archivedFile(full); alt != "" {
			full = alt
			st, err = os.Stat(full)
		} else if isRel {
			// 이름만(또는 폴더 일부만) 적힌 파일: 그 답의 세션 폴더 안쪽 → 같은 프로젝트의 다른 세션 폴더 → 프로젝트 폴더 순으로 찾는다
			if alt := findLoose(p, cwd, r.URL.Query().Get("home"), r.URL.Query().Get("sess")); alt != "" {
				if rel, e2 := filepath.Rel(h, alt); e2 == nil && !strings.HasPrefix(rel, "..") {
					full = alt
					st, err = os.Stat(full)
				}
			}
		}
	}
	if err != nil || st.IsDir() {
		http.Error(w, "not found", 404)
		return
	}
	// 압축 파일 받기: PC 화면에서는 「다운로드」 폴더에 넣고 탐색기로 보여 준다(나이트메어 안 화면은 내려받기가 안 돼서). 휴대폰·바깥에서는 그냥 내려받는다.
	if ct == "application/zip" {
		if r.URL.Query().Get("save") == "1" && !isRemote(r) {
			dst, err := saveToDownloads(full)
			if err != nil {
				http.Error(w, err.Error(), 500)
				return
			}
			wlog("압축 파일 받기 %s → %s", full, dst)
			revealFile(dst)
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			json.NewEncoder(w).Encode(map[string]any{"ok": true, "path": dst, "size": st.Size()})
			return
		}
		w.Header().Set("Content-Disposition", "attachment; filename*=UTF-8''"+url.PathEscape(filepath.Base(full)))
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-File-Size", strconvI(st.Size()))
	w.Header().Set("X-File-Path", base64.StdEncoding.EncodeToString([]byte(full)))
	if r.Method == "HEAD" {
		return
	}
	f, err := os.Open(full)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	defer f.Close()
	io.Copy(w, f)
}

// 파일을 사용자 「다운로드」 폴더로 복사한다. 같은 이름이 있으면 「이름 (2).zip」처럼 번호를 붙인다(덮어쓰지 않는다).
func saveToDownloads(src string) (string, error) {
	h, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	dir := filepath.Join(h, "Downloads")
	if filepath.Clean(filepath.Dir(src)) == dir {
		return src, nil // 이미 다운로드 폴더에 있다
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	base := filepath.Base(src)
	ext := filepath.Ext(base)
	stem := strings.TrimSuffix(base, ext)
	dst := filepath.Join(dir, base)
	for i := 2; i < 1000; i++ {
		if _, err := os.Stat(dst); err != nil {
			break
		}
		dst = filepath.Join(dir, stem+" ("+strconvI(int64(i))+")"+ext)
	}
	in, err := os.Open(src)
	if err != nil {
		return "", err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return "", err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		os.Remove(dst)
		return "", err
	}
	return dst, out.Close()
}

func strconvI(n int64) string {
	if n == 0 {
		return "0"
	}
	b := []byte{}
	for n > 0 {
		b = append([]byte{byte('0' + n%10)}, b...)
		n /= 10
	}
	return string(b)
}

// 화면 파일 갈아 끼우기: {"path":"index.html","b64":"..."} (덮어쓰기 폴더에 저장)
func handleWebFile(w http.ResponseWriter, r *http.Request) {
	var q struct {
		Path   string `json:"path"`
		B64    string `json:"b64"`
		Append bool   `json:"append"`
		Remove bool   `json:"remove"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 64<<20)).Decode(&q); err != nil {
		http.Error(w, "bad", 400)
		return
	}
	for _, c := range q.Path {
		if !(c == '/' || c == '_' || c == '-' || c == '.' || (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')) {
			http.Error(w, "bad path", 400)
			return
		}
	}
	if q.Path == "" || strings.Contains(q.Path, "..") {
		http.Error(w, "bad path", 400)
		return
	}
	dst := filepath.Join(webDir(), filepath.FromSlash(q.Path))
	if q.Remove {
		os.Remove(dst)
		w.WriteHeader(204)
		return
	}
	b, err := base64.StdEncoding.DecodeString(q.B64)
	if err != nil {
		http.Error(w, "bad b64", 400)
		return
	}
	os.MkdirAll(filepath.Dir(dst), 0o755)
	flag := os.O_CREATE | os.O_WRONLY | os.O_TRUNC
	if q.Append {
		flag = os.O_CREATE | os.O_WRONLY | os.O_APPEND
	}
	f, err := os.OpenFile(dst, flag, 0o644)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	f.Write(b)
	f.Close()
	st, _ := os.Stat(dst)
	json.NewEncoder(w).Encode(map[string]any{"ok": true, "size": st.Size()})
}

func handleOpen(w http.ResponseWriter, r *http.Request) {
	var q struct {
		URL string
		Win bool
	}
	json.NewDecoder(r.Body).Decode(&q)
	if q.Win && strings.HasPrefix(q.URL, "https://claude.ai/chat/") {
		openChatWin(q.URL) // 웹 채팅 캐릭터: 따로 된 창으로
	} else if strings.HasPrefix(q.URL, "claude://") || strings.HasPrefix(q.URL, "https://") {
		openURL(q.URL)
	}
	w.WriteHeader(204)
}

// 나이트메어 안에서 켜질 때(--embedded): 메신저 창을 따로 띄우지 않고, 나이트메어가 켜져 있는 동안 계속 돈다
var embedded = len(os.Args) > 1 && os.Args[1] == "--embedded"

func main() {
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		if l := takeOver(); l != nil {
			ln, err = l, nil
		}
	}
	if err != nil {
		// 이미 켜져 있으면 창만 연다
		if !embedded {
			openApp("http://" + addr + "/")
		}
		return
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/api/file", handleFile)
	mux.HandleFunc("/api/setup", handleSetup)
	mux.HandleFunc("/api/remote", handleRemote)
	mux.HandleFunc("/api/usage", handleUsage)
	mux.HandleFunc("/api/usage/jjam", handleJjam)
	mux.HandleFunc("/api/login2", handleLogin2)
	mux.HandleFunc("/api/webfile", handleWebFile)
	mux.HandleFunc("/api/info", func(w http.ResponseWriter, r *http.Request) {
		_, err := os.Stat(filepath.Join(webDir(), "index.html"))
		json.NewEncoder(w).Encode(map[string]any{"version": version, "webOverride": err == nil, "claude": claudeCmd(""), "claudeFound": claudeFound()})
	})
	mux.HandleFunc("/api/cli", handleCLI)
	mux.HandleFunc("/api/cli/inject", handleInject)
	mux.HandleFunc("/api/cli/stop", handleStop)
	mux.HandleFunc("/api/cli/forget", handleForget)
	mux.HandleFunc("/api/cli/retire", handleRetire)
	mux.HandleFunc("/api/own", handleOwn)
	mux.HandleFunc("/api/chat/pull", handleChatPull)
	mux.HandleFunc("/api/cli/session", handleSessionInfo)
	mux.HandleFunc("/api/version", handleVersion)
	mux.HandleFunc("/api/limits", handleLimits)
	mux.HandleFunc("/api/ctx", handleCtx)
	mux.HandleFunc("/api/basics", handleBasics)
	mux.HandleFunc("/api/attach", handleAttach)
	mux.HandleFunc("/api/cdp", handleCdp)
	mux.HandleFunc("/api/sync/req", handleSyncReq)
	mux.HandleFunc("/api/sync/next", handleSyncNext)
	mux.HandleFunc("/api/sync/done", handleSyncDone)
	mux.HandleFunc("/api/sync/status", handleSyncStatus)
	mux.HandleFunc("/api/sync/install", handleSyncInstall)
	mux.HandleFunc("/api/mon/push", handleMonPush)
	mux.HandleFunc("/api/mon/state", handleMonState)
	mux.HandleFunc("/api/mon/read", handleMonRead)
	mux.HandleFunc("/api/mon/refresh", handleMonRefresh)
	mux.HandleFunc("/api/mon/login", handleMonLogin)
	mux.HandleFunc("/api/mon/reset", handleMonReset)
	mux.HandleFunc("/api/mon/reply", handleMonReply)
	mux.HandleFunc("/api/backup/save", handleBackupSave)
	mux.HandleFunc("/api/backup/load", handleBackupLoad)
	mux.HandleFunc("/api/backup/progress", handleBackupProgress)
	mux.HandleFunc("/api/r2/config", handleR2Config)
	mux.HandleFunc("/api/r2/upload", handleR2Upload)
	go writeExt()
	startMonLoop()
	mux.HandleFunc("/api/open", handleOpen)
	mux.HandleFunc("/api/save", handleSave)
	mux.HandleFunc("/api/load", handleLoad)
	mux.HandleFunc("/api/share", handleShare)
	mux.HandleFunc("/api/update", handleUpdateNow)
	mux.HandleFunc("/api/share/relay", handleShareRelay)
	mux.HandleFunc("/api/share/claim", handleShareClaim)
	mux.HandleFunc("/api/glive", handleGLive)
	mux.HandleFunc("/api/push/", handlePush)   // 휴대폰 전용 알림
	mux.HandleFunc("/api/codex/", handleCodex) // GPT 부서장 (Codex) 설치·로그인
	mux.HandleFunc("/api/ping", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		lastPing, pinged = time.Now(), true
		mu.Unlock()
		w.Header().Set("X-Boot", bootID)    // 메신저가 다시 켜졌는지 화면이 알 수 있게
		w.Header().Set("X-Web", webStamp()) // 화면 파일이 바뀌었는지 (휴대폰이 새 화면을 바로 받게)
		w.WriteHeader(204)
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.Host != addr && r.Host != "localhost:47321" && !isRemote(r) {
			http.Error(w, "forbidden", 403)
			return
		}
		if r.URL.Path == "/" || r.URL.Path == "/index.html" {
			b, _ := readWeb("index.html")
			flag := "window.__LOCAL=1;"
			if isRemote(r) {
				flag += "window.__REMOTE=1;"
			}
			s := strings.Replace(strings.ReplaceAll(string(b), "\r\n", "\n"), "<script>\n{", "<script>"+flag+"</script>\n<script>\n{", 1)
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Cache-Control", "no-store")
			io.WriteString(w, s)
			return
		}
		b, err := readWeb(r.URL.Path)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		ext := strings.ToLower(filepath.Ext(r.URL.Path))
		if ct, ok := map[string]string{".jpg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".md": "text/markdown; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/manifest+json"}[ext]; ok {
			w.Header().Set("Content-Type", ct)
		}
		w.Write(b)
	})
	guard := func(h http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if isRemote(r) {
				if !remoteGate(w, r) {
					return
				}
				h.ServeHTTP(w, r)
				return
			}
			if strings.HasPrefix(r.URL.Path, "/api/") {
				o := r.Header.Get("Origin")
				// 나이트메어 「알림 모아보기」가 채팅수·우마이/챗플 댓글을 읽고 로그인 창을 연다
				if strings.HasPrefix(r.URL.Path, "/api/mon/") && (o == "http://tauri.localhost" || o == "https://tauri.localhost" || o == "tauri://localhost") {
					w.Header().Set("Access-Control-Allow-Origin", o)
					w.Header().Set("Access-Control-Allow-Headers", "content-type")
					if r.Method == "OPTIONS" {
						w.WriteHeader(204)
						return
					}
					h.ServeHTTP(w, r)
					return
				}
				extOK := o == extOrigin && (r.URL.Path == "/api/ctx" || r.URL.Path == "/api/sync/done" || r.URL.Path == "/api/mon/push")
				if r.Host != addr || (r.Method != "GET" && o != "" && o != "http://"+addr && !extOK) {
					http.Error(w, "forbidden", 403)
					return
				}
			}
			h.ServeHTTP(w, r)
		})
	}
	loadRemote()
	go startTunnel()
	retireOldWeb()
	go autoUpdate()
	go keepCopy()
	go http.Serve(ln, guard(mux))
	if !embedded {
		openApp("http://" + addr + "/")
	}
	start := time.Now()
	for {
		time.Sleep(5 * time.Second)
		mu.Lock()
		p, lp, run := pinged, lastPing, running
		mu.Unlock()
		// 창을 닫아도 바로 꺼지지 않게: 10분 동안 창도 작업도 없을 때만 끈다
		if remoteEnabled() || embedded {
			continue // 휴대폰 연결이 켜져 있거나 나이트메어 안이면 계속 켜 둔다
		}
		if run == 0 && ((p && time.Since(lp) > 10*time.Minute) || (!p && time.Since(start) > 10*time.Minute)) {
			return
		}
	}
}

// 그룹·임시 방의 지금 모습. 메신저 화면이 2초마다 올리고, 같은 방 부서장이 일하는 도중 읽는다.
var gLive sync.Map

func handleGLive(w http.ResponseWriter, r *http.Request) {
	g := r.URL.Query().Get("g")
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	if r.Method == http.MethodPost {
		b, _ := io.ReadAll(io.LimitReader(r.Body, 1<<20))
		gLive.Store(g, string(b))
		return
	}
	if v, ok := gLive.Load(g); ok {
		// 불판 간 앞의 대화는 조회에도 내주지 않는다: 방 불판 시각과, 조회하는 사람(m)의 불판 시각 가운데 늦은 것 뒤의 줄만 준다
		var d struct {
			V     int    `json:"v"`
			Head  string `json:"head"`
			St    string `json:"st"`
			Items []struct {
				At int64  `json:"at"`
				L  string `json:"l"`
			} `json:"items"`
			Cut  int64            `json:"cut"`
			Cuts map[string]int64 `json:"cuts"`
		}
		if json.Unmarshal([]byte(v.(string)), &d) != nil || d.V != 1 {
			io.WriteString(w, v.(string)) // 옛 화면이 올린 글
			return
		}
		ct := d.Cut
		if c := d.Cuts[r.URL.Query().Get("m")]; c > ct {
			ct = c
		}
		var sb strings.Builder
		sb.WriteString(d.Head + "\n" + d.St + "\n\n")
		n := 0
		for _, it := range d.Items {
			if it.At > ct {
				sb.WriteString(it.L + "\n")
				n++
			}
		}
		if n == 0 {
			sb.WriteString("(불판을 간 뒤로 이 방에 올라온 말이 아직 없어요.)\n")
		}
		io.WriteString(w, sb.String())
		return
	}
	io.WriteString(w, "아직 이 방에 올라온 진행이 없어요.")
}
