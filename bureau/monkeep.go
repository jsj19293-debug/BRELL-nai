package main

import (
	"encoding/json"
	"strings"
	"time"
)

// 로그인이 끊기지 않게:
// 1) 「세션 쿠키」(만료 시각 없는 쿠키)는 Chrome을 닫으면 사라진다. 읽기용 Chrome은 5분마다 켰다 닫으므로,
//    우리 사이트의 세션 쿠키를 30일짜리 쿠키로 바꿔 저장해 둔다(로그인 창이 열려 있는 동안 + 읽을 때마다).
// 2) 한 번 못 읽었다고 「로그인 필요」로 바꾸지 않는다. 화면이 로그아웃 상태라고 알려 주거나 3번 연달아 못 읽었을 때만 표시한다.

var monKeepHosts = []string{"eden-chat.com", "lunatalk.chat", "genit.ai", "uumm.ai", "chatple.live", "babechat.ai", "fastwrtn.com", "claude.ai", "google.com", "accounts.google.com"}

func monKeepCookies(cc *cdpConn) int {
	v, err := cc.call("", "Storage.getCookies", map[string]any{}, 10*time.Second)
	if err != nil {
		return 0
	}
	var res struct {
		Cookies []map[string]any `json:"cookies"`
	}
	if json.Unmarshal(v, &res) != nil {
		return 0
	}
	exp := float64(time.Now().Add(30 * 24 * time.Hour).Unix())
	set := []map[string]any{}
	for _, c := range res.Cookies {
		if s, _ := c["session"].(bool); !s {
			continue
		}
		dom, _ := c["domain"].(string)
		ok := false
		for _, h := range monKeepHosts {
			if strings.HasSuffix(strings.TrimPrefix(dom, "."), h) {
				ok = true
				break
			}
		}
		if !ok {
			continue
		}
		n := map[string]any{}
		for _, k := range []string{"name", "value", "domain", "path", "secure", "httpOnly", "sameSite", "priority", "sameParty", "sourceScheme", "sourcePort", "partitionKey"} {
			if x, ok := c[k]; ok && x != nil {
				n[k] = x
			}
		}
		n["expires"] = exp
		set = append(set, n)
	}
	if len(set) == 0 {
		return 0
	}
	if _, err := cc.call("", "Storage.setCookies", map[string]any{"cookies": set}, 10*time.Second); err != nil {
		// 한꺼번에 안 되면 하나씩 (이상한 쿠키 하나 때문에 전부 실패하지 않게)
		n := 0
		for _, c := range set {
			if _, e := cc.call("", "Storage.setCookies", map[string]any{"cookies": []map[string]any{c}}, 5*time.Second); e == nil {
				n++
			}
		}
		return n
	}
	return len(set)
}

// 로그인 창이 열려 있는 동안 5초마다 세션 쿠키를 저장해 둔다 (창을 닫아도 로그인이 남게). 최대 30분.
func monKeepWhileOpen() {
	for i := 0; i < 360; i++ {
		time.Sleep(5 * time.Second)
		cc, err := cdpDial()
		if err != nil {
			if i > 6 {
				return // 창을 닫았다
			}
			continue
		}
		monKeepCookies(cc)
		cc.Close()
	}
}

var monFails = map[string]int{}

// 읽기 결과로 로그인 표시를 정한다. pageSaysLogout: 화면이 로그아웃 상태라고 알려 줌
func monLoginMark(pl string, ok, pageSaysLogout bool) bool {
	monRunMu.Lock()
	defer monRunMu.Unlock()
	if ok {
		monFails[pl] = 0
		monLogin[pl] = false
		return false
	}
	monFails[pl]++
	need := pageSaysLogout || monFails[pl] >= 3
	if need {
		monLogin[pl] = true
	}
	return need
}
