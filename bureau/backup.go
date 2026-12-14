package main

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

// 대화 저장하기: 지금 대화·프로젝트·보고함을 파일 하나로 「문서\부서장 백업」에 내보낸다 (컴퓨터를 바꿀 때 들고 간다)
func handleBackupSave(w http.ResponseWriter, r *http.Request) {
	b, err := io.ReadAll(io.LimitReader(r.Body, 64<<20))
	if r.Method != "POST" || err != nil || !json.Valid(b) || len(b) < 10 {
		http.Error(w, "bad", 400)
		return
	}
	home, _ := os.UserHomeDir()
	dir := filepath.Join(home, "Documents", "부서장 백업")
	if os.MkdirAll(dir, 0o755) != nil {
		dir = filepath.Join(dataDir(), "backup")
		os.MkdirAll(dir, 0o755)
	}
	p := filepath.Join(dir, "부서장-대화-"+time.Now().Format("20060102-1504")+".json")
	if err := os.WriteFile(p, b, 0o644); err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	openFolder(dir)
	json.NewEncoder(w).Encode(map[string]any{"ok": true, "path": p})
}
