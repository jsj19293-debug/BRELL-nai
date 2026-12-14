package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// 대화 저장하기 / 불러오기.
// 저장: 대화·프로젝트·보고함(data.json) + 부서장 Claude Code 세션 기록(sessions/…)을 zip 하나로 「문서\부서장 백업」에 낸다.
// 불러오기: 다른 컴퓨터에서 그 zip을 풀어 세션 기록을 Claude 폴더에 넣는다 → 부서장이 「세션 이어짐」으로 기억을 이어간다.

var sidRe = regexp.MustCompile(`^[A-Za-z0-9_-]{8,80}$`)

func claudeDirs() map[string]string {
	h, _ := os.UserHomeDir()
	return map[string]string{"1": filepath.Join(h, ".claude"), "2": filepath.Join(h, ".claude-2")}
}

// Claude Code가 작업 폴더마다 만드는 세션 폴더 이름 (영문·숫자가 아닌 글자는 -)
func claudeSlug(cwd string) string {
	return regexp.MustCompile(`[^A-Za-z0-9]`).ReplaceAllString(cwd, "-")
}

func backupSids(data []byte) map[string]bool {
	var d struct {
		Rooms []struct {
			Sids map[string]string `json:"sids"`
		} `json:"rooms"`
	}
	json.Unmarshal(data, &d)
	out := map[string]bool{}
	for _, r := range d.Rooms {
		for _, s := range r.Sids {
			if sidRe.MatchString(s) {
				out[s] = true
			}
		}
	}
	return out
}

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
	p := filepath.Join(dir, "부서장-대화-"+time.Now().Format("20060102-1504")+".zip")
	f, err := os.Create(p)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	zw := zip.NewWriter(f)
	if fw, e := zw.Create("data.json"); e == nil {
		fw.Write(b)
	}
	sids := backupSids(b)
	n := 0
	for acct, cd := range claudeDirs() {
		projs, _ := os.ReadDir(filepath.Join(cd, "projects"))
		for _, pd := range projs {
			if !pd.IsDir() {
				continue
			}
			for sid := range sids {
				src := filepath.Join(cd, "projects", pd.Name(), sid+".jsonl")
				in, e := os.Open(src)
				if e != nil {
					continue
				}
				if fw, e := zw.Create("sessions/" + acct + "/" + pd.Name() + "/" + sid + ".jsonl"); e == nil {
					io.Copy(fw, in)
					n++
				}
				in.Close()
			}
		}
	}
	zw.Close()
	f.Close()
	openFolder(dir)
	json.NewEncoder(w).Encode(map[string]any{"ok": true, "path": p, "sessions": n, "want": len(sids)})
}

// zip을 받아 세션 기록을 Claude 폴더에 풀고, data.json 내용을 돌려준다 (화면이 그걸 저장한다)
func handleBackupLoad(w http.ResponseWriter, r *http.Request) {
	b, err := io.ReadAll(io.LimitReader(r.Body, 1<<30))
	if r.Method != "POST" || err != nil {
		http.Error(w, "bad", 400)
		return
	}
	zr, err := zip.NewReader(bytes.NewReader(b), int64(len(b)))
	if err != nil {
		http.Error(w, "대화 파일(zip)이 아니에요", 400)
		return
	}
	// 이 컴퓨터에서 부서장이 일하는 폴더들 (경로가 옛 컴퓨터와 달라도 세션을 찾게 그 폴더 이름으로도 넣는다)
	extra := map[string]bool{}
	for _, d := range r.URL.Query()["dir"] {
		if d = strings.TrimSpace(d); d != "" {
			extra[claudeSlug(expand(d))] = true
		}
	}
	dirs := claudeDirs()
	var data []byte
	n := 0
	for _, zf := range zr.File {
		name := filepath.ToSlash(zf.Name)
		if name == "data.json" {
			if rc, e := zf.Open(); e == nil {
				data, _ = io.ReadAll(io.LimitReader(rc, 64<<20))
				rc.Close()
			}
			continue
		}
		parts := strings.Split(name, "/")
		if len(parts) != 4 || parts[0] != "sessions" || dirs[parts[1]] == "" || !strings.HasSuffix(parts[3], ".jsonl") {
			continue
		}
		slug, sid := parts[2], strings.TrimSuffix(parts[3], ".jsonl")
		if !sidRe.MatchString(sid) || strings.ContainsAny(slug, `/\:`) || strings.Contains(slug, "..") || slug == "" {
			continue
		}
		rc, e := zf.Open()
		if e != nil {
			continue
		}
		content, _ := io.ReadAll(io.LimitReader(rc, 512<<20))
		rc.Close()
		targets := map[string]bool{slug: true}
		for s := range extra {
			targets[s] = true
		}
		for s := range targets {
			td := filepath.Join(dirs[parts[1]], "projects", s)
			os.MkdirAll(td, 0o755)
			dst := filepath.Join(td, sid+".jsonl")
			if st, e := os.Stat(dst); e == nil && st.Size() >= int64(len(content)) {
				continue // 이 컴퓨터에 더 긴(더 새로운) 기록이 이미 있으면 덮어쓰지 않는다
			}
			if os.WriteFile(dst, content, 0o644) == nil {
				n++
			}
		}
	}
	if !json.Valid(data) || len(data) < 10 {
		http.Error(w, "대화 파일 안에 대화 기록이 없어요", 400)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Sessions", strings.TrimSpace(strings.Repeat(" ", 0)+itoa(n)))
	w.Write(data)
}

func itoa(n int) string { b, _ := json.Marshal(n); return string(b) }
