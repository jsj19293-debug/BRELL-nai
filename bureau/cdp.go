package main

import (
	"io"
	"net/http"
	"strings"
	"time"
)

// 메신저 창(Edge, 디버깅 포트 9223)의 탭 목록·새 탭·닫기를 대신 불러 준다.
// Claude 프로젝트 연동은 이 창에 로그인된 claude.ai 탭 안에서 돌린다 — 로그인 정보는 프로그램이 꺼내지 않는다.
// GET /api/cdp?op=list | op=new&url=https://claude.ai/... | op=close&id=...
func handleCdp(w http.ResponseWriter, r *http.Request) {
	op := r.URL.Query().Get("op")
	var method, path string
	switch op {
	case "list":
		method, path = "GET", "/json/list"
	case "new":
		u := r.URL.Query().Get("url")
		if !strings.HasPrefix(u, "https://claude.ai/") {
			http.Error(w, "claude.ai만 열 수 있어요", 400)
			return
		}
		method, path = "PUT", "/json/new?"+u
	case "close", "activate":
		id := r.URL.Query().Get("id")
		if !safeTok(id) {
			http.Error(w, "bad id", 400)
			return
		}
		method, path = "GET", "/json/"+op+"/"+id
	default:
		http.Error(w, "op", 400)
		return
	}
	req, _ := http.NewRequest(method, "http://127.0.0.1:9223"+path, nil)
	cl := &http.Client{Timeout: 8 * time.Second}
	res, err := cl.Do(req)
	if err != nil {
		http.Error(w, "메신저 창의 연결 포트가 안 열려 있어요. 메신저를 껐다 켜 주세요.", 502)
		return
	}
	defer res.Body.Close()
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(res.StatusCode)
	io.Copy(w, io.LimitReader(res.Body, 4<<20))
}
