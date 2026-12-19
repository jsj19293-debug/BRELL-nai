package main

// 기본 사항: 모든 프로젝트·모든 방·모든 부서장에게 항상 들어가는 메인 규칙.
// 대표님이 「기본 사항」 창에서 고치면 dataDir()/basics.md에 저장되고, 없으면 SKILL.md의 「절대규칙」~「사이트 열기」 앞까지를 쓴다.
// Claude Code 세션에는 --append-system-prompt-file로 넣어서 대화가 길어져 정리(compact)돼도 빠지지 않는다.

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

func basicsFile() string { return filepath.Join(dataDir(), "basics.md") }

func defaultBasics() string {
	// 새 PC 기본값: 대표님이 정리한 기본 사항(refs/basics-default.md)을 먼저 쓴다.
	if d, err := webFS.ReadFile("web/refs/basics-default.md"); err == nil && strings.TrimSpace(string(d)) != "" {
		return strings.TrimSpace(string(d))
	}
	b, _ := webFS.ReadFile("web/refs/SKILL.md")
	s := string(b)
	a := strings.Index(s, "## 절대규칙")
	if a < 0 {
		return ""
	}
	e := strings.Index(s[a:], "## 사이트 열기")
	if e < 0 {
		return strings.TrimSpace(s[a:])
	}
	return strings.TrimSpace(s[a : a+e])
}

func basicsText() (string, bool) {
	if b, err := os.ReadFile(basicsFile()); err == nil && strings.TrimSpace(string(b)) != "" {
		return string(b), true
	}
	return defaultBasics(), false
}

func handleBasics(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost {
		var q struct {
			Text  string `json:"text"`
			Reset bool   `json:"reset"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&q); err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		if q.Reset || strings.TrimSpace(q.Text) == "" {
			os.Remove(basicsFile())
		} else if err := os.WriteFile(basicsFile(), []byte(q.Text), 0o644); err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
	}
	t, c := basicsText()
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	json.NewEncoder(w).Encode(map[string]any{"text": t, "custom": c})
}
