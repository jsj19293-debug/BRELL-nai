package main

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Chrome 확장 「브렐 연동」과 일을 주고받는다. 확장은 대표님이 로그인해 둔 Chrome 안에서 claude.ai를 읽고 쓴다.
const extID = "lomemajlfecpcklnchgohaijekafgddp"
const extOrigin = "chrome-extension://" + extID

type syncJob struct {
	ID     int64  `json:"id"`
	Pid    string `json:"pid"`
	Folder string `json:"folder"`
	Name   string `json:"name"`
	Pull   bool   `json:"pull"`
	State  string `json:"state"` // wait, run, done, fail
	Msg    string `json:"msg"`
	At     int64  `json:"at"`
}

var (
	syMu   sync.Mutex
	syJobs = map[int64]*syncJob{}
	syQ    = make(chan int64, 64)
	syLast int64
	syExtV string
	sySeq  = time.Now().Unix() % 100000 * 1000
)

func handleSyncReq(w http.ResponseWriter, r *http.Request) {
	var q syncJob
	if r.Method != "POST" || json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&q) != nil || q.Pid == "" {
		http.Error(w, "bad", 400)
		return
	}
	syMu.Lock()
	sySeq++
	q.ID, q.State, q.At = sySeq, "wait", time.Now().Unix()
	j := q
	syJobs[q.ID] = &j
	syMu.Unlock()
	// 메신저가 직접 맞춘다 (메신저 창의 claude.ai 로그인 사용, Chrome 확장 필요 없음)
	go func(id int64, pid, folder, name string, pull bool) {
		msg, err := claudeSyncRun(pid, folder, name, pull)
		syMu.Lock()
		if jj := syJobs[id]; jj != nil {
			if err != nil {
				jj.State, jj.Msg = "fail", err.Error()
			} else {
				jj.State, jj.Msg = "done", msg
			}
		}
		syMu.Unlock()
	}(q.ID, q.Pid, q.Folder, q.Name, q.Pull)
	json.NewEncoder(w).Encode(map[string]any{"id": q.ID, "ext": true})
}

// 확장이 기다리는 곳 (최대 25초)
func handleSyncNext(w http.ResponseWriter, r *http.Request) {
	syMu.Lock()
	syLast = time.Now().Unix()
	syExtV = r.URL.Query().Get("v")
	syMu.Unlock()
	w.Header().Set("X-Ext-Version", extVersion())
	t := time.NewTimer(25 * time.Second)
	defer t.Stop()
	for {
		select {
		case id := <-syQ:
			syMu.Lock()
			j := syJobs[id]
			old := j != nil && j.Pid == "__mon" && !extAtLeast(r.URL.Query().Get("v"), "1.2.0")
			if old {
				j.State, j.Msg = "fail", "Chrome의 「브렐 연동」이 옛 판이에요. 새로고침해야 알림이 돌아요."
			} else if j != nil {
				j.State = "run"
			}
			syMu.Unlock()
			if j == nil || old {
				continue
			}
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			json.NewEncoder(w).Encode(j)
			return
		case <-t.C:
			w.WriteHeader(204)
			return
		case <-r.Context().Done():
			return
		}
	}
}

func handleSyncDone(w http.ResponseWriter, r *http.Request) {
	var q struct {
		ID  int64  `json:"id"`
		Ok  bool   `json:"ok"`
		Msg string `json:"msg"`
	}
	if json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&q) != nil {
		http.Error(w, "bad", 400)
		return
	}
	syMu.Lock()
	if j := syJobs[q.ID]; j != nil {
		j.State, j.Msg = map[bool]string{true: "done", false: "fail"}[q.Ok], q.Msg
	}
	syMu.Unlock()
	io.WriteString(w, `{"ok":true}`)
}

func handleSyncStatus(w http.ResponseWriter, r *http.Request) {
	id, _ := strconv.ParseInt(r.URL.Query().Get("id"), 10, 64)
	syMu.Lock()
	defer syMu.Unlock()
	out := map[string]any{"ext": true, "extVersion": syExtV, "extDir": extDir()}
	if j := syJobs[id]; j != nil {
		out["job"] = j
	}
	recent := []*syncJob{}
	for _, j := range syJobs {
		recent = append(recent, j)
	}
	sort.Slice(recent, func(a, b int) bool { return recent[a].ID > recent[b].ID })
	if len(recent) > 5 {
		recent = recent[:5]
	}
	out["recent"] = recent
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	json.NewEncoder(w).Encode(out)
}

// 확장 파일을 데이터 폴더에 풀어 둔다 (Chrome에서 「압축해제된 확장 프로그램 로드」로 고르는 폴더)
func extDir() string { return filepath.Join(dataDir(), "chrome-연동") }

func writeExt() {
	d := extDir()
	os.MkdirAll(d, 0o755)
	for _, n := range []string{"manifest.json", "sw.js", "icon-128.png"} {
		if b, err := webFS.ReadFile("web/ext/" + n); err == nil {
			os.WriteFile(filepath.Join(d, n), b, 0o644)
		}
	}
}

// 확장 설치 돕기: 확장 폴더를 탐색기로 열고, Chrome 확장 프로그램 화면을 띄운다.
func handleSyncInstall(w http.ResponseWriter, r *http.Request) {
	writeExt()
	openFolder(extDir())
	openChromeExt()
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	json.NewEncoder(w).Encode(map[string]any{"dir": extDir()})
}

func extVersion() string {
	var m struct {
		Version string `json:"version"`
	}
	b, _ := webFS.ReadFile("web/ext/manifest.json")
	json.Unmarshal(b, &m)
	return m.Version
}

// 확장 판 비교 (1.2.0 이상이어야 🔔 알림 일을 받는다)
func extAtLeast(v, min string) bool {
	a, b := strings.Split(v, "."), strings.Split(min, ".")
	for i := 0; i < 3; i++ {
		x, y := 0, 0
		if i < len(a) {
			x, _ = strconv.Atoi(a[i])
		}
		if i < len(b) {
			y, _ = strconv.Atoi(b[i])
		}
		if x != y {
			return x > y
		}
	}
	return true
}
