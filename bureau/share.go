package main

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"
)

// ---------- PC·휴대폰 화면 맞추기 ----------
// - 저장할 때마다 번호(rev)를 올린다. 화면은 몇 초마다 /api/share 로 번호를 보고, 바뀌었으면 다시 읽어 방별로 합친다.
// - 저장할 때 화면이 알던 번호(X-Base-Rev)가 지금 번호와 다르면 덮어쓰지 않고 409 → 화면이 먼저 합친 뒤 다시 저장한다.
// - 답을 쓰는 중인 글(live)은 저장하지 않고 여기서만 잠깐 들고 있다가 다른 화면에 보여 준다.
// - 휴대폰에서 보낸 말(relay)은 PC 메신저 화면이 켜져 있으면 PC 화면이 받아서 처리한다(같은 세션·같은 대화).

var (
	shMu     sync.Mutex
	shRev    = time.Now().UnixMilli()
	shLive   = map[string]shLiveEnt{} // 화면 id → 그 화면이 답을 쓰는 중인 방들
	shPCSeen time.Time
	shRelay  []json.RawMessage
)

type shLiveEnt struct {
	Rooms json.RawMessage
	At    time.Time
}

func dataPath() string { return filepath.Join(dataDir(), "data.json") }

func handleSave(w http.ResponseWriter, r *http.Request) {
	b, err := io.ReadAll(io.LimitReader(r.Body, 64<<20))
	if err != nil || !json.Valid(b) {
		http.Error(w, "bad", 400)
		return
	}
	shMu.Lock()
	defer shMu.Unlock()
	if base := r.Header.Get("X-Base-Rev"); base != "" && base != strconv.FormatInt(shRev, 10) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(409)
		json.NewEncoder(w).Encode(map[string]any{"rev": shRev})
		return
	}
	p := dataPath()
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	os.Rename(tmp, p)
	shRev++
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{"rev": shRev})
}

func handleLoad(w http.ResponseWriter, r *http.Request) {
	shMu.Lock()
	b, err := os.ReadFile(dataPath())
	rev := shRev
	shMu.Unlock()
	if err != nil {
		b = []byte("{}")
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Rev", strconv.FormatInt(rev, 10))
	w.Header().Set("Cache-Control", "no-store")
	w.Write(b)
}

// GET /api/share?c=화면id → {rev, pc, live:{화면id:{방id:{...}}}, relay:[...]}
// POST /api/share {c, rooms} → 이 화면이 답을 쓰는 중인 방들
func handleShare(w http.ResponseWriter, r *http.Request) {
	remote := isRemote(r)
	if r.Method == "POST" {
		var q struct {
			C     string          `json:"c"`
			Rooms json.RawMessage `json:"rooms"`
		}
		if json.NewDecoder(io.LimitReader(r.Body, 8<<20)).Decode(&q) != nil || q.C == "" {
			http.Error(w, "bad", 400)
			return
		}
		shMu.Lock()
		if len(q.Rooms) == 0 || string(q.Rooms) == "{}" || string(q.Rooms) == "null" {
			delete(shLive, q.C)
		} else {
			shLive[q.C] = shLiveEnt{q.Rooms, time.Now()}
		}
		shMu.Unlock()
		w.WriteHeader(204)
		return
	}
	c := r.URL.Query().Get("c")
	shMu.Lock()
	if !remote {
		shPCSeen = time.Now()
	}
	live := map[string]json.RawMessage{}
	for id, e := range shLive {
		if time.Since(e.At) > 10*time.Second {
			delete(shLive, id)
			continue
		}
		if id != c {
			live[id] = e.Rooms
		}
	}
	out := map[string]any{"rev": shRev, "pc": time.Since(shPCSeen) < 10*time.Second, "live": live}
	shMu.Unlock()
	out["runs"] = runningRooms()
	shMu.Lock()
	if !remote && len(shRelay) > 0 {
		out["relay"] = shRelay
		shRelay = nil
	}
	shMu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(out)
}

// POST /api/share/relay {room, p, text, att} — 휴대폰에서 보낸 말. PC 화면이 다음 확인 때 가져가 처리한다.
func handleShareRelay(w http.ResponseWriter, r *http.Request) {
	b, err := io.ReadAll(io.LimitReader(r.Body, 8<<20))
	if r.Method != "POST" || err != nil || !json.Valid(b) {
		http.Error(w, "bad", 400)
		return
	}
	shMu.Lock()
	defer shMu.Unlock()
	if time.Since(shPCSeen) > 10*time.Second {
		http.Error(w, "PC 메신저 화면이 꺼져 있어요", 409)
		return
	}
	shRelay = append(shRelay, b)
	w.WriteHeader(204)
}

// POST /api/share/claim {room, at} — 메신저가 다시 켜진 뒤 끊긴 일 이어 가기를 한 화면만 하게 한다.
// 그 방 일이 지금 돌고 있거나(다른 화면이 이미 이어 감), 같은 일(room+at)을 이미 누가 가져갔으면 거절.
var shClaimed = map[string]bool{}

func handleShareClaim(w http.ResponseWriter, r *http.Request) {
	var q struct {
		P    string `json:"p"`
		Room string `json:"room"`
		At   int64  `json:"at"`
	}
	if r.Method != "POST" || json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&q) != nil || q.Room == "" {
		http.Error(w, "bad", 400)
		return
	}
	// 3.14.53에서 실행 목록의 열쇠를 「방|프로젝트」로 바꾸고 여기는 방 이름만 보던 채로 둬서, 이미 도는 일을 또 이어 보냈다(거절 말풍선). 같은 열쇠로 본다.
	rk := runKey(q.Room, q.P)
	liveMu.Lock()
	busyRun := liveRuns[rk] != nil
	liveMu.Unlock()
	codexMu.Lock()
	if codexRuns[rk] != nil {
		busyRun = true
	}
	codexMu.Unlock()
	if busyRun {
		wlog("이어가기 건너뜀 %s 이미 도는 중", rk)
	}
	shMu.Lock()
	k := q.Room + "|" + strconv.FormatInt(q.At, 10)
	ok := !busyRun && !shClaimed[k]
	if ok {
		shClaimed[k] = true
	}
	shMu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]bool{"ok": ok})
}
