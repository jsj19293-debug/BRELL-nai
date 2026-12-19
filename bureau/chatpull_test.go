package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestChatPull(t *testing.T) {
	h := t.TempDir()
	t.Setenv("HOME", h)
	t.Setenv("XDG_CONFIG_HOME", h)
	msgs := []chatMsg{{S: "h", T: "지도 넣어줘"}, {S: "a", T: "넣었습니다"}}
	old := chatFetchFn
	defer func() { chatFetchFn = old }()
	var gotKind, gotID string
	chatFetchFn = func(kind, id, org string) (string, string, []chatMsg, error) {
		gotKind, gotID = kind, id
		return "org", "이별 게임 홈페이지", msgs, nil
	}
	f := filepath.Join(h, "proj")
	if _, err := chatPullRun("https://evil.example/chat/186a6f4c-d411-4d6a-9c6e-807578a1d645", f); err == nil {
		t.Fatal("다른 주소가 통과함")
	}
	out, err := chatPullRun("https://claude.ai/share/186A6F4C-d411-4d6a-9c6e-807578a1d645", f)
	if err != nil || gotKind != "share" || gotID != "186a6f4c-d411-4d6a-9c6e-807578a1d645" {
		t.Fatal(err, gotKind, gotID)
	}
	t.Log(out)
	b, _ := os.ReadFile(filepath.Join(ctxDir(f), "웹세션 186a6f4c.md"))
	if !strings.Contains(string(b), "## 1. 대표님\n\n지도 넣어줘") || !strings.Contains(string(b), "## 2. Claude\n\n넣었습니다") {
		t.Fatal("파일 내용:", string(b))
	}
	out, _ = chatPullRun("https://claude.ai/share/186a6f4c-d411-4d6a-9c6e-807578a1d645", f)
	if out["changed"] != false {
		t.Fatal("바뀐 것 없는데 다시 씀")
	}
	msgs = append(msgs, chatMsg{S: "h", T: "하나 더"})
	out, _ = chatPullRun("https://claude.ai/chat/186a6f4c-d411-4d6a-9c6e-807578a1d645?x=1", f)
	if out["changed"] != true || out["turns"] != 3 || gotKind != "chat" {
		t.Fatal(out)
	}
	bk, _ := os.ReadDir(filepath.Join(ctxDir(f), ".이전 판"))
	t.Log(out, "옛 판", len(bk))
}
