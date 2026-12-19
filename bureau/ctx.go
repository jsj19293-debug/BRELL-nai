package main

import (
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// 프로젝트 컨텍스트 파일: <작업 폴더>/컨텍스트/
const ctxDirName = "컨텍스트"

var ctxExt = map[string]bool{".md": true, ".txt": true, ".json": true, ".html": true, ".htm": true, ".jsx": true, ".tsx": true, ".csv": true, ".yaml": true, ".yml": true}

type ctxFile struct {
	Name  string `json:"name"`
	Size  int64  `json:"size"`
	Mtime int64  `json:"mtime"`
}

func ctxDir(folder string) string {
	if strings.TrimSpace(folder) == "" {
		folder = "~/brell-work"
	}
	return filepath.Join(expand(folder), ctxDirName)
}

func ctxSafeName(n string) bool {
	n = strings.TrimSpace(n)
	if n == "" || len(n) > 180 || strings.ContainsAny(n, `/\:*?"<>|`) || strings.HasPrefix(n, ".") || strings.Contains(n, "..") {
		return false
	}
	return ctxExt[strings.ToLower(filepath.Ext(n))]
}

func listCtx(folder string) []ctxFile {
	out := []ctxFile{}
	ents, err := os.ReadDir(ctxDir(folder))
	if err != nil {
		return out
	}
	for _, e := range ents {
		if e.IsDir() || !ctxSafeName(e.Name()) {
			continue
		}
		if fi, err := e.Info(); err == nil {
			out = append(out, ctxFile{e.Name(), fi.Size(), fi.ModTime().Unix()})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// GET  /api/ctx?folder=…            → 목록
// GET  /api/ctx?folder=…&name=…     → 내용
// POST /api/ctx {folder,name,text|b64,remove,rename}
func handleCtx(w http.ResponseWriter, r *http.Request) {
	if r.Method == "POST" {
		var q struct {
			Folder string  `json:"folder"`
			Name   string  `json:"name"`
			Text   *string `json:"text"`
			B64    string  `json:"b64"`
			Remove bool    `json:"remove"`
			Rename string  `json:"rename"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 64<<20)).Decode(&q); err != nil || !ctxSafeName(q.Name) {
			http.Error(w, "파일 이름이 맞지 않아요 (.md .txt .json .html .jsx .csv만)", 400)
			return
		}
		dir := ctxDir(q.Folder)
		p := filepath.Join(dir, q.Name)
		switch {
		case q.Remove:
			// 지우지 않고 휴지통 폴더로 옮긴다
			tr := filepath.Join(dir, ".지운 파일")
			os.MkdirAll(tr, 0o755)
			if err := os.Rename(p, filepath.Join(tr, time.Now().Format("20060102-150405")+"_"+q.Name)); err != nil {
				http.Error(w, err.Error(), 500)
				return
			}
		case q.Rename != "":
			if !ctxSafeName(q.Rename) {
				http.Error(w, "새 이름이 맞지 않아요", 400)
				return
			}
			if _, err := os.Stat(filepath.Join(dir, q.Rename)); err == nil {
				http.Error(w, "같은 이름의 파일이 이미 있어요", 409)
				return
			}
			if err := os.Rename(p, filepath.Join(dir, q.Rename)); err != nil {
				http.Error(w, err.Error(), 500)
				return
			}
		default:
			var b []byte
			if q.Text != nil {
				b = []byte(*q.Text)
			} else {
				var err error
				if b, err = base64.StdEncoding.DecodeString(q.B64); err != nil {
					http.Error(w, "bad b64", 400)
					return
				}
			}
			os.MkdirAll(dir, 0o755)
			if old, err := os.ReadFile(p); err == nil && string(old) != string(b) {
				bk := filepath.Join(dir, ".이전 판")
				os.MkdirAll(bk, 0o755)
				os.WriteFile(filepath.Join(bk, time.Now().Format("20060102-150405")+"_"+q.Name), old, 0o644)
			}
			if err := os.WriteFile(p, b, 0o644); err != nil {
				http.Error(w, err.Error(), 500)
				return
			}
		}
	}
	folder := r.URL.Query().Get("folder")
	if r.Method == "POST" {
		folder = ""
	}
	if n := r.URL.Query().Get("name"); n != "" && r.Method == "GET" {
		if !ctxSafeName(n) {
			http.Error(w, "bad name", 400)
			return
		}
		b, err := os.ReadFile(filepath.Join(ctxDir(folder), n))
		if err != nil {
			http.Error(w, "파일이 없어요", 404)
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.Write(b)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if r.Method == "POST" {
		io.WriteString(w, `{"ok":true}`)
		return
	}
	json.NewEncoder(w).Encode(map[string]any{"dir": ctxDir(folder), "files": listCtx(folder)})
}

func ctxIndex(cwd string) string {
	fs := []ctxFile{}
	if ents, err := os.ReadDir(filepath.Join(cwd, ctxDirName)); err == nil {
		for _, e := range ents {
			if !e.IsDir() && ctxSafeName(e.Name()) {
				if fi, err := e.Info(); err == nil {
					fs = append(fs, ctxFile{e.Name(), fi.Size(), fi.ModTime().Unix()})
				}
			}
		}
	}
	if len(fs) == 0 {
		return ""
	}
	var sb strings.Builder
	sb.WriteString("\n## 컨텍스트 파일 (작업 폴더의 「" + ctxDirName + "」 폴더)\n작업을 시작하기 전에 이 목록에서 이번 일과 관련된 파일을 먼저 읽는다. 대표님이 메신저의 「컨텍스트」 창에서 직접 고치는 파일이라 항상 최신판이다. 고쳤으면 같은 파일에 반영한다.\n\n")
	for _, f := range fs {
		sb.WriteString("- " + ctxDirName + "/" + f.Name + " (" + time.Unix(f.Mtime, 0).Format("2006-01-02 15:04") + ")\n")
	}
	return sb.String()
}
