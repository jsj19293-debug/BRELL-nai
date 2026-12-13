package main

import (
	"bufio"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// 요금제 한도(%) — Claude Code가 답할 때마다 내보내는 rate_limit_event를 그대로 기록한다.
// 로그인 토큰은 읽지 않는다.
type limitWin struct {
	Util     float64 `json:"util"`
	ResetsAt int64   `json:"resetsAt"`
	Status   string  `json:"status"`
}
type limitAcct struct {
	At      int64               `json:"at"`
	Windows map[string]limitWin `json:"windows"`
	Status  string              `json:"status"`
	Err     string              `json:"err,omitempty"`
}

var limMu sync.Mutex

func limitsPath() string { return filepath.Join(dataDir(), "limits.json") }

func loadLimits() map[string]*limitAcct {
	m := map[string]*limitAcct{}
	if b, err := os.ReadFile(limitsPath()); err == nil {
		json.Unmarshal(b, &m)
	}
	return m
}

func recordLimit(acct string, line []byte) {
	var ev struct {
		Type string `json:"type"`
		Info struct {
			Status   string  `json:"status"`
			ResetsAt int64   `json:"resetsAt"`
			Type     string  `json:"rateLimitType"`
			Util     float64 `json:"utilization"`
			Windows  map[string]struct {
				Util     float64 `json:"utilization"`
				ResetsAt int64   `json:"resetsAt"`
				Status   string  `json:"status"`
			} `json:"unifiedWindows"`
		} `json:"rate_limit_info"`
	}
	if json.Unmarshal(line, &ev) != nil || ev.Type != "rate_limit_event" {
		return
	}
	limMu.Lock()
	defer limMu.Unlock()
	m := loadLimits()
	a := m[acct]
	if a == nil {
		a = &limitAcct{Windows: map[string]limitWin{}}
		m[acct] = a
	}
	if a.Windows == nil {
		a.Windows = map[string]limitWin{}
	}
	a.At, a.Status, a.Err = time.Now().Unix(), ev.Info.Status, ""
	for k, w := range ev.Info.Windows {
		a.Windows[k] = limitWin{w.Util, w.ResetsAt, w.Status}
	}
	if ev.Info.Type != "" && len(ev.Info.Windows) == 0 && ev.Info.ResetsAt > 0 {
		old := a.Windows[ev.Info.Type]
		u := ev.Info.Util
		if u == 0 {
			u = old.Util
		}
		a.Windows[ev.Info.Type] = limitWin{u, ev.Info.ResetsAt, ev.Info.Status}
	}
	// 지난 창(초기화 시각이 지난 것)은 지운다
	for k, w := range a.Windows {
		if w.ResetsAt > 0 && w.ResetsAt < time.Now().Unix() {
			delete(a.Windows, k)
		}
	}
	b, _ := json.MarshalIndent(m, "", " ")
	os.WriteFile(limitsPath(), b, 0o600)
}

// GET /api/limits            → 저장된 값
// GET /api/limits?fresh=1&acct=1|2 → 아주 짧은 질문(haiku) 하나로 지금 값을 다시 받아 옴
func handleLimits(w http.ResponseWriter, r *http.Request) {
	if r.URL.Query().Get("fresh") == "1" {
		acct := 1
		if r.URL.Query().Get("acct") == "2" {
			acct = 2
		}
		refreshLimit(acct)
	}
	limMu.Lock()
	m := loadLimits()
	limMu.Unlock()
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	json.NewEncoder(w).Encode(map[string]any{"now": time.Now().Unix(), "accounts": m})
}

func refreshLimit(acct int) {
	name := "1"
	if acct == 2 {
		name = "2"
	}
	cmd := shellCommand(claudeCmd(""), []string{"-p", "--model", "haiku", "--output-format", "stream-json", "--verbose", "--max-turns", "1"})
	if d := acctDir(acct); d != "" {
		os.MkdirAll(d, 0o755)
		cmd.Env = append(os.Environ(), "CLAUDE_CONFIG_DIR="+d)
	}
	h, _ := os.UserHomeDir()
	cmd.Dir = h
	hide(cmd)
	stdin, _ := cmd.StdinPipe()
	out, err := cmd.StdoutPipe()
	var eb strings.Builder
	cmd.Stderr = &limitWriter{b: &eb, n: 2000}
	if err != nil || cmd.Start() != nil {
		setLimitErr(name, "Claude Code를 실행하지 못했어요")
		return
	}
	go func() { stdin.Write([]byte("ok 두 글자만 답해")); stdin.Close() }()
	t := time.AfterFunc(90*time.Second, func() { killTree(cmd) })
	got := false
	sc := bufio.NewScanner(out)
	sc.Buffer(make([]byte, 1024*1024), 16*1024*1024)
	all := ""
	for sc.Scan() {
		b := sc.Bytes()
		if strings.Contains(string(b), `"type":"result"`) {
			var rs struct {
				Result string `json:"result"`
			}
			if json.Unmarshal(b, &rs) == nil && rs.Result != "" {
				all = rs.Result
			}
		}
		if strings.Contains(string(b), `"rate_limit_event"`) {
			recordLimit(name, b)
			got = true
		}

	}
	cmd.Wait()
	t.Stop()
	if !got {
		msg := strings.TrimSpace(all + " " + eb.String())
		if strings.Contains(strings.ToLower(msg), "login") || strings.Contains(msg, "/login") || strings.Contains(msg, "authenticat") {
			msg = "로그인 안 됨"
		} else if len(msg) > 200 {
			msg = msg[:200]
		}
		if msg == "" {
			msg = "한도 정보가 오지 않았어요"
		}
		setLimitErr(name, msg)
	}
}

func setLimitErr(acct, msg string) {
	limMu.Lock()
	defer limMu.Unlock()
	m := loadLimits()
	a := m[acct]
	if a == nil {
		a = &limitAcct{Windows: map[string]limitWin{}}
		m[acct] = a
	}
	a.Err, a.At = strings.ToValidUTF8(msg, "\uFFFD"), time.Now().Unix()
	b, _ := json.MarshalIndent(m, "", " ")
	os.WriteFile(limitsPath(), b, 0o600)
}
