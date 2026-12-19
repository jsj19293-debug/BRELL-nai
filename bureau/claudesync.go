package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Claude 프로젝트 ↔ 「컨텍스트」 폴더 맞추기를 메신저가 직접 한다 (Chrome 확장 없이).
// 메신저 창 전용 프로필에 claude.ai를 한 번 로그인해 두면, 보이지 않는 창의 claude.ai 페이지 안에서
// 그 로그인으로 프로젝트 파일을 읽고 올린다. 로그인 정보는 프로그램이 꺼내지 않는다.

const inClaudeJS = `async (pid, org0, ops) => {
  const j = async (u, o) => {
    const r = await fetch(u, Object.assign({ credentials: 'include', headers: { 'content-type': 'application/json' } }, o || {}));
    if (r.status === 401 || r.status === 403) return { __err: 'LOGIN' };
    if (!r.ok) return { __err: r.status + ' ' + u.split('/').slice(-2).join('/') };
    const t = await r.text(); return t ? JSON.parse(t) : null;
  };
  let org = org0;
  if (org) { const p = await j('/api/organizations/' + org + '/projects/' + pid); if (p && p.__err) { if (p.__err === 'LOGIN') return { err: 'LOGIN' }; org = null; } }
  if (!org) {
    const os = await j('/api/organizations');
    if (os && os.__err) return { err: os.__err };
    for (const o of os) { const p = await j('/api/organizations/' + o.uuid + '/projects/' + pid); if (p && !p.__err) { org = o.uuid; break; } }
    if (!org) return { err: 'NOPROJ' };
  }
  const base = '/api/organizations/' + org + '/projects/' + pid + '/docs';
  for (const op of ops) {
    if (op.del) await fetch(base + '/' + op.del, { method: 'DELETE', credentials: 'include' });
    if (op.put) { const d = await j(base, { method: 'POST', body: JSON.stringify({ file_name: op.put, content: op.content }) }); if (d && d.__err) return { err: '올리기 실패 ' + d.__err }; }
  }
  const docs = await j(base);
  if (docs && docs.__err) return { err: docs.__err };
  return { org, docs: docs.map(d => ({ uuid: d.uuid, name: d.file_name, content: d.content, at: d.created_at })) };
}`

type csDoc struct {
	UUID    string `json:"uuid"`
	Name    string `json:"name"`
	Content string `json:"content"`
	At      string `json:"at"`
}
type csEntry struct {
	UUID   string `json:"uuid"`
	Hash   string `json:"hash"`
	Mtime  int64  `json:"mtime"`
	Remote string `json:"remote"`
}
type csState struct {
	Org  string                         `json:"org"`
	Maps map[string]map[string]*csEntry `json:"maps"`
}

var csMu sync.Mutex

func csPath() string { return filepath.Join(dataDir(), "claude-sync.json") }

func csHash(s string) string {
	h := uint32(2166136261)
	for _, c := range []byte(s) {
		h ^= uint32(c)
		h *= 16777619
	}
	return fmt.Sprintf("%x:%d", h, len(s))
}

func csBase(n string) string {
	if i := strings.LastIndex(n, "/"); i >= 0 {
		n = n[i+1:]
	}
	return strings.Map(func(r rune) rune {
		if strings.ContainsRune(`\/:*?"<>|`, r) {
			return '_'
		}
		return r
	}, n)
}

var csClaudeFn = csClaude // 시험에서 바꿔 끼운다

func csClaude(pid, org string, ops []map[string]string) (string, []csDoc, error) {
	cc, launched, err := monChrome()
	if err != nil {
		return "", nil, err
	}
	defer cc.Close()
	if launched {
		defer cc.call("", "Browser.close", nil, 5*time.Second)
	}
	p, err := cdpNewPage(cc, "about:blank", false)
	if err != nil {
		return "", nil, err
	}
	defer p.Close()
	p.Goto("https://claude.ai/robots.txt")
	a, _ := json.Marshal([]any{pid, org, ops})
	v, err := p.Eval("(("+inClaudeJS+").apply(null,"+string(a)+"))", 90*time.Second)
	if err != nil {
		return "", nil, err
	}
	var r struct {
		Err  string  `json:"err"`
		Org  string  `json:"org"`
		Docs []csDoc `json:"docs"`
	}
	json.Unmarshal(v, &r)
	switch {
	case r.Err == "LOGIN" || strings.HasPrefix(r.Err, "401") || strings.HasPrefix(r.Err, "403"):
		return "", nil, errors.New("메신저 창에서 claude.ai 로그인이 아직 안 돼 있어요. 🔔 창 위 「로그인 관리」에서 Claude를 한 번 로그인해 주세요.")
	case r.Err == "NOPROJ":
		return "", nil, errors.New("로그인한 계정에서 그 Claude 프로젝트를 못 찾았어요")
	case r.Err != "":
		return "", nil, errors.New("claude.ai " + r.Err)
	}
	return r.Org, r.Docs, nil
}

func csWrite(folder, name, text string) error {
	dir := ctxDir(folder)
	p := filepath.Join(dir, name)
	os.MkdirAll(dir, 0o755)
	if old, err := os.ReadFile(p); err == nil && string(old) != text {
		bk := filepath.Join(dir, ".이전 판")
		os.MkdirAll(bk, 0o755)
		os.WriteFile(filepath.Join(bk, time.Now().Format("20060102-150405")+"_"+name), old, 0o644)
	}
	return os.WriteFile(p, []byte(text), 0o644)
}

// 한 번 맞추기 — 처음에는 양쪽을 비교해 더 최근 것이 이긴다
// pull=true(받기 전용): Claude 프로젝트의 파일을 받아 오기만 하고, 그 프로젝트에는 아무것도 올리지도 지우지도 않는다.
// 여러 메신저 프로젝트가 같은 Claude 프로젝트를 받아 쓰므로, 받은 기록은 작업 폴더별로 따로 둔다.
func claudeSyncRun(pid, folder, name string, pull bool) (string, error) {
	csMu.Lock()
	defer csMu.Unlock()
	if folder == "" {
		folder = "~/brell-work"
	}
	st := csState{Maps: map[string]map[string]*csEntry{}}
	if b, err := os.ReadFile(csPath()); err == nil {
		json.Unmarshal(b, &st)
	}
	if st.Maps == nil {
		st.Maps = map[string]map[string]*csEntry{}
	}
	mk := pid
	if pull {
		mk = pid + "|pull|" + folder
	}
	mp := st.Maps[mk]
	if mp == nil {
		mp = map[string]*csEntry{}
	}
	org, docs, err := csClaudeFn(pid, st.Org, nil)
	if err != nil {
		return "", err
	}
	remote := map[string]csDoc{}
	for _, d := range docs {
		remote[csBase(d.Name)] = d
	}
	local := listCtx(folder)
	ops := []map[string]string{}
	for _, f := range local {
		if pull {
			break // 받기 전용: 올릴 것을 만들지 않는다
		}
		m, rd := mp[f.Name], remote[f.Name]
		_, has := remote[f.Name]
		if m != nil && f.Mtime <= m.Mtime {
			continue
		}
		b, err := os.ReadFile(filepath.Join(ctxDir(folder), f.Name))
		if err != nil {
			continue
		}
		text := string(b)
		h := csHash(text)
		if has && csHash(rd.Content) == h {
			mp[f.Name] = &csEntry{UUID: rd.UUID, Hash: h, Mtime: f.Mtime, Remote: rd.Name}
			continue
		}
		if m == nil && has {
			if t, err := time.Parse(time.RFC3339, rd.At); err == nil && !time.Unix(f.Mtime, 0).After(t) {
				continue // Claude 쪽이 더 새것 → 아래에서 받아 옴
			}
		}
		old := ""
		if m != nil {
			old = m.UUID
		} else if has {
			old = rd.UUID
		}
		if old != "" {
			ops = append(ops, map[string]string{"del": old})
		}
		rn := "claude/" + f.Name
		if has {
			rn = rd.Name
		} else if m != nil && m.Remote != "" {
			rn = m.Remote
		}
		ops = append(ops, map[string]string{"put": rn, "content": text})
	}
	uploaded := map[string]bool{}
	if len(ops) > 0 {
		if org, docs, err = csClaudeFn(pid, org, ops); err != nil {
			return "", err
		}
		for _, o := range ops {
			if o["put"] != "" {
				uploaded[o["put"]] = true
			}
		}
	}
	now := time.Now().Unix() + 2
	lb := map[string]bool{}
	for _, f := range local {
		lb[f.Name] = true
	}
	down := 0
	for _, d := range docs {
		n, h := csBase(d.Name), csHash(d.Content)
		if !ctxSafeName(n) {
			continue
		}
		if uploaded[d.Name] {
			mp[n] = &csEntry{UUID: d.UUID, Hash: h, Remote: d.Name, Mtime: now}
			continue
		}
		if pull { // 받기 전용: 작업 폴더의 같은 이름 파일이 Claude 쪽과 한 글자라도 다르면 Claude 쪽 내용으로 덮어쓴다(옛 내용은 「.이전 판」에 남는다)
			if b, err := os.ReadFile(filepath.Join(ctxDir(folder), n)); err == nil && csHash(string(b)) == h {
				mp[n] = &csEntry{UUID: d.UUID, Hash: h, Mtime: now, Remote: d.Name}
				continue
			}
		} else if m := mp[n]; m != nil && m.UUID == d.UUID && m.Hash == h && lb[n] {
			continue
		}
		if err := csWrite(folder, n, d.Content); err != nil {
			return "", err
		}
		mp[n] = &csEntry{UUID: d.UUID, Hash: h, Mtime: now, Remote: d.Name}
		down++
	}
	for n := range mp {
		if _, ok := remote[n]; !ok && !uploaded["claude/"+n] {
			found := false
			for _, d := range docs {
				if csBase(d.Name) == n {
					found = true
				}
			}
			if !found {
				delete(mp, n)
			}
		}
	}
	st.Org, st.Maps[mk] = org, mp
	if b, err := json.Marshal(st); err == nil {
		os.WriteFile(csPath(), b, 0o644)
	}
	if name == "" {
		name = "프로젝트"
	}
	if pull {
		return fmt.Sprintf("Claude 프로젝트에서 받아 왔어요 — 새로 받음 %d개 · Claude 쪽 %d개 (받기 전용: 올리지 않음)", down, len(docs)), nil
	}
	return fmt.Sprintf("Claude 「%s」와 맞췄어요 — 받아 옴 %d개 · 올림 %d개 · Claude 쪽 %d개", name, down, len(uploaded), len(docs)), nil
}
