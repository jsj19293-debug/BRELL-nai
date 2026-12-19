package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// 웹(claude.ai) 대화 받아 오기 — 받기 전용.
// 대표님이 claude.ai에서 하던 채팅(…/chat/<번호>) 또는 그 공유본(…/share/<번호>)의 글을, 메신저 창의 claude.ai 로그인으로 읽어
// 그 프로젝트 컨텍스트 폴더에 「웹세션 <번호 앞 8자>.md」 한 파일로 넣는다. claude.ai 쪽에는 아무것도 쓰지 않는다.
// 부서장에게는 「대화 기록 파일」로 들어간다(그 세션 자체를 이어 돌리는 것이 아니다).

const inClaudeChatJS = `async (kind, id, org0) => {
  const j = async (u) => {
    const r = await fetch(u, { credentials: 'include', headers: { 'content-type': 'application/json' } });
    if (r.status === 401 || r.status === 403) return { __err: 'LOGIN' };
    if (!r.ok) return { __err: String(r.status) };
    const t = await r.text(); return t ? JSON.parse(t) : null;
  };
  const path = (o) => '/api/organizations/' + o + (kind === 'share' ? '/chat_snapshots/' : '/chat_conversations/') + id + '?tree=True&rendering_mode=messages&render_all_tools=true';
  let orgs = org0 ? [org0] : [];
  const os = await j('/api/organizations');
  if (os && os.__err) return { err: os.__err };
  for (const o of (os || [])) if (!orgs.includes(o.uuid)) orgs.push(o.uuid);
  let d = null, org = '', last = '';
  for (const o of orgs) { const x = await j(path(o)); if (x && !x.__err) { d = x; org = o; break; } last = (x && x.__err) || ''; }
  if (!d) return { err: last === 'LOGIN' ? 'LOGIN' : 'NOCHAT ' + last };
  let ms = d.chat_messages || d.messages || [];
  const by = {}; for (const m of ms) by[m.uuid] = m;
  if (d.current_leaf_message_uuid && by[d.current_leaf_message_uuid]) {
    const line = []; let c = by[d.current_leaf_message_uuid], n = 0;
    while (c && n++ < 100000) { line.push(c); c = by[c.parent_message_uuid]; }
    ms = line.reverse();
  }
  const txt = (m) => {
    const parts = (m.content || []).filter(c => c && c.type === 'text' && c.text).map(c => c.text);
    return (parts.length ? parts.join('\n\n') : (m.text || '')).trim();
  };
  return { org, title: d.name || d.snapshot_name || '', updated: d.updated_at || d.created_at || '', msgs: ms.map(m => ({ s: m.sender === 'human' ? 'h' : 'a', t: txt(m), at: m.created_at || '' })).filter(m => m.t) };
}`

var chatLinkRe = regexp.MustCompile(`^https://claude\.ai/(chat|share)/([0-9a-fA-F-]{36})`)

type chatMsg struct {
	S  string `json:"s"`
	T  string `json:"t"`
	At string `json:"at"`
}

// 시험에서 바꿔 끼운다
var chatFetchFn = chatFetch

func chatFetch(kind, id, org string) (string, string, []chatMsg, error) {
	cc, launched, err := monChrome()
	if err != nil {
		return "", "", nil, err
	}
	defer cc.Close()
	if launched {
		defer cc.call("", "Browser.close", nil, 5*time.Second)
	}
	p, err := cdpNewPage(cc, "about:blank", false)
	if err != nil {
		return "", "", nil, err
	}
	defer p.Close()
	p.Goto("https://claude.ai/robots.txt")
	a, _ := json.Marshal([]any{kind, id, org})
	v, err := p.Eval("(("+inClaudeChatJS+").apply(null,"+string(a)+"))", 120*time.Second)
	if err != nil {
		return "", "", nil, err
	}
	var r struct {
		Err   string    `json:"err"`
		Org   string    `json:"org"`
		Title string    `json:"title"`
		Msgs  []chatMsg `json:"msgs"`
	}
	json.Unmarshal(v, &r)
	switch {
	case r.Err == "LOGIN":
		return "", "", nil, errors.New("메신저 창에서 claude.ai 로그인이 아직 안 돼 있어요. 🔔 창 위 「로그인 관리」에서 Claude를 한 번 로그인해 주세요.")
	case strings.HasPrefix(r.Err, "NOCHAT"):
		return "", "", nil, errors.New("로그인한 계정에서 그 대화를 못 찾았어요 (" + strings.TrimSpace(strings.TrimPrefix(r.Err, "NOCHAT")) + ")")
	case r.Err != "":
		return "", "", nil, errors.New("claude.ai " + r.Err)
	}
	return r.Org, r.Title, r.Msgs, nil
}

func chatPullRun(link, folder string) (map[string]any, error) {
	m := chatLinkRe.FindStringSubmatch(strings.TrimSpace(link))
	if m == nil {
		return nil, errors.New("claude.ai/chat/… 또는 claude.ai/share/… 주소가 아니에요")
	}
	kind, id := m[1], strings.ToLower(m[2])
	csMu.Lock()
	defer csMu.Unlock()
	_, title, msgs, err := chatFetchFn(kind, id, "")
	if err != nil {
		return nil, err
	}
	if len(msgs) == 0 {
		return nil, errors.New("그 대화에서 글을 하나도 못 읽었어요")
	}
	if title == "" {
		title = "(제목 없음)"
	}
	var b strings.Builder
	fmt.Fprintf(&b, "# 웹 세션 대화 기록: %s\n\n", title)
	fmt.Fprintf(&b, "(대표님이 claude.ai에서 하던 대화를 메신저가 받아 온 기록이다. 주소: https://claude.ai/%s/%s · 말 %d개. 받기 전용이라 이 파일을 고쳐도 다음에 받아 올 때 웹 쪽 내용으로 돌아간다.)\n\n", kind, id, len(msgs))
	for i, x := range msgs {
		who := "Claude"
		if x.S == "h" {
			who = "대표님"
		}
		fmt.Fprintf(&b, "## %d. %s\n\n%s\n\n", i+1, who, x.T)
	}
	text := b.String()
	name := "웹세션 " + id[:8] + ".md"
	p := filepath.Join(ctxDir(folder), name)
	changed := true
	if old, err := readFileString(p); err == nil && old == text {
		changed = false
	}
	if changed {
		if err := csWrite(folder, name, text); err != nil {
			return nil, err
		}
	}
	return map[string]any{"ok": true, "file": name, "title": title, "turns": len(msgs), "chars": len([]rune(text)), "changed": changed}, nil
}

// POST /api/chat/pull {link, folder}
func handleChatPull(w http.ResponseWriter, r *http.Request) {
	var q struct {
		Link   string `json:"link"`
		Folder string `json:"folder"`
	}
	if r.Method != "POST" || json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&q) != nil {
		http.Error(w, "bad", 400)
		return
	}
	out, err := chatPullRun(q.Link, q.Folder)
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if err != nil {
		json.NewEncoder(w).Encode(map[string]any{"ok": false, "msg": err.Error()})
		return
	}
	json.NewEncoder(w).Encode(out)
}

func readFileString(p string) (string, error) {
	b, err := os.ReadFile(p)
	return string(b), err
}
