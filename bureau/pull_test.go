package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestPullOnly(t *testing.T) {
	h := t.TempDir()
	t.Setenv("HOME", h)
	t.Setenv("XDG_CONFIG_HOME", h)
	docs := []csDoc{{UUID: "u1", Name: "claude/메인.md", Content: "원본 v1", At: "2026-12-19T00:00:00Z"}, {UUID: "u2", Name: "로어북.md", Content: "로어 v1", At: "2026-12-19T00:00:00Z"}}
	calls := 0
	old := csClaudeFn
	defer func() { csClaudeFn = old }()
	csClaudeFn = func(pid, org string, ops []map[string]string) (string, []csDoc, error) {
		calls++
		if len(ops) > 0 {
			t.Fatalf("받기 전용인데 올리기/지우기 요청이 나감: %v", ops)
		}
		return "org", docs, nil
	}
	fa, fb := filepath.Join(h, "A"), filepath.Join(h, "B")
	rd := func(f, n string) string { b, _ := os.ReadFile(filepath.Join(ctxDir(f), n)); return string(b) }
	os.MkdirAll(ctxDir(fa), 0o755)
	os.WriteFile(filepath.Join(ctxDir(fa), "메인.md"), []byte("메신저에서 고친 것"), 0o644)   // 같은 이름: 덮어써져야 한다
	os.WriteFile(filepath.Join(ctxDir(fa), "내것.md"), []byte("메신저에만 있는 파일"), 0o644) // 올라가지 않고 남아야 한다
	for _, f := range []string{fa, fb} {
		msg, err := claudeSyncRun("pid", f, "x", true)
		if err != nil {
			t.Fatal(err)
		}
		t.Log(f, msg)
	}
	if rd(fa, "메인.md") != "원본 v1" || rd(fb, "메인.md") != "원본 v1" || rd(fb, "로어북.md") != "로어 v1" {
		t.Fatal("받아 오기 실패")
	}
	if rd(fa, "내것.md") != "메신저에만 있는 파일" {
		t.Fatal("메신저에만 있는 파일이 바뀜")
	}
	bk, _ := os.ReadDir(filepath.Join(ctxDir(fa), ".이전 판"))
	if len(bk) != 1 {
		t.Fatalf("옛 내용 보관 %d개", len(bk))
	}
	// Claude 쪽이 바뀌면 두 폴더 모두 따라온다
	docs[0].Content, docs[0].UUID = "원본 v2", "u1b"
	for _, f := range []string{fa, fb} {
		msg, _ := claudeSyncRun("pid", f, "x", true)
		t.Log(f, msg)
	}
	if rd(fa, "메인.md") != "원본 v2" || rd(fb, "메인.md") != "원본 v2" {
		t.Fatal("바뀐 내용이 한쪽 폴더에 안 옴")
	}
	// 메신저에서 고쳐도 다음에 맞출 때 Claude 쪽 내용으로 돌아온다
	os.WriteFile(filepath.Join(ctxDir(fb), "메인.md"), []byte("부서장이 고침"), 0o644)
	claudeSyncRun("pid", fb, "x", true)
	if rd(fb, "메인.md") != "원본 v2" {
		t.Fatal("덮어쓰기 안 됨")
	}
	// Claude 쪽에서 지운 파일은 메신저 폴더에 남는다
	docs = docs[:1]
	claudeSyncRun("pid", fb, "x", true)
	if rd(fb, "로어북.md") != "로어 v1" {
		t.Fatal("지운 파일이 메신저에서도 사라짐")
	}
	// 바뀐 것 없으면 새로 받지 않는다
	msg, _ := claudeSyncRun("pid", fb, "x", true)
	t.Log(msg)
}
