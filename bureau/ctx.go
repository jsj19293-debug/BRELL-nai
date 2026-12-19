package main

import (
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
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

// 컨텍스트 파일 이름: 「제목 VerX.Y.확장자」 (예: 메인프롬프트 Ver0.3.md). 버전은 Ver0.1 ~ Ver9.9
var ctxVerRe = regexp.MustCompile(`^(.*?)[\s_-]*[Vv][Ee][Rr]\.?\s*(\d)\.(\d)(\.[A-Za-z0-9]+)$`)

const ctxBkName = "백업"

func ctxVer(n string) (title string, v int, ok bool) {
	m := ctxVerRe.FindStringSubmatch(n)
	if m == nil {
		return "", 0, false
	}
	return strings.ToLower(strings.TrimSpace(m[1]) + m[4]), int(m[2][0]-'0')*10 + int(m[3][0]-'0'), true
}

// 같은 제목의 옛 판은 「컨텍스트/백업」으로 옮긴다 (부서장은 평소에 최신판만 읽는다)
func ctxSweep(dir string) {
	ents, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	best := map[string]int{}
	for _, e := range ents {
		if t, v, ok := ctxVer(e.Name()); ok && !e.IsDir() && v > best[t] {
			best[t] = v
		}
	}
	for _, e := range ents {
		t, v, ok := ctxVer(e.Name())
		if !ok || e.IsDir() || v >= best[t] {
			continue
		}
		bk := filepath.Join(dir, ctxBkName)
		os.MkdirAll(bk, 0o755)
		dst := filepath.Join(bk, e.Name())
		if _, err := os.Stat(dst); err == nil {
			dst = filepath.Join(bk, time.Now().Format("20060102-150405")+"_"+e.Name())
		}
		os.Rename(filepath.Join(dir, e.Name()), dst)
	}
}

func listCtx(folder string) []ctxFile {
	ctxSweep(ctxDir(folder))
	return listCtxIn(ctxDir(folder))
}

func listCtxIn(dir string) []ctxFile {
	out := []ctxFile{}
	ents, err := os.ReadDir(dir)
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
			Bk     bool    `json:"bk"` // 백업 판을 최신판 다음 버전으로 꺼낸다
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 64<<20)).Decode(&q); err != nil || !ctxSafeName(q.Name) {
			http.Error(w, "파일 이름이 맞지 않아요 (.md .txt .json .html .jsx .csv만)", 400)
			return
		}
		dir := ctxDir(q.Folder)
		p := filepath.Join(dir, q.Name)
		switch {
		case q.Bk:
			old, err := os.ReadFile(filepath.Join(dir, ctxBkName, q.Name))
			if err != nil {
				http.Error(w, "백업에 그 파일이 없어요", 404)
				return
			}
			n := strings.TrimSpace(regexp.MustCompile(`^\d{8}-\d{6}_`).ReplaceAllString(q.Name, ""))
			if t, _, ok := ctxVer(n); ok {
				top := 0
				for _, f := range listCtxIn(dir) {
					if t2, v2, ok := ctxVer(f.Name); ok && t2 == t && v2 > top {
						top = v2
					}
				}
				if top >= 99 {
					top = 98
				}
				m := ctxVerRe.FindStringSubmatch(n)
				n = strings.TrimSpace(m[1]) + " Ver" + string(rune('0'+(top+1)/10)) + "." + string(rune('0'+(top+1)%10)) + m[4]
			}
			if err := os.WriteFile(filepath.Join(dir, n), old, 0o644); err != nil {
				http.Error(w, err.Error(), 500)
				return
			}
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
		ctxSweep(dir)
	}
	folder := r.URL.Query().Get("folder")
	if r.Method == "POST" {
		folder = ""
	}
	bk := r.URL.Query().Get("bk") == "1"
	if n := r.URL.Query().Get("name"); n != "" && r.Method == "GET" {
		if !ctxSafeName(n) {
			http.Error(w, "bad name", 400)
			return
		}
		d := ctxDir(folder)
		if bk {
			d = filepath.Join(d, ctxBkName)
		}
		b, err := os.ReadFile(filepath.Join(d, n))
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
	json.NewEncoder(w).Encode(map[string]any{"dir": ctxDir(folder), "files": listCtx(folder), "bk": listCtxIn(filepath.Join(ctxDir(folder), ctxBkName))})
}

func ctxIndex(cwd string) string {
	ctxSweep(filepath.Join(cwd, ctxDirName))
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
	sb.WriteString("\n## 컨텍스트 파일 (작업 폴더의 「" + ctxDirName + "」 폴더)\n작업을 시작하기 전에 이 목록에서 이번 일과 관련된 파일을 먼저 읽는다. 대표님이 메신저의 「컨텍스트」 창에서 직접 고치는 파일이라 항상 최신판이다.\n" +
		"파일 이름 규칙: 「제목 VerX.Y.md」. 제목은 내용에 맞게(메인프롬프트 / JSX 틀 / 에덴 양식 / 로어북 양식처럼), 버전은 Ver0.1에서 시작해 고칠 때마다 0.1씩 올려 새 파일로 쓴다(Ver9.9까지). 옛 판은 메신저가 「" + ctxDirName + "/" + ctxBkName + "」 폴더로 옮긴다.\n" +
		"「" + ctxDirName + "/" + ctxBkName + "」 폴더(옛 판)는 평소에 읽지 않는다. 시킨 것이 지금 컨텍스트에 없거나 대표님이 「백업 폴더 뒤져봐」라고 하면, 그 폴더에서 찾아 읽고 어느 파일에서 찾았는지 적는다.\n\n")
	for _, f := range fs {
		sb.WriteString("- " + ctxDirName + "/" + f.Name + " (" + time.Unix(f.Mtime, 0).Format("2006-01-02 15:04") + ")\n")
	}
	return sb.String()
}
