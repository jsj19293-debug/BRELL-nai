package main

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"
)

// 🔔 알림: 「브렐 연동」 확장이 5분마다 사이트 5곳(에덴·우마이·루나톡·챗플·젠잇)에서 읽어 온
// 작품별 채팅수와 댓글을 받아 두고, 하루 증가량과 새 댓글을 계산한다. Claude는 거치지 않는다.

type monWork struct {
	Plat   string           `json:"plat"`
	ID     string           `json:"id"`
	Title  string           `json:"title"`
	URL    string           `json:"url"`
	Approx bool             `json:"approx,omitempty"` // 사이트가 71.6K처럼 반올림해 보여 주는 곳
	Days   map[string]int64 `json:"days"`             // 날짜별 마지막 값
	First  map[string]int64 `json:"first"`            // 날짜별 처음 값
	At     int64            `json:"at"`
}

type monCmt struct {
	Key    string `json:"key"`
	Plat   string `json:"plat"`
	Work   string `json:"work"`
	WorkID string `json:"workId,omitempty"`
	Author string `json:"author"`
	Text   string `json:"text"`
	Time   string `json:"time"`
	URL    string `json:"url"`
	Seen   int64  `json:"seen"`
	Read   bool   `json:"read"`
}

type monData struct {
	Works map[string]*monWork `json:"works"`
	Cmts  []*monCmt           `json:"cmts"`
	Init  map[string]bool     `json:"init"`
	Last  map[string]int64    `json:"last"`
	Err   map[string]string   `json:"err"`
}

var (
	monMu sync.Mutex
	mon   *monData
)

func monPath() string { return filepath.Join(dataDir(), "mon.json") }

func monLoad() *monData {
	if mon != nil {
		return mon
	}
	mon = &monData{}
	if b, err := os.ReadFile(monPath()); err == nil {
		json.Unmarshal(b, mon)
	}
	if mon.Works == nil {
		mon.Works = map[string]*monWork{}
	}
	if mon.Init == nil {
		mon.Init = map[string]bool{}
	}
	if mon.Last == nil {
		mon.Last = map[string]int64{}
	}
	if mon.Err == nil {
		mon.Err = map[string]string{}
	}
	return mon
}

func monSave() {
	b, _ := json.Marshal(mon)
	tmp := monPath() + ".tmp"
	if os.WriteFile(tmp, b, 0644) == nil {
		os.Rename(tmp, monPath())
	}
}

func kst() *time.Location       { return time.FixedZone("KST", 9*3600) }
func monDay(t time.Time) string { return t.In(kst()).Format("2006-01-02") }

type monWorkIn struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	URL    string `json:"url"`
	Chats  int64  `json:"chats"`
	Approx bool   `json:"approx"`
}

// 확장(옛 방식)이 사이트 하나를 읽고 보낸다
func handleMonPush(w http.ResponseWriter, r *http.Request) {
	var q struct {
		Plat  string      `json:"plat"`
		Err   string      `json:"err"`
		Works []monWorkIn `json:"works"`
		Cmts  []monCmt    `json:"cmts"`
	}
	if r.Method != "POST" || json.NewDecoder(io.LimitReader(r.Body, 8<<20)).Decode(&q) != nil || q.Plat == "" {
		http.Error(w, "bad", 400)
		return
	}
	n := monApply(q.Plat, q.Works, q.Cmts, q.Err)
	json.NewEncoder(w).Encode(map[string]any{"ok": true, "new": n})
}

// 사이트 하나에서 읽은 결과를 기록한다. 새 댓글 수를 돌려준다.
func monApply(plat string, works []monWorkIn, cmts []monCmt, errMsg string) int {
	monMu.Lock()
	defer monMu.Unlock()
	d := monLoad()
	now := time.Now()
	today := monDay(now)
	d.Last[plat] = now.Unix()
	d.Err[plat] = errMsg
	for _, x := range works {
		if x.ID == "" || x.Chats <= 0 {
			continue
		}
		k := plat + ":" + x.ID
		mw := d.Works[k]
		if mw == nil {
			mw = &monWork{Plat: plat, ID: x.ID, Days: map[string]int64{}, First: map[string]int64{}}
			d.Works[k] = mw
		}
		mw.Title, mw.URL, mw.Approx, mw.At = x.Title, x.URL, x.Approx, now.Unix()
		if _, ok := mw.First[today]; !ok {
			mw.First[today] = x.Chats
		}
		mw.Days[today] = x.Chats
		for day := range mw.Days {
			if t, err := time.Parse("2006-01-02", day); err == nil && now.Sub(t) > 60*24*time.Hour {
				delete(mw.Days, day)
				delete(mw.First, day)
			}
		}
	}
	seen := map[string]bool{}
	for _, c := range d.Cmts {
		seen[c.Key] = true
	}
	first := !d.Init[plat] // 처음 읽은 사이트는 지금 있는 댓글을 「이미 본 것」으로 둔다
	added := 0
	for i := len(cmts) - 1; i >= 0; i-- {
		c := cmts[i]
		if c.Key == "" || seen[c.Key] {
			continue
		}
		seen[c.Key] = true
		c.Plat, c.Seen, c.Read = plat, now.Unix(), first
		cc := c
		d.Cmts = append(d.Cmts, &cc)
		if !first {
			added++
		}
	}
	if len(works) > 0 || len(cmts) > 0 {
		d.Init[plat] = true
	}
	if len(d.Cmts) > 1500 {
		d.Cmts = d.Cmts[len(d.Cmts)-1500:]
	}
	monSave()
	return added
}

type monRow struct {
	Plat   string `json:"plat"`
	ID     string `json:"id"`
	Title  string `json:"title"`
	URL    string `json:"url"`
	Approx bool   `json:"approx,omitempty"`
	Now    int64  `json:"now"`
	Today  *int64 `json:"today"` // 어제 마지막 값과 비교한 오늘 증가 (어제 기록이 없으면 오늘 처음 잰 값과 비교)
	Since  string `json:"since,omitempty"`
	Yday   *int64 `json:"yday"` // 어제 하루 증가
	Week   *int64 `json:"week"` // 7일 전 대비
}

func handleMonState(w http.ResponseWriter, r *http.Request) {
	monMu.Lock()
	defer monMu.Unlock()
	d := monLoad()
	now := time.Now()
	day := func(n int) string { return monDay(now.AddDate(0, 0, -n)) }
	rows := []monRow{}
	for _, mw := range d.Works {
		cur, ok := mw.Days[day(0)]
		if !ok {
			continue
		}
		row := monRow{Plat: mw.Plat, ID: mw.ID, Title: mw.Title, URL: mw.URL, Approx: mw.Approx, Now: cur}
		if y, ok := mw.Days[day(1)]; ok {
			v := cur - y
			row.Today = &v
			if y2, ok := mw.Days[day(2)]; ok {
				v2 := y - y2
				row.Yday = &v2
			}
		} else if f, ok := mw.First[day(0)]; ok {
			v := cur - f
			row.Today = &v
			row.Since = "오늘 처음 잰 뒤"
		}
		if w7, ok := mw.Days[day(7)]; ok {
			v := cur - w7
			row.Week = &v
		}
		rows = append(rows, row)
	}
	sort.Slice(rows, func(a, b int) bool {
		if rows[a].Plat != rows[b].Plat {
			return rows[a].Plat < rows[b].Plat
		}
		return rows[a].Now > rows[b].Now
	})
	cm := []*monCmt{}
	unread := 0
	for i := len(d.Cmts) - 1; i >= 0 && len(cm) < 300; i-- {
		cm = append(cm, d.Cmts[i])
	}
	for _, c := range d.Cmts {
		if !c.Read {
			unread++
		}
	}
	running, login := monStatus()
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	json.NewEncoder(w).Encode(map[string]any{"rows": rows, "cmts": cm, "unread": unread, "last": d.Last, "err": d.Err, "ext": true, "running": running, "login": login, "day": day(0)})
}

func handleMonRead(w http.ResponseWriter, r *http.Request) {
	var q struct {
		All  bool     `json:"all"`
		Keys []string `json:"keys"`
	}
	if r.Method != "POST" || json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&q) != nil {
		http.Error(w, "bad", 400)
		return
	}
	monMu.Lock()
	defer monMu.Unlock()
	d := monLoad()
	ks := map[string]bool{}
	for _, k := range q.Keys {
		ks[k] = true
	}
	for _, c := range d.Cmts {
		if q.All || ks[c.Key] {
			c.Read = true
		}
	}
	monSave()
	io.WriteString(w, `{"ok":true}`)
}

// 메신저에서 「지금 확인」을 누르면 메신저가 바로 읽는다
func handleMonRefresh(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		http.Error(w, "bad", 400)
		return
	}
	monRunMu.Lock()
	monForce = true
	monRunMu.Unlock()
	go monRun()
	json.NewEncoder(w).Encode(map[string]any{"ok": true, "ext": true})
}

// 🔔 전체 리셋: 쌓인 댓글 기록과 채팅수 기록을 비운다 (다음 확인부터 새로 쌓는다)
func handleMonReset(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		http.Error(w, "bad", 400)
		return
	}
	monMu.Lock()
	defer monMu.Unlock()
	mon = &monData{Works: map[string]*monWork{}, Init: map[string]bool{}, Last: map[string]int64{}, Err: map[string]string{}}
	monSave()
	io.WriteString(w, `{"ok":true}`)
}
