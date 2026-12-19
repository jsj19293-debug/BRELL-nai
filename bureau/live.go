package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"sync"
	"time"
)

// 부서장이 일하는 동안 들어온 말을 같은 Claude Code 실행에 이어 넣는다 (Claude 앱의 「이어 보내기」처럼).
type liveRun struct {
	mu     sync.Mutex
	w      io.WriteCloser
	cmd    *exec.Cmd // 멈추기: 다른 화면에서 눌러도 이 실행을 끈다
	closed bool
	broken bool        // 입력 쓰기가 실패했다(실행이 죽음)
	out    chan []byte // 입력에 쓸 줄 (pump가 차례로 쓴다)
	t      *time.Timer
	sent   int       // 넣은 대표님 말 수
	ans    bool      // 긴급으로 끊고 대표님 말에 답하는 중 (이 답은 다음 긴급이 와도 끊지 않는다)
	ansAt  time.Time // 끊은 시각
	done   int       // 끝난 차례(result) 수
}

var (
	liveMu   sync.Mutex
	liveRuns = map[string]*liveRun{}
)

// 입력(stdin) 쓰기는 따로 도는 한 줄(pump)이 한다. 넣기·끊기·답 읽기가 쓰기를 기다리지 않게.
// (3.14.54까지: 자물쇠를 쥔 채 파이프에 직접 썼다. Claude가 그 순간 입력을 안 읽으면 쓰기가 멈추고,
//
//	답을 읽는 쪽(activity)도 같은 자물쇠를 기다려 출력이 막혀서 서로 영영 기다렸다 → 불러도 답이 없고,
//	넣은 말은 실행이 죽는 순간에야 한꺼번에 「결과=false」로 찍혔다: 12/19 12:21:19 김나희 8건)
func (l *liveRun) push(b []byte) bool { // l.mu를 쥔 채 부른다. 기다리지 않는다
	if l.closed {
		return false
	}
	if l.out == nil {
		l.out = make(chan []byte, 512)
		go func(out chan []byte, w io.WriteCloser) {
			bad := false
			for b := range out {
				if bad {
					continue
				}
				if _, err := w.Write(b); err != nil {
					bad = true
					l.mu.Lock()
					l.broken = true
					l.mu.Unlock()
				}
			}
			w.Close()
		}(l.out, l.w)
	}
	select {
	case l.out <- b:
		return true
	default:
		return false // 밀린 말이 너무 많다
	}
}

func (l *liveRun) send(text string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.closed || l.broken {
		return false
	}
	if l.t != nil {
		l.t.Stop()
		l.t = nil
	}
	b, _ := json.Marshal(map[string]any{"type": "user", "message": map[string]any{"role": "user", "content": []map[string]string{{"type": "text", "text": text}}}})
	if !l.push(append(b, '\n')) {
		return false
	}
	l.sent++
	return true
}

// 대표님 말이 들어오면 지금 하던 차례를 멈춘다 (Agent SDK의 interrupt와 같은 control_request). 멈춘 뒤 바로 대표님 말을 읽는다.
func (l *liveRun) interrupt() {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.closed || l.broken || (l.ans && time.Since(l.ansAt) < 2*time.Minute) {
		return // 이미 대표님 말에 답하는 중이면 그 답을 또 끊지 않는다. 연달아 부르면 답이 한 줄도 못 나오던 문제(12/19 05:08 문하린)
	}
	l.ans, l.ansAt = true, time.Now()
	b, _ := json.Marshal(map[string]any{"type": "control_request", "request_id": "req_int_" + strconv.FormatInt(time.Now().UnixNano(), 36), "request": map[string]any{"subtype": "interrupt"}})
	l.push(append(b, '\n'))
}

func (l *liveRun) close() {
	l.mu.Lock()
	defer l.mu.Unlock()
	if !l.closed {
		l.closed = true
		if l.out != nil {
			close(l.out) // 밀린 말을 다 쓴 뒤 pump가 입력을 닫는다
		} else {
			l.w.Close()
		}
	}
}

// 답이 하나 끝나면(result) 잠깐 기다렸다가 더 들어온 말이 없으면 입력을 닫아 끝낸다.
// text: 부서장 답 글이 한 덩이 나왔다 → 끊고 넣은 대표님 말에 답이 나온 것이므로 다음 긴급은 다시 끊을 수 있다.
func (l *liveRun) activity(result, text bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.t != nil {
		l.t.Stop()
		l.t = nil
	}
	if l.ans && (result || text) && time.Since(l.ansAt) > 1500*time.Millisecond {
		l.ans = false
	}
	if result && !l.closed {
		l.done++
		// 아직 답하지 않은 말이 남아 있으면(멈춘 직후 넣은 대표님 말 등) 입력을 바로 닫지 않는다 → 그 말이 버려지지 않게
		wait := 3 * time.Second
		if l.done < l.sent {
			wait = 45 * time.Second
		}
		l.t = time.AfterFunc(wait, l.close)
	}
}

// 멈추기: 그 부서장의 실행(Claude·GPT)과 그 아래에서 돌던 프로세스까지 끈다. 어느 화면에서 눌러도 된다.
// 실행은 「부서장|프로젝트」로 구별한다. 다른 프로젝트에서 보낸 말이 이 프로젝트 실행에 섞여 들어가지 않게.
func runKey(room, p string) string {
	if p == "" {
		return room
	}
	return room + "|" + p
}

func handleStop(w http.ResponseWriter, r *http.Request) {
	var q struct {
		Room string `json:"room"`
		P    string `json:"p"`
	}
	if r.Method != "POST" || json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&q) != nil || q.Room == "" {
		http.Error(w, "bad", 400)
		return
	}
	rk := runKey(q.Room, q.P)
	n := 0
	liveMu.Lock()
	lr := liveRuns[rk]
	liveMu.Unlock()
	if lr != nil && lr.cmd != nil {
		lr.close()
		killTree(lr.cmd)
		n++
	}
	codexMu.Lock()
	c := codexRuns[rk]
	codexMu.Unlock()
	if c != nil {
		c.mu.Lock()
		c.closed, c.q = true, nil
		cmd := c.cmd
		c.mu.Unlock()
		if cmd != nil {
			killTree(cmd)
		}
		n++
	}
	wlog("멈추기 %s 끈 실행=%d", q.Room, n)
	w.Header().Set("Content-Type", "application/json")
	fmt.Fprintf(w, `{"ok":true,"stopped":%d}`, n)
}

func handleInject(w http.ResponseWriter, r *http.Request) {
	var q struct {
		Room   string `json:"room"`
		Text   string `json:"text"`
		Urgent bool   `json:"urgent"`
		P      string `json:"p"`
	}
	if r.Method != "POST" || json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&q) != nil || q.Room == "" || q.Text == "" {
		http.Error(w, "bad", 400)
		return
	}
	head := []rune(q.Text)
	if len(head) > 40 {
		head = head[:40]
	}
	rk := runKey(q.Room, q.P)
	if handled, ok := codexInject(rk, q.Text, q.Urgent); handled { // GPT 부서장
		wlog("넣기 %s GPT 긴급=%v 결과=%v · %s", q.Room, q.Urgent, ok, string(head))
		if !ok {
			http.Error(w, "지금 일하는 중이 아니에요", 409)
			return
		}
		io.WriteString(w, `{"ok":true}`)
		return
	}
	liveMu.Lock()
	lr := liveRuns[rk]
	liveMu.Unlock()
	if lr != nil && q.Urgent {
		lr.interrupt()
	}
	ok := lr != nil && lr.send(q.Text)
	wlog("넣기 %s Claude 긴급=%v 실행중=%v 결과=%v · %s", q.Room, q.Urgent, lr != nil, ok, string(head))
	if !ok {
		http.Error(w, "지금 일하는 중이 아니에요", 409)
		return
	}
	io.WriteString(w, `{"ok":true}`)
}

// 같은 대화(세션)를 두 실행이 동시에 잡지 않게 한다. 같은 부서장이라도 다른 프로젝트(다른 세션)·새 세션이면 막지 않는다.
// (3.14.43~3.14.50은 부서장 이름만 보고 막아서, 다른 프로젝트에서 일하는 중이면 새 프로젝트에서 409로 거절됐다)
var (
	sessMu   sync.Mutex
	sessBusy = map[string]int{}
)

func sessTake(resume string) (ok bool, release func()) {
	release = func() {}
	if resume == "" {
		return true, release
	}
	for i := 0; i < 20; i++ {
		sessMu.Lock()
		if sessBusy[resume] == 0 {
			sessBusy[resume]++
			sessMu.Unlock()
			return true, func() { sessMu.Lock(); sessBusy[resume]--; sessMu.Unlock() }
		}
		sessMu.Unlock()
		time.Sleep(500 * time.Millisecond)
	}
	return false, release
}

// 지금 이 PC에서 실제로 돌고 있는 부서장 (화면의 「작업 중」 표시가 실제와 어긋나지 않게)
func runningRooms() []string {
	out := []string{}
	liveMu.Lock()
	for k := range liveRuns {
		out = append(out, k)
	}
	liveMu.Unlock()
	codexMu.Lock()
	for k := range codexRuns {
		out = append(out, k)
	}
	codexMu.Unlock()
	return out
}

// 메신저 기록: 부서장에게 말이 실제로 들어갔는지(이어 넣기·긴급·실패) 남긴다. 원인 확인용, 1MB 넘으면 새로 쓴다.
var wlogMu sync.Mutex

func wlog(format string, a ...any) {
	wlogMu.Lock()
	defer wlogMu.Unlock()
	p := filepath.Join(dataDir(), "work.log")
	if st, err := os.Stat(p); err == nil && st.Size() > 1<<20 {
		os.Rename(p, p+".old")
	}
	f, err := os.OpenFile(p, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	defer f.Close()
	fmt.Fprintf(f, time.Now().Format("01-02 15:04:05 ")+format+"\n", a...)
}
