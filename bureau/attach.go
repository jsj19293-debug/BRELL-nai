package main

import (
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

var attachExt = map[string]bool{".png": true, ".jpg": true, ".jpeg": true, ".webp": true, ".gif": true, ".pdf": true, ".txt": true, ".md": true, ".json": true, ".html": true, ".htm": true, ".jsx": true, ".tsx": true, ".csv": true, ".mp4": true, ".webm": true, ".svg": true, ".zip": true, ".7z": true, ".rar": true, ".alz": true, ".egg": true, ".tar": true, ".gz": true, ".docx": true, ".xlsx": true, ".pptx": true, ".hwp": true, ".hwpx": true, ".psd": true, ".yaml": true, ".yml": true, ".xml": true, ".css": true, ".js": true, ".ts": true, ".py": true, ".mp3": true, ".wav": true, ".mov": true}
var attachRun = map[string]bool{".exe": true, ".bat": true, ".cmd": true, ".ps1": true, ".vbs": true, ".msi": true, ".scr": true, ".lnk": true, ".com": true}
var attachBad = regexp.MustCompile(`[\\/:*?"<>|\x00-\x1f]`)

// POST /api/attach {folder,name,b64} → 작업 폴더의 「첨부」 폴더에 저장하고 전체 경로를 돌려준다.
func handleAttach(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		http.Error(w, "POST", 405)
		return
	}
	var q struct {
		Folder string `json:"folder"`
		Name   string `json:"name"`
		B64    string `json:"b64"`
	}
	raw := r.URL.Query().Get("name") != "" // 큰 파일(zip 등)은 파일 그대로 받는다 (?name=&folder=)
	if raw {
		q.Name, q.Folder = r.URL.Query().Get("name"), r.URL.Query().Get("folder")
	} else if err := json.NewDecoder(io.LimitReader(r.Body, 60<<20)).Decode(&q); err != nil {
		http.Error(w, "bad", 400)
		return
	}
	name := attachBad.ReplaceAllString(strings.TrimSpace(q.Name), "_")
	if name == "" || strings.HasPrefix(name, ".") {
		name = "screenshot.png"
	}
	if len([]rune(name)) > 80 {
		rs := []rune(name)
		name = string(rs[len(rs)-80:])
	}
	if ext := strings.ToLower(filepath.Ext(name)); !attachExt[ext] && (ext == "" || attachRun[ext]) {
		http.Error(w, "이 파일 종류는 첨부할 수 없어요", 400)
		return
	}
	var b []byte
	if !raw {
		var err error
		if b, err = base64.StdEncoding.DecodeString(q.B64); err != nil || len(b) == 0 {
			http.Error(w, "bad b64", 400)
			return
		}
	}
	folder := q.Folder
	if strings.TrimSpace(folder) == "" {
		folder = "~/brell-work"
	}
	dir := filepath.Join(expand(folder), "첨부")
	os.MkdirAll(dir, 0o755)
	p := filepath.Join(dir, time.Now().Format("20060102-150405")+"_"+name)
	size := int64(len(b))
	if raw {
		f, err := os.Create(p)
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		size, err = io.Copy(f, io.LimitReader(r.Body, 4<<30))
		f.Close()
		if err != nil || size == 0 {
			os.Remove(p)
			http.Error(w, "파일을 다 받지 못했어요", 400)
			return
		}
	} else if err := os.WriteFile(p, b, 0o644); err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	json.NewEncoder(w).Encode(map[string]any{"path": p, "size": size})
}
