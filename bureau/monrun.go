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
	"babe":    "https://babechat.ai/character/my",
}

var (
	monRunMu   sync.Mutex
	monRunning bool
	monUumai   = map[string]string{}
	monUumaiAt time.Time
	monLogin   = map[string]bool{} // 로그인이 필요하다고 본 사이트
)

var (
	monLastChrome time.Time
	monForce      bool
)

func startMonLoop() {
	go func() {
		killStray(false, true) // 예전 실행이 남긴 읽기용 Chrome 정리
		time.Sleep(40 * time.Second)
		for {
			monRun()
			time.Sleep(5 * time.Minute)
		}
	}()
}

type pageRes struct {
	OK    bool            `json:"ok"`
	Err   string          `json:"err"`
	URL   string          `json:"url"`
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
	v, err := p.Eval("("+strings.TrimSpace(stripLeadingComment(monScript()))+")("+string(m)+","+string(a)+")", 120*time.Second)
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

	// 로그인 없이 읽히는 것부터 (Chrome 안 띄움)
	monDropBadUumai()
	edenOK := monEdenHTTP()
	babeGot := monBabeHTTP() // 바베챗 정확한 대화수 (로그인 없이)
	if cm, ok := monUumaiCommentsHTTP(); ok {
		monApply("uumai", nil, cm, "")
	}
	// Chrome으로 읽는 곳(루나톡·젠잇·챗플·우마이 채팅수)은 무거워서 10분에 한 번만. 「지금 확인」은 바로.
	monRunMu.Lock()
	force := monForce
	monForce = false
	monRunMu.Unlock()
	if !force && time.Since(monLastChrome) < 9*time.Minute {
		return
	}
	monLastChrome = time.Now()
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
		for _, pl := range []string{"luna", "genit", "chatple", "babe"} {
			if pl == "babe" && babeGot != nil {
				continue
			}
			monApply(pl, nil, nil, "Chrome을 못 띄워서 못 읽었어요")
		}
		if !edenOK {
			monApply("eden", nil, nil, "에덴을 못 읽었어요")
		}
		return
	}
	defer cc.Close()
	// 보이지 않는 Chrome이면(이번에 띄웠든 남아 있던 것이든) 다 읽고 반드시 닫는다 → 메모리를 붙잡고 있지 않게
	if v, e := cc.call("", "Browser.getVersion", nil, 5*time.Second); launched || (e == nil && strings.Contains(string(v), "Headless")) {
		defer cc.call("", "Browser.close", nil, 5*time.Second)
	}
	p, err := cdpNewPage(cc, "about:blank", false)
	if err != nil {
		return
	}
	defer p.Close()
	monKeepCookies(cc) // 세션 쿠키를 30일짜리로 저장 → 읽기용 Chrome을 닫아도 로그인이 남는다
	defer monKeepCookies(cc)
	tmpMsg := " (잠깐 못 읽었어요 · 5분 뒤 다시 읽어요)"

	// 에덴
	func() {
		if edenOK {
			return
		}
		p.Goto("https://www.eden-chat.com/robots.txt")
		r, err := monEval(p, "eden", map[string]any{"ids": monEdenWorks, "creator": "eb6921d0-233a-4ab1-a76a-32eaa07bca91"})
		if err != nil || r == nil || len(r.Works) == 0 {
			// 댓글은 위에서 이미 읽었다. 채팅수만 로그인이 필요하다 → 「로그인 관리」의 에덴 버튼에 표시
			monLoginMark("eden", false, r != nil && r.Login)
			return
		}
		monLoginMark("eden", true, false)
		monApply("eden", r.Works, r.Cmts, "")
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
		need := monLoginMark("luna", len(works) > 0, login)
		e := ""
		if len(works) == 0 {
			e = "루나톡에서 작품을 못 읽었어요" + map[bool]string{true: " — 「로그인」을 한 번 해 주세요", false: tmpMsg}[need]
		}
		monApply("luna", works, cm, e)
	}()

	// 젠잇
	func() {
		p.Goto("https://genit.ai/ko/dashboard/works")
		r, err := monEval(p, "genit-works", nil)
		if err != nil || r == nil || len(r.Works) == 0 {
			if monLoginMark("genit", false, r != nil && r.Login) {
				monApply("genit", nil, nil, "젠잇 크리에이터 대시보드를 못 읽었어요 — 「로그인」을 한 번 해 주세요")
			} else {
				monApply("genit", nil, nil, "젠잇을 못 읽었어요"+tmpMsg)
			}
			return
		}
		monLoginMark("genit", true, false)
		p.Goto("https://genit.ai/ko/dashboard")
		c, _ := monEval(p, "genit-cmts", nil)
		var cm []monCmt
		if c != nil {
			cm = c.Cmts
		}
		monApply("genit", r.Works, cm, "")
	}()

	// 우마이 채팅수 (성인 작품이라 로그인한 상태에서만 나온다. 댓글은 위에서 이미 읽었다)
	func() {
		works := []monWorkIn{}
		for title, id := range monUumaiWorks {
			p.Goto("https://uumm.ai/works/" + id)
			d, err := monEval(p, "uumai-detail", map[string]string{"id": id, "title": title})
			if err != nil || d == nil || d.Work == nil {
				continue
			}
			works = append(works, *d.Work)
		}
		if len(works) == 0 {
			if monLoginMark("uumai", false, false) {
				monApply("uumai", nil, nil, "우마이 채팅수는 로그인해야 읽혀요 (댓글은 읽고 있어요)")
			} else {
				monApply("uumai", nil, nil, "우마이 채팅수를 못 읽었어요"+tmpMsg)
			}
			return
		}
		monLoginMark("uumai", true, false)
		monApply("uumai", works, nil, "")
	}()

	// 바베챗 (「캐릭터 관리」 목록의 대화수. 사이트가 반올림해서 보여 주는 값이다)
	// 정확한 값을 API로 읽은 작품(babeGot)은 반올림 값으로 덮지 않고, API 검색에 안 나오는 작품만 여기서 채운다
	func() {
		p.Goto("https://babechat.ai/character/my")
		r, err := monEval(p, "babe-list", nil)
		if err != nil || r == nil || len(r.Works) == 0 {
			if babeGot != nil {
				return
			}
			if monLoginMark("babe", false, r != nil && r.Login) {
				monApply("babe", nil, nil, "바베챗 캐릭터 관리를 못 읽었어요")
			} else {
				monApply("babe", nil, nil, "바베챗 캐릭터 관리를 못 읽었어요"+tmpMsg)
			}
			return
		}
		monLoginMark("babe", true, false)
		rest := []monWorkIn{}
		for _, w := range r.Works {
			if !babeGot[w.Title] {
				rest = append(rest, w)
			}
		}
		monApply("babe", rest, nil, "")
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
			if monLoginMark("chatple", false, r != nil && r.Login) {
				monApply("chatple", nil, nil, "챗플 마이페이지를 못 읽었어요 — 「로그인」을 한 번 해 주세요")
			} else {
				monApply("chatple", nil, nil, "챗플 마이페이지를 못 읽었어요"+tmpMsg)
			}
			return
		}
		monLoginMark("chatple", true, false)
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
		if e := launchMonChrome(true, "about:blank"); e != nil {
			http.Error(w, "Chrome을 못 찾았어요", 502)
			return
		}
		go monAutoLogin(u)
		go monKeepWhileOpen()
		w.Write([]byte(`{"ok":true}`))
		return
	}
	cc.Close()
	go monAutoLogin(u)
	go monKeepWhileOpen()
	w.Write([]byte(`{"ok":true}`))
}

// 로그인 창에서 「Google로 시작하기」와 계정 고르기까지 메신저가 대신 눌러 준다.
// 비밀번호나 이메일을 치라는 화면이 나오면 멈춘다 (그건 대표님이 직접 친다).
const monAutoLoginJS = `(()=>{const vis=e=>!!(e&&e.offsetParent);const txt=e=>(e.innerText||e.value||e.getAttribute('aria-label')||'').trim();
if(/(^|\\.)google\\.com$/.test(location.hostname)){
 const pw=document.querySelector('input[type=password]');if(pw&&vis(pw))return 'password';
 const acc=document.querySelector('[data-identifier],[data-email]');if(acc){acc.click();return 'account'}
 const c=[...document.querySelectorAll('button,[role=button]')].find(e=>vis(e)&&/^(계속|Continue|허용|Allow)$/.test(txt(e)));if(c){c.click();return 'continue'}
 const em=document.querySelector('input[type=email]');if(em&&vis(em))return 'email';
 return 'wait'}
const g=[...document.querySelectorAll('button,a,[role=button]')].find(e=>vis(e)&&/google|구글/i.test(txt(e))&&txt(e).length<40);
if(g){g.click();return 'clicked'}
const lg=[...document.querySelectorAll('button,a')].find(e=>vis(e)&&/^(로그인|로그인\\/회원가입|로그인 \\/ 회원가입|Login|Log in|Sign in)$/.test(txt(e)));
if(lg){lg.click();return 'open'}
return 'none'})()`

func monAutoLogin(u string) {
	var cc *cdpConn
	var err error
	for i := 0; i < 30; i++ {
		if cc, err = cdpDial(); err == nil {
			break
		}
		time.Sleep(500 * time.Millisecond)
	}
	if err != nil {
		return
	}
	defer cc.Close()
	p, err := cdpNewPage(cc, u, true)
	if err != nil {
		return
	}
	p.Goto(u)
	none, acted := 0, false
	for i := 0; i < 45; i++ {
		time.Sleep(2 * time.Second)
		v, e := p.Eval(monAutoLoginJS, 8*time.Second)
		if e != nil {
			continue
		}
		st := strings.Trim(string(v), `"`)
		switch st {
		case "password", "email":
			return // 여기부터는 대표님이 직접 친다
		case "none":
			none++
			if (acted && none >= 3) || none >= 6 {
				return // 로그인이 끝났거나 누를 것이 없다
			}
		default:
			none = 0
			acted = true
		}
	}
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

// 읽기 스크립트는 메신저 폴더(web/monpage.js)에 새 파일이 있으면 그것을 쓴다 → 설치판을 다시 안 만들고 고칠 수 있다
func monScript() string {
	if b, err := readWeb("monpage.js"); err == nil && len(b) > 200 {
		return string(b)
	}
	return monPageJS
}

// 읽기·답글에 쓰는 Chrome에 붙는다. 없으면 보이지 않게 띄운다.
func monChrome() (cc *cdpConn, launched bool, err error) {
	cc, err = cdpDial()
	if err == nil {
		return cc, false, nil
	}
	if monProfileBusy() {
		return nil, false, errors.New("로그인 창이 열려 있어요. 그 창을 닫은 뒤 다시 눌러 주세요")
	}
	if launchMonChrome(false, "about:blank") != nil {
		return nil, false, errors.New("Chrome을 못 찾았어요")
	}
	for i := 0; i < 20 && err != nil; i++ {
		time.Sleep(500 * time.Millisecond)
		cc, err = cdpDial()
	}
	if err != nil {
		return nil, false, errors.New("Chrome을 못 띄웠어요")
	}
	return cc, true, nil
}

var monReplyErr = map[string]string{
	"login":    "이 사이트에 로그인이 안 돼 있어요. 위 「로그인 관리」에서 한 번 로그인해 주세요",
	"notfound": "사이트에서 그 댓글을 못 찾았어요 (지워졌거나 아직 안 불러와졌어요)",
	"nobox":    "답글 입력 칸이 안 열렸어요",
	"nosubmit": "등록 버튼을 못 찾았어요",
	"disabled": "등록 버튼이 눌리지 않아요",
}

// 🔔 댓글 밑에서 바로 답글을 단다
func handleMonReply(w http.ResponseWriter, r *http.Request) {
	var q struct{ Key, Text string }
	if r.Method != "POST" || json.NewDecoder(r.Body).Decode(&q) != nil || q.Key == "" || strings.TrimSpace(q.Text) == "" {
		http.Error(w, "bad", 400)
		return
	}
	fail := func(m string) { json.NewEncoder(w).Encode(map[string]any{"ok": false, "err": m}) }
	monMu.Lock()
	var c *monCmt
	for _, x := range monLoad().Cmts {
		if x.Key == q.Key {
			cp := *x
			c = &cp
		}
	}
	monMu.Unlock()
	if c == nil {
		fail("그 댓글을 못 찾았어요")
		return
	}
	// 읽기와 겹치지 않게 차례를 기다린다
	for i := 0; i < 240; i++ {
		monRunMu.Lock()
		if !monRunning {
			monRunning = true
			monRunMu.Unlock()
			break
		}
		monRunMu.Unlock()
		if i == 239 {
			fail("지금 사이트를 읽는 중이에요. 잠시 뒤 다시 눌러 주세요")
			return
		}
		time.Sleep(500 * time.Millisecond)
	}
	defer func() { monRunMu.Lock(); monRunning = false; monRunMu.Unlock() }()
	cc, launched, err := monChrome()
	if err != nil {
		fail(err.Error())
		return
	}
	defer cc.Close()
	if launched {
		defer cc.call("", "Browser.close", nil, 5*time.Second)
	}
	p, err := cdpNewPage(cc, "about:blank", false)
	if err != nil {
		fail("Chrome 창을 못 열었어요")
		return
	}
	defer p.Close()
	u := c.URL
	if c.Plat == "genit" {
		p.Goto("https://genit.ai/ko/dashboard/works")
		f, e := monEval(p, "genit-find", map[string]string{"title": c.Work})
		if e != nil || f == nil || f.URL == "" {
			fail(monReplyErr["login"])
			return
		}
		u = f.URL
	}
	if u == "" {
		fail("댓글 주소가 없어요")
		return
	}
	p.Goto(u)
	res, err := monEval(p, "reply", map[string]string{"plat": c.Plat, "author": c.Author, "text": c.Text, "reply": strings.TrimSpace(q.Text)})
	if err != nil || res == nil {
		fail("사이트가 응답하지 않았어요")
		return
	}
	if !res.OK {
		m := monReplyErr[res.Err]
		if m == "" {
			m = "사이트에서 등록하지 못했어요"
		}
		fail(m)
		return
	}
	monMu.Lock()
	for _, x := range monLoad().Cmts {
		if x.Key == q.Key {
			x.Read = true
		}
	}
	monSave()
	monMu.Unlock()
	json.NewEncoder(w).Encode(map[string]any{"ok": true})
}
