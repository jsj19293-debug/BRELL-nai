package main

import (
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// 리셋: 메신저가 대화 번호를 버릴 때, 그 번호의 옛 대화 기록 파일도 PC에서 지운다.
// (Claude Code: <계정 폴더>/projects/<작업 폴더>/<번호>.jsonl 과 같은 이름의 폴더, GPT(Codex): ~/.codex/sessions/…/rollout-…-<번호>.jsonl)
// 컨텍스트·작업물(작업 폴더의 파일)은 건드리지 않는다. 번호가 정확히 맞는 파일만 지운다.
func sessionFiles(sid string) []string {
	var out []string
	for _, d := range claudeDirs() {
		ms, _ := filepath.Glob(filepath.Join(d, "projects", "*", sid+".jsonl"))
		out = append(out, ms...)
		ds, _ := filepath.Glob(filepath.Join(d, "projects", "*", sid))
		out = append(out, ds...)
		for _, g := range []string{filepath.Join("todos", sid+"*"), filepath.Join("file-history", sid), filepath.Join("session-env", sid), filepath.Join("tasks", sid), filepath.Join("debug", sid+"*")} { // 그 세션 번호로 남는 곁다리 기록
			xs, _ := filepath.Glob(filepath.Join(d, g))
			out = append(out, xs...)
		}
	}
	h, _ := os.UserHomeDir()
	roots := []string{filepath.Join(h, ".codex", "sessions")}
	if c := os.Getenv("CODEX_HOME"); c != "" {
		roots = append(roots, filepath.Join(c, "sessions"))
	}
	for _, root := range roots {
		filepath.WalkDir(root, func(p string, e fs.DirEntry, err error) error {
			if err == nil && !e.IsDir() && strings.HasSuffix(e.Name(), sid+".jsonl") {
				out = append(out, p)
			}
			return nil
		})
	}
	return out
}

func forgetSessions(sids []string) (n int, left []string) {
	for _, sid := range sids {
		if !sidRe.MatchString(sid) {
			continue
		}
		for _, p := range sessionFiles(sid) {
			if os.RemoveAll(p) == nil {
				n++
			} else {
				left = append(left, p)
			}
		}
	}
	return
}

// POST /api/cli/forget {room, sids:[…]} → {ok, removed, left}
func handleForget(w http.ResponseWriter, r *http.Request) {
	var q struct {
		Room string   `json:"room"`
		Sids []string `json:"sids"`
	}
	if r.Method != "POST" || json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&q) != nil || len(q.Sids) > 16 {
		http.Error(w, "bad", 400)
		return
	}
	n, left := forgetSessions(q.Sids)
	if len(left) > 0 { // 방금 멈춘 실행이 아직 파일을 쥐고 있을 수 있다 → 잠깐 뒤 한 번 더
		time.Sleep(2500 * time.Millisecond)
		m, l2 := forgetSessions(q.Sids)
		n, left = n+m, l2
	}
	wlog("리셋 %s 옛 대화 기록 파일 %d개 지움, 못 지움 %d개", q.Room, n, len(left))
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{"ok": len(left) == 0, "removed": n, "left": len(left)})
}

// GET /api/cli/session?sid=… → 그 번호의 대화 기록이 이 PC에 있는지 {found, kind(claude|codex), size, mtime}
// 「세션 불러오기」가 번호를 부서장 자리에 넣기 전에 확인한다.
func handleSessionInfo(w http.ResponseWriter, r *http.Request) {
	sid := strings.TrimSpace(r.URL.Query().Get("sid"))
	out := map[string]any{"found": false}
	if sidRe.MatchString(sid) {
		var size, mt int64
		kind := ""
		for _, p := range sessionFiles(sid) {
			st, err := os.Stat(p)
			if err != nil || st.IsDir() {
				continue
			}
			if st.Size() >= size {
				size, mt = st.Size(), st.ModTime().Unix()
				kind = "claude"
				if strings.Contains(filepath.ToSlash(p), "/sessions/") && strings.Contains(filepath.Base(p), "rollout") {
					kind = "codex"
				}
			}
		}
		if kind != "" {
			out = map[string]any{"found": true, "kind": kind, "size": size, "mtime": mt}
		}
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(out)
}
