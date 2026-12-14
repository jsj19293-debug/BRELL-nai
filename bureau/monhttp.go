package main

import (
	"encoding/json"
	"fmt"
	"html"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"
)

// 로그인 없이 읽히는 곳은 Chrome을 띄우지 않고 바로 읽는다 (에덴 전부, 우마이 댓글).

var monHTTP = &http.Client{Timeout: 20 * time.Second}

func monGetJSON(u string, v any) error {
	req, _ := http.NewRequest("GET", u, nil)
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
	req.Header.Set("Accept", "application/json")
	res, err := monHTTP.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return fmt.Errorf("HTTP %d", res.StatusCode)
	}
	return json.NewDecoder(io.LimitReader(res.Body, 16<<20)).Decode(v)
}

const monEdenCreator = "eb6921d0-233a-4ab1-a76a-32eaa07bca91"

func monEdenHTTP() bool {
	type cmt struct {
		ID       string `json:"id"`
		UserID   string `json:"user_id"`
		UserName string `json:"user_name"`
		Handle   string `json:"user_handle"`
		Content  string `json:"content"`
		Created  string `json:"created_at"`
		IsOwner  bool   `json:"is_owner"`
		Replies  []cmt  `json:"replies"`
	}
	works, out := []monWorkIn{}, []monCmt{}
	titles := map[string]string{}
	for _, id := range monEdenWorks {
		var w struct {
			Title string  `json:"title"`
			Chats float64 `json:"chat_count"`
		}
		u := "https://www.eden-chat.com/works/" + id
		if monGetJSON("https://www.eden-chat.com/api/works/"+id, &w) != nil || w.Title == "" {
			// 작품 정보가 로그인 없이는 막혀 있어도(401·403) 댓글은 읽힌다 → 제목만 작품 페이지에서 얻어 댓글은 계속 읽는다
			w.Chats = 0
			if w.Title = monEdenTitle(id, u); w.Title == "" {
				continue
			}
		}
		titles[id] = w.Title
		if w.Chats > 0 {
			works = append(works, monWorkIn{ID: id, Title: w.Title, URL: u, Chats: int64(w.Chats)})
		}
		var c struct {
			Comments []cmt `json:"comments"`
		}
		if monGetJSON("https://www.eden-chat.com/api/works/"+id+"/comments", &c) != nil {
			continue
		}
		var walk func(list []cmt)
		walk = func(list []cmt) {
			for _, x := range list {
				if !x.IsOwner && x.UserID != monEdenCreator {
					a := x.UserName
					if a == "" {
						a = x.Handle
					}
					out = append(out, monCmt{Key: "eden:" + x.ID, Work: w.Title, WorkID: id, Author: a, Text: x.Content, Time: x.Created, URL: u})
				}
				walk(x.Replies)
			}
		}
		walk(c.Comments)
	}
	if len(titles) == 0 {
		return false
	}
	monFixTitles("eden", titles)
	if len(works) == 0 {
		// 댓글만 읽혔다. 채팅수는 로그인한 창으로 읽어야 한다(monRun이 이어서 시도).
		monApply("eden", nil, out, "에덴 채팅수는 로그인해야 읽혀요 — 「로그인 관리」에서 에덴을 한 번 로그인해 주세요 (댓글은 읽는 중)")
		return false
	}
	monApply("eden", works, out, "")
	return true
}

var (
	monEdenTitles  = map[string]string{}
	monEdenTitleRe = regexp.MustCompile(`<title>([^<]*?)\s*\|\s*EdenChat</title>`)
)

// 작품 페이지(로그인 없이 열림)의 <title>에서 작품 이름을 얻는다. 한 번 얻으면 기억해 둔다.
func monEdenTitle(id, u string) string {
	if t := monEdenTitles[id]; t != "" {
		return t
	}
	req, _ := http.NewRequest("GET", u, nil)
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
	res, err := monHTTP.Do(req)
	if err != nil {
		return ""
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return ""
	}
	b, _ := io.ReadAll(io.LimitReader(res.Body, 2<<20))
	m := monEdenTitleRe.FindSubmatch(b)
	if m == nil {
		return ""
	}
	t := strings.TrimSpace(html.UnescapeString(string(m[1])))
	if t != "" {
		monEdenTitles[id] = t
	}
	return t
}

// 예전에 작품 번호로 저장된 댓글의 작품 이름을 바로잡는다
func monFixTitles(plat string, titles map[string]string) {
	monMu.Lock()
	defer monMu.Unlock()
	d := monLoad()
	ch := false
	for _, c := range d.Cmts {
		if c.Plat == plat && titles[c.WorkID] != "" && c.Work != titles[c.WorkID] {
			c.Work, ch = titles[c.WorkID], true
		}
	}
	if ch {
		monSave()
	}
}

// 우마이 공개 작품 (스튜디오에서 확인한 주소)
var monUumaiWorks = map[string]string{
	"3차원 아카데미의 재수생":     "019f70d3-98e9-7681-a519-e5c483e49c29",
	"이별게임":              "01a24c6c-0f19-754d-9cdf-f18fb24fc157",
	"아르카나 온라인":          "01a142da-44b2-7545-a581-d5f68f279b44",
	"악역이라곤 말 안했잖아?!":    "01a115a8-6542-751b-a168-67a6cef6897a",
	"만남어플로 비밀만남":        "01a132ec-9330-77bb-a027-8cbd6b1da6bf",
	"MZ무협":              "01a0d359-05ff-753c-8f8a-7b8b07af38bd",
	"정상까지 비밀로 해주세요":     "01a004b1-a1d4-769d-bbd3-e1f6f93712d5",
	"클럽에서 있었던일은 비밀로 해줘": "019fd2b3-5045-77c9-95ad-1bd2f36e11b9",
}

const monUumaiCreator = "019db691-6c92-736d-b74b-2e8abb21eab8"

func monUumaiCommentsHTTP() ([]monCmt, bool) {
	out, ok := []monCmt{}, false
	for title, id := range monUumaiWorks {
		var r struct {
			Data []struct {
				ID      string `json:"id"`
				Content string `json:"content"`
				Created string `json:"createdAt"`
				Secret  bool   `json:"isSecret"`
				Author  struct {
					ID   string `json:"id"`
					Nick string `json:"nickname"`
				} `json:"author"`
			} `json:"data"`
		}
		if monGetJSON("https://api.uumm.ai/v1/work/"+id+"/comment?sort=latest", &r) != nil {
			continue
		}
		ok = true
		for _, c := range r.Data {
			if c.Author.ID == monUumaiCreator || c.ID == "" {
				continue
			}
			t := c.Content
			if t == "" && c.Secret {
				t = "(비밀댓글)"
			}
			out = append(out, monCmt{Key: "uumai:" + c.ID, Work: title, WorkID: id, Author: c.Author.Nick, Text: t, Time: c.Created, URL: "https://uumm.ai/works/" + id})
		}
	}
	return out, ok
}

// 잘못 읽힌 우마이 값(옆 메뉴 「홈」을 제목으로 읽은 것)을 지운다
func monDropBadUumai() {
	monMu.Lock()
	defer monMu.Unlock()
	d := monLoad()
	known := map[string]bool{}
	for t := range monUumaiWorks {
		known[t] = true
	}
	ch := false
	for k, w := range d.Works {
		if w.Plat == "uumai" && !known[w.Title] {
			delete(d.Works, k)
			ch = true
		}
	}
	if ch {
		monSave()
	}
}
