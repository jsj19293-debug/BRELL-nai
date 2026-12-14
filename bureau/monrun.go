package main

import (
	_ "embed"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"sync"
	"time"
)

// 🔔 알림을 메신저가 직접 읽는다 (나이트메어처럼): 메신저 창 전용 프로필에 사이트마다 한 번 로그인해 두면
// 5분마다 보이지 않는(최소화) 창을 하나 열어 작품 상세를 차례로 읽고 닫는다. Claude 토큰은 쓰지 않는다.

//go:embed web/monpage.js
var monPageJS string

var monEdenWorks = []string{"01a24e93-8cde-731a-b962-8ca1683f12f2", "01a23bf2-ef69-728f-b7dd-4fcdfe24ba8a", "9f901759-2dd7-4e38-8a3e-30dfe467f0d9", "b57f0258-58c3-4db6-830a-9c3ec7e012f6", "2ae94d6e-f0b7-420c-b4c2-882b0ccd577c", "62c944c0-1d7a-427e-82f9-38fd5894c713", "aeb01ffd-937f-4985-9385-c55be47eb962", "6cfb63f5-f7df-4312-b640-78acedd968d9", "c46e7e5b-7d5f-4e1d-8876-c118fd8b8ccc", "5ff0b140-cc92-44a1-abd6-47c36b30c6b9", "4a302392-35b6-4689-bbe9-3f9a0c9671d6", "461cf840-3250-4241-85c8-106a81e86f58", "0c8839f6-c620-4358-9e0b-abf22a0a68b4"}

// 로그인 창에서 여는 주소
var monSites = map[string]string{
	"claude":  "https://claude.ai/login",
	"eden":    "https://www.eden-chat.com/",
	"luna":    "https://lunatalk.chat/",
	"genit":   "https://genit.ai/ko",
	"uumai":   "https://uumm.ai/",
	"chatple": "https://chatple.live/",
}

var (
	monRunMu   sync.Mutex
	monRunning bool
	monUumai   = map[string]string{}
	monUumaiAt time.Time
	monLogin   = map[string]bool{} // 로그인이 필요하다고 본 사이트
)

func startMonLoop() {
	go func() {
		time.Sleep(40 * time.Second)
		for {
			monRun()
			time.Sleep(5 * time.Minute)
		}
	}()
}

type pageRes struct {
	IDs   json.RawMessage `json:"ids"`
	Login bool            `json:"login"`
	Skip  bool            `json:"skip"`
	Work  *monWorkIn      `json:"work"`
	Works []monWorkIn     `json:"works"`
	Cmts  []monCmt        `json:"cmts"`
}

func monEval(p *cdpPage, mode string, arg any) (*pageRes, error) {
	a, _ := json.Marshal(arg)
	m, _ := json.Marshal(mode)
	v, err := p.Eval("("+strings.TrimSpace(stripLeadingComment(monPageJS))+")("+string(m)+","+string(a)+")", 120*time.Second)
	if err != nil {
		return nil, err
	}
	var r pageRes
	json.Unmarshal(v, &r)
	return &r, nil
}

func stripLeadingComment(s string) string {
	for strings.HasPrefix(strings.TrimSpace(s), "//") {
		s = strings.TrimSpace(s)
		if i := strings.Index(s, "\n"); i >= 0 {
			s = s[i+1:]
		} else {
			return ""
		}
	}
	return s
}

func monRun() {
	monRunMu.Lock()
	if monRunning {
		monRunMu.Unlock()
		return
	}
	monRunning = true
	monRunMu.Unlock()
	defer func() { monRunMu.Lock(); monRunning = false; monRunMu.Unlock() }()

	cc, err := cdpDial()
	launched := false
	if err != nil {
		// 로그인 창이 그 프로필을 쓰고 있으면 이번 차례는 건너뛴다 (창을 닫으면 다음 차례에 읽는다)
		if monProfileBusy() {
			return
		}
		if launchMonChrome(false, "about:blank") == nil {
			// 보이지 않는 Chrome을 잠깐 띄워 읽고, 다 읽으면 닫는다
			launched = true
			for i := 0; i < 20 && err != nil; i++ {
				time.Sleep(500 * time.Millisecond)
				cc, err = cdpDial()
			}
		}
	}
	if err != nil {
		for _, pl := range []string{"eden", "luna", "genit", "uumai", "chatple"} {
			monApply(pl, nil, nil, "Chrome을 못 띄워서 못 읽었어요")
		}
		return
	}
	defer cc.Close()
	if launched {
		defer cc.call("", "Browser.close", nil, 5*time.Second)
	}
	p, err := cdpNewPage(cc, "about:blank", false)
	if err != nil {
		return
	}
	defer p.Close()
	setLogin := func(pl string, need bool) { monRunMu.Lock(); monLogin[pl] = need; monRunMu.Unlock() }

	// 에덴
	func() {
		p.Goto("https://www.eden-chat.com/robots.txt")
		r, err := monEval(p, "eden", map[string]any{"ids": monEdenWorks, "creator": "eb6921d0-233a-4ab1-a76a-32eaa07bca91"})
		if err != nil || r == nil {
			monApply("eden", nil, nil, "에덴을 못 읽었어요")
			return
		}
		e := ""
		if len(r.Works) == 0 {
			e = "에덴 작품 정보를 못 읽었어요"
		}
		monApply("eden", r.Works, r.Cmts, e)
	}()

	// 루나톡
	func() {
		p.Goto("https://lunatalk.chat/creator/14317")
		r, err := monEval(p, "luna-list", nil)
		var ids []string
		if err == nil && r != nil {
			json.Unmarshal(r.IDs, &ids)
		}
		works, cm := []monWorkIn{}, []monCmt{}
		login := false
		for _, id := range ids {
			p.Goto("https://lunatalk.chat/character/detail/" + id)
			d, err := monEval(p, "luna-detail", map[string]string{"id": id})
			if err != nil || d == nil {
				continue
			}
			if d.Login {
				login = true
			}
			if d.Work != nil {
				works = append(works, *d.Work)
				cm = append(cm, d.Cmts...)
			}
		}
		setLogin("luna", login && len(works) == 0)
		e := ""
		if len(works) == 0 {
			e = "루나톡에서 작품을 못 읽었어요" + map[bool]string{true: " — 「로그인」을 한 번 해 주세요", false: ""}[login]
		}
		monApply("luna", works, cm, e)
	}()

	// 젠잇
	func() {
		p.Goto("https://genit.ai/ko/dashboard/works")
		r, err := monEval(p, "genit-works", nil)
		if err != nil || r == nil || len(r.Works) == 0 {
			setLogin("genit", true)
			monApply("genit", nil, nil, "젠잇 크리에이터 대시보드를 못 읽었어요 — 「로그인」을 한 번 해 주세요")
			return
		}
		setLogin("genit", false)
		p.Goto("https://genit.ai/ko/dashboard")
		c, _ := monEval(p, "genit-cmts", nil)
		var cm []monCmt
		if c != nil {
			cm = c.Cmts
		}
		monApply("genit", r.Works, cm, "")
	}()

	// 우마이 (작품 주소는 하루 한 번 스튜디오에서 모은다)
	func() {
		if len(monUumai) == 0 || time.Since(monUumaiAt) > 24*time.Hour {
			p.Goto("https://uumm.ai/create")
			r, err := monEval(p, "uumai-ids", nil)
			m := map[string]string{}
			if err == nil && r != nil {
				json.Unmarshal(r.IDs, &m)
			}
			if len(m) > 0 {
				monUumai, monUumaiAt = m, time.Now()
			}
		}
		if len(monUumai) == 0 {
			setLogin("uumai", true)
			monApply("uumai", nil, nil, "우마이 스튜디오를 못 읽었어요 — 「로그인」을 한 번 해 주세요")
			return
		}
		setLogin("uumai", false)
		works, cm := []monWorkIn{}, []monCmt{}
		for _, id := range monUumai {
			p.Goto("https://uumm.ai/works/" + id)
			d, err := monEval(p, "uumai-detail", map[string]string{"id": id})
			if err != nil || d == nil || d.Work == nil {
				continue
			}
			works = append(works, *d.Work)
			cm = append(cm, d.Cmts...)
		}
		monApply("uumai", works, cm, "")
	}()

	// 챗플
	func() {
		p.Goto("https://chatple.live/profile")
		r, err := monEval(p, "chatple-list", nil)
		var ids []string
		if err == nil && r != nil {
			json.Unmarshal(r.IDs, &ids)
		}
		if r == nil || r.Login || len(ids) == 0 {
			setLogin("chatple", true)
			monApply("chatple", nil, nil, "챗플 마이페이지를 못 읽었어요 — 「로그인」을 한 번 해 주세요")
			return
		}
		setLogin("chatple", false)
		works, cm := []monWorkIn{}, []monCmt{}
		for _, id := range ids {
			p.Goto("https://chatple.live/content/" + id)
			d, err := monEval(p, "chatple-detail", map[string]string{"id": id})
			if err != nil || d == nil || d.Work == nil {
				continue
			}
			works = append(works, *d.Work)
			cm = append(cm, d.Cmts...)
		}
		monApply("chatple", works, cm, "")
	}()
}

// 「로그인」 버튼: 메신저 창 프로필로 그 사이트를 보이는 창에 연다 (한 번만 로그인하면 계속 유지)
func handleMonLogin(w http.ResponseWriter, r *http.Request) {
	u := monSites[r.URL.Query().Get("site")]
	if r.Method != "POST" || u == "" {
		http.Error(w, "bad", 400)
		return
	}
	cc, err := cdpDial()
	if err == nil {
		// 보이지 않게 떠 있는 Chrome이면 닫고, 보이는 창으로 다시 띄운다
		if v, e := cc.call("", "Browser.getVersion", nil, 5*time.Second); e == nil && strings.Contains(string(v), "Headless") {
			cc.call("", "Browser.close", nil, 5*time.Second)
			cc.Close()
			time.Sleep(1500 * time.Millisecond)
			err = errors.New("headless")
		}
	}
	if err != nil {
		if monProfileBusy() {
			http.Error(w, "로그인 창이 이미 열려 있어요. 그 창에서 로그인하고 닫아 주세요", 409)
			return
		}
		if e := launchMonChrome(true, u); e != nil {
			http.Error(w, "Chrome을 못 찾았어요", 502)
			return
		}
		w.Write([]byte(`{"ok":true}`))
		return
	}
	defer cc.Close()
	if _, err := cc.call("", "Target.createTarget", map[string]any{"url": u, "newWindow": true}, 10*time.Second); err != nil {
		http.Error(w, err.Error(), 502)
		return
	}
	w.Write([]byte(`{"ok":true}`))
}

func monStatus() (bool, map[string]bool) {
	monRunMu.Lock()
	defer monRunMu.Unlock()
	m := map[string]bool{}
	for k, v := range monLogin {
		m[k] = v
	}
	return monRunning, m
}
