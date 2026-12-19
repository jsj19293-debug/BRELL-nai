package main

import (
	"archive/zip"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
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

var otherHome = regexp.MustCompile(`(?i)^[a-z]:[\\/]users[\\/][^\\/]+`)

// 옛 컴퓨터의 사용자 폴더 경로(C:\Users\다른이름\…)를 이 컴퓨터의 사용자 폴더로 바꾼다
func rehome(folder string) string {
	h, _ := os.UserHomeDir()
	if h != "" && otherHome.MatchString(folder) && !strings.HasPrefix(strings.ToLower(folder), strings.ToLower(h)) {
		return h + otherHome.ReplaceAllString(folder, "")
	}
	return folder
}

// 프로젝트 id → 작업 폴더 (기본 프로젝트는 PC 연결의 기본 폴더)
func backupFolders(data []byte) map[string]string {
	var d struct {
		Projs []struct {
			ID     string `json:"id"`
			Name   string `json:"name"`
			Folder string `json:"folder"`
		} `json:"projs"`
		PC struct {
			Cwd string `json:"cwd"`
		} `json:"pc"`
	}
	json.Unmarshal(data, &d)
	base := d.PC.Cwd
	if strings.TrimSpace(base) == "" {
		base = "~/brell-work"
	}
	out := map[string]string{"base": base}
	for _, p := range d.Projs {
		if !sidRe.MatchString(p.ID) && p.ID != "base" {
			if p.ID == "" || strings.ContainsAny(p.ID, `/\:.`) {
				continue
			}
		}
		if strings.TrimSpace(p.Folder) != "" {
			out[p.ID] = p.Folder
		} else if _, ok := out[p.ID]; !ok {
			out[p.ID] = base    // 기본 프로젝트
			if p.ID != "base" { // 폴더를 따로 정하지 않은 프로젝트는 기본 폴더 안 「프로젝트 이름」 폴더 (화면의 pfold와 같게)
				n := strings.TrimSpace(regexp.MustCompile(`[\\/:*?"<>|]`).ReplaceAllString(p.Name, "_"))
				if n == "" {
					n = p.ID
				}
				out[p.ID] = strings.TrimRight(base, `/\`) + "/" + n
			}
		}
	}
	return out
}

var packed = map[string]bool{".png": true, ".jpg": true, ".jpeg": true, ".webp": true, ".gif": true, ".zip": true, ".7z": true, ".rar": true, ".gz": true, ".mp4": true, ".webm": true, ".mov": true, ".mp3": true, ".alz": true, ".egg": true, ".pdf": true, ".docx": true, ".xlsx": true, ".pptx": true}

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
	var meta struct {
		Project string   `json:"project"`
		Skip    []string `json:"skip"`
		Projs   []struct {
			Name string `json:"name"`
		} `json:"projs"`
	}
	json.Unmarshal(b, &meta)
	label := "부서장-대화"
	if meta.Project != "" && len(meta.Projs) > 0 {
		label = "프로젝트-" + attachBad.ReplaceAllString(strings.TrimSpace(meta.Projs[0].Name), "_")
	}
	p := filepath.Join(dir, label+"-"+time.Now().Format("20060102-1504")+".zip")
	defer bkSet("", 0, 0)
	// 다 쓰기 전에는 .part 로 두었다가 끝나면 이름을 바꾼다 (중간에 끊겨도 깨진 zip이 남지 않게)
	f, err := os.Create(p + ".part")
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
	// 컨텍스트 폴더의 파일도 프로젝트별로 같이 담는다
	folders := backupFolders(b)
	if meta.Project != "" {
		folders = map[string]string{meta.Project: folders[meta.Project]}
	}
	skip := map[string]bool{}
	for _, d := range meta.Skip {
		skip[strings.ToLower(filepath.Clean(expand(d)))] = true
	}
	cn := 0
	for pid, folder := range folders {
		files, _ := os.ReadDir(ctxDir(folder))
		for _, fe := range files {
			if fe.IsDir() || !ctxSafeName(fe.Name()) {
				continue
			}
			in, e := os.Open(filepath.Join(ctxDir(folder), fe.Name()))
			if e != nil {
				continue
			}
			if fw, e := zw.Create("ctx/" + pid + "/" + fe.Name()); e == nil {
				io.Copy(fw, in)
				cn++
			}
			in.Close()
		}
	}
	// 작업 폴더(결과물·인수인계·메모)도 프로젝트별로 통째로 담는다. 같은 폴더를 두 번 담지 않는다.
	wn, skipped := 0, 0
	var total int64
	seen := map[string]bool{}
	var nfile int64
	for pid, folder := range folders {
		root := expand(folder)
		if seen[strings.ToLower(root)] {
			continue
		}
		seen[strings.ToLower(root)] = true
		filepath.Walk(root, func(path string, info os.FileInfo, err error) error {
			if err != nil {
				return nil
			}
			name := info.Name()
			if info.IsDir() {
				if name == ".git" || name == "node_modules" || name == ctxDirName && path != filepath.Join(root, ctxDirName) || (path != root && skip[strings.ToLower(filepath.Clean(path))]) {
					return filepath.SkipDir // 다른 프로젝트 폴더는 담지 않는다
				}
				return nil
			}
			if !info.Mode().IsRegular() {
				return nil
			}
			if info.Size() > 300<<20 || total+info.Size() > 4<<30 {
				skipped++
				return nil
			}
			rel, e := filepath.Rel(root, path)
			if e != nil {
				return nil
			}
			in, e := os.Open(path)
			if e != nil {
				return nil
			}
			defer in.Close()
			hd := &zip.FileHeader{Name: "work/" + pid + "/" + filepath.ToSlash(rel), Method: zip.Deflate}
			hd.Modified = info.ModTime()
			if packed[strings.ToLower(filepath.Ext(name))] {
				hd.Method = zip.Store // 이미 압축된 파일은 다시 압축하지 않는다 (저장이 몇 배 빨라짐)
			}
			if fw, e := zw.CreateHeader(hd); e == nil {
				io.Copy(fw, in)
				wn++
				total += info.Size()
				nfile++
				bkSet("save", total, nfile)
			}
			return nil
		})
	}
	if err := zw.Close(); err != nil {
		f.Close()
		os.Remove(p + ".part")
		http.Error(w, "저장 실패: "+err.Error(), 500)
		return
	}
	if err := f.Close(); err != nil {
		os.Remove(p + ".part")
		http.Error(w, "저장 실패: "+err.Error(), 500)
		return
	}
	os.Rename(p+".part", p)
	openFolder(dir)
	json.NewEncoder(w).Encode(map[string]any{"ok": true, "path": p, "sessions": n, "want": len(sids), "ctx": cn, "work": wn, "skipped": skipped})
}

// zip을 받아 세션 기록을 Claude 폴더에 풀고, data.json 내용을 돌려준다 (화면이 그걸 저장한다)
// 대화 파일 불러오기 진행률 (화면이 0.5초마다 물어본다)
var (
	bkMu   sync.Mutex
	bkProg = map[string]any{}
)

func bkSet(phase string, done, total int64) {
	bkMu.Lock()
	bkProg = map[string]any{"phase": phase, "done": done, "total": total}
	bkMu.Unlock()
}

func handleBackupProgress(w http.ResponseWriter, r *http.Request) {
	bkMu.Lock()
	defer bkMu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(bkProg)
}

type bkCounter struct {
	r           io.Reader
	done, total int64
}

func (c *bkCounter) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.done += int64(n)
	bkSet("recv", c.done, c.total)
	return n, err
}

func handleBackupLoad(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		http.Error(w, "bad", 400)
		return
	}
	defer bkSet("", 0, 0)
	tmp, err := os.CreateTemp("", "bureau-backup-*.zip")
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	defer os.Remove(tmp.Name())
	size, err := io.Copy(tmp, &bkCounter{r: io.LimitReader(r.Body, 8<<30), total: r.ContentLength})
	if err != nil {
		tmp.Close()
		http.Error(w, "bad", 400)
		return
	}
	defer tmp.Close()
	zr, err := zip.NewReader(tmp, size)
	if err != nil {
		http.Error(w, "대화 파일(zip)이 아니에요", 400)
		return
	}
	// 이 컴퓨터의 기본 작업 폴더 (화면이 보내는 첫 dir). 기본 프로젝트 세션은 여기에도 넣는다
	here := ""
	if ds := r.URL.Query()["dir"]; len(ds) > 0 {
		here = strings.TrimSpace(ds[0])
	}
	dirs := claudeDirs()
	var data []byte
	n := 0
	for _, zf := range zr.File {
		if filepath.ToSlash(zf.Name) == "data.json" {
			if rc, e := zf.Open(); e == nil {
				data, _ = io.ReadAll(io.LimitReader(rc, 64<<20))
				rc.Close()
			}
		}
	}
	if !json.Valid(data) || len(data) < 10 {
		http.Error(w, "대화 파일 안에 대화 기록이 없어요", 400)
		return
	}
	// 프로젝트 폴더가 옛 컴퓨터의 사용자 폴더면 이 컴퓨터 것으로 바꾼다
	var full map[string]any
	json.Unmarshal(data, &full)
	if ps, ok := full["projs"].([]any); ok {
		for _, x := range ps {
			if pm, ok := x.(map[string]any); ok {
				if f, _ := pm["folder"].(string); f != "" {
					pm["folder"] = rehome(f)
				}
			}
		}
	}
	if pcm, ok := full["pc"].(map[string]any); ok {
		if f, _ := pcm["cwd"].(string); f != "" {
			pcm["cwd"] = rehome(f)
		}
	}
	data, _ = json.Marshal(full)
	folders := backupFolders(data)
	// 세션마다 실제로 쓰는 폴더 한 곳에만 넣는다 (예전엔 모든 프로젝트 폴더에 복사해서 기록이 수십 배로 불었다)
	sidSlug := map[string]map[string]bool{}
	{
		var d struct {
			Rooms []struct {
				Sids map[string]string `json:"sids"`
			} `json:"rooms"`
		}
		json.Unmarshal(data, &d)
		for _, rm := range d.Rooms {
			for k, sid := range rm.Sids {
				pid := strings.SplitN(k, "#", 2)[0]
				f := folders[pid]
				if f == "" {
					f = folders["base"]
				}
				if sidSlug[sid] == nil {
					sidSlug[sid] = map[string]bool{}
				}
				sidSlug[sid][claudeSlug(expand(f))] = true
				if here != "" && (pid == "base" || f == folders["base"]) {
					sidSlug[sid][claudeSlug(expand(here))] = true
				}
			}
		}
	}
	var total, done int64
	for _, zf := range zr.File {
		total += int64(zf.UncompressedSize64)
	}
	cn, wn := 0, 0
	for _, zf := range zr.File {
		done += int64(zf.UncompressedSize64)
		bkSet("unzip", done, total)
		name := filepath.ToSlash(zf.Name)
		if name == "data.json" {
			continue
		}
		parts := strings.Split(name, "/")
		if len(parts) == 3 && parts[0] == "ctx" && folders[parts[1]] != "" && ctxSafeName(parts[2]) {
			if rc, e := zf.Open(); e == nil {
				content, _ := io.ReadAll(io.LimitReader(rc, 64<<20))
				rc.Close()
				td := ctxDir(folders[parts[1]])
				os.MkdirAll(td, 0o755)
				if os.WriteFile(filepath.Join(td, parts[2]), content, 0o644) == nil {
					cn++
				}
			}
			continue
		}
		if len(parts) >= 3 && parts[0] == "work" && folders[parts[1]] != "" {
			rel := filepath.FromSlash(strings.Join(parts[2:], "/"))
			root := expand(folders[parts[1]])
			dst := filepath.Join(root, rel)
			if strings.Contains(rel, "..") || !strings.HasPrefix(dst, root+string(os.PathSeparator)) {
				continue
			}
			if st, e := os.Stat(dst); e == nil && st.Size() == int64(zf.UncompressedSize64) {
				continue // 같은 파일이 이미 있다
			}
			rc, e := zf.Open()
			if e != nil {
				continue
			}
			os.MkdirAll(filepath.Dir(dst), 0o755)
			if out, e := os.Create(dst); e == nil {
				io.Copy(out, rc)
				out.Close()
				wn++
			}
			rc.Close()
			continue
		}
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
		for s := range sidSlug[sid] {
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
	w.Header().Set("X-Ctx", itoa(cn))
	w.Header().Set("X-Work", itoa(wn))
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Sessions", strings.TrimSpace(strings.Repeat(" ", 0)+itoa(n)))
	w.Write(data)
}

func itoa(n int) string { b, _ := json.Marshal(n); return string(b) }

// 세션을 이어 갈 때, 그 세션 기록이 지금 작업 폴더 쪽에 없고 다른 폴더 쪽(예전 작업 폴더)에만 있으면
// 지금 작업 폴더 쪽으로 복사해 둔다. 작업 폴더가 바뀌어도(3.14.33 프로젝트별 폴더) 하던 대화·기억을 그대로 이어 간다.
func ensureSessionHere(acct int, cwd, sid string) {
	cd := claudeDirs()["1"]
	if d := acctDir(acct); d != "" {
		cd = d
	}
	root := filepath.Join(cd, "projects")
	dst := filepath.Join(root, claudeSlug(cwd), sid+".jsonl")
	if _, err := os.Stat(dst); err == nil {
		return
	}
	best, size := "", int64(-1)
	ds, _ := os.ReadDir(root)
	for _, d := range ds {
		if !d.IsDir() {
			continue
		}
		p := filepath.Join(root, d.Name(), sid+".jsonl")
		if st, err := os.Stat(p); err == nil && st.Size() > size {
			best, size = p, st.Size()
		}
	}
	if best == "" {
		return
	}
	in, err := os.Open(best)
	if err != nil {
		return
	}
	defer in.Close()
	os.MkdirAll(filepath.Dir(dst), 0o755)
	out, err := os.Create(dst + ".part")
	if err != nil {
		return
	}
	_, err = io.Copy(out, in)
	out.Close()
	if err != nil {
		os.Remove(dst + ".part")
		return
	}
	os.Rename(dst+".part", dst)
}
