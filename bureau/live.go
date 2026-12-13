package main

import (
	"encoding/json"
	"io"
	"net/http"
	"sync"
	"time"
)

// 부서장이 일하는 동안 들어온 말을 같은 Claude Code 실행에 이어 넣는다 (Claude 앱의 「이어 보내기」처럼).
type liveRun struct {
	mu     sync.Mutex
	w      io.WriteCloser
	closed bool
	t      *time.Timer
}

var (
	liveMu   sync.Mutex
	liveRuns = map[string]*liveRun{}
)

func (l *liveRun) send(text string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.closed {
		return false
	}
	if l.t != nil {
		l.t.Stop()
		l.t = nil
	}
	b, _ := json.Marshal(map[string]any{"type": "user", "message": map[string]any{"role": "user", "content": []map[string]string{{"type": "text", "text": text}}}})
	if _, err := l.w.Write(append(b, '\n')); err != nil {
		return false
	}
	return true
}

func (l *liveRun) close() {
	l.mu.Lock()
	defer l.mu.Unlock()
	if !l.closed {
		l.closed = true
		l.w.Close()
	}
}

// 답이 하나 끝나면(result) 잠깐 기다렸다가 더 들어온 말이 없으면 입력을 닫아 끝낸다.
func (l *liveRun) activity(result bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.t != nil {
		l.t.Stop()
		l.t = nil
	}
	if result && !l.closed {
		l.t = time.AfterFunc(3*time.Second, l.close)
	}
}

func handleInject(w http.ResponseWriter, r *http.Request) {
	var q struct {
		Room string `json:"room"`
		Text string `json:"text"`
	}
	if r.Method != "POST" || json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&q) != nil || q.Room == "" || q.Text == "" {
		http.Error(w, "bad", 400)
		return
	}
	liveMu.Lock()
	lr := liveRuns[q.Room]
	liveMu.Unlock()
	if lr == nil || !lr.send(q.Text) {
		http.Error(w, "지금 일하는 중이 아니에요", 409)
		return
	}
	io.WriteString(w, `{"ok":true}`)
}
