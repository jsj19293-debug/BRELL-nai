package main

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// 저장 방식(3.14.71~): 부서장은 프로젝트 폴더에서 같이 일하지 않고, 부서장마다·프로젝트마다·세션마다 자기 폴더에서 일한다.
//
//	<작업 폴더 옆>/brell-세션/<프로젝트>/<부서장>/<날짜-시각>/   ← 그 세션의 작업 폴더(처음엔 비어 있다)
//	  컨텍스트            → 프로젝트 폴더의 「컨텍스트」로 가는 연결(복사가 아니다: 고치면 프로젝트 컨텍스트가 고쳐진다)
//	  .brell-messenger    → 기본 사항·스킬 파일(실행할 때마다 새로 쓴다)
//
// 리셋하면 그 부서장은 새 날짜-시각 폴더에서 새 세션으로 시작하고, 옛 폴더는 통째로 brell-리셋보관으로 옮긴다(지우지 않는다).
const sessSeg = "brell-세션"
const archSeg = "brell-리셋보관"

// 세션 폴더 안에 프로젝트 컨텍스트 폴더로 가는 연결을 만든다. 이미 있으면 그대로 둔다.
func linkCtx(cwd, home string) bool {
	link, target := filepath.Join(cwd, ctxDirName), ctxDir(home)
	if _, err := os.Lstat(link); err == nil {
		return true
	}
	if os.MkdirAll(target, 0o755) != nil {
		return false
	}
	if runtime.GOOS == "windows" {
		c := exec.Command("cmd", "/c", "mklink", "/J", link, target) // 폴더 연결(junction): 관리자 권한이 필요 없다
		hide(c)
		if c.Run() == nil {
			if _, err := os.Stat(link); err == nil {
				return true
			}
		}
	}
	if os.Symlink(target, link) == nil {
		return true
	}
	return false
}

func hasSeg(p, seg string) int {
	parts := strings.Split(filepath.ToSlash(p), "/")
	for i, x := range parts {
		if x == seg {
			return i
		}
	}
	return -1
}

func uniq(dst string) string {
	if _, err := os.Lstat(dst); err != nil {
		return dst
	}
	return dst + "-" + time.Now().Format("150405.000")
}

// 옛 세션 폴더(또는 그 위의 부서장·프로젝트 폴더)를 보관 자리로 옮긴다. brell-세션 아래의 것만 옮긴다.
func retireDir(dir string) (string, bool) {
	dir = expand(dir)
	parts := strings.Split(filepath.ToSlash(dir), "/")
	i := hasSeg(dir, sessSeg)
	if i < 1 || i >= len(parts)-1 { // brell-세션 자체나 그 밖은 건드리지 않는다
		return "", false
	}
	if st, err := os.Lstat(dir); err != nil || !st.IsDir() {
		return "", true // 없으면 옮길 것도 없다
	}
	// 이 폴더 아래 세션 폴더들의 Claude 기록 폴더(메모리 포함)도 같이 치운다: 그 폴더에서 다시 일할 일이 없다
	var subs []string
	filepath.WalkDir(dir, func(p string, e os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if e.Name() == ctxDirName {
			os.Remove(p) // 연결만 뗀다(연결이 아니라 진짜 폴더면 비어 있지 않아 안 지워진다)
			subs = append(subs, filepath.Dir(p))
			if e.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if e.IsDir() && e.Name() == ".brell-messenger" {
			subs = append(subs, filepath.Dir(p))
			return filepath.SkipDir
		}
		return nil
	})
	root := filepath.FromSlash(strings.Join(parts[:i], "/"))
	if root == "" || strings.HasSuffix(root, ":") {
		root += string(filepath.Separator)
	}
	dst := uniq(filepath.Join(append([]string{root, archSeg}, parts[i+1:]...)...))
	os.MkdirAll(filepath.Dir(dst), 0o755)
	if os.Rename(dir, dst) != nil {
		return "", false
	}
	seen := map[string]bool{}
	for _, s := range append(subs, dir) {
		if seen[s] {
			continue
		}
		seen[s] = true
		for key, cd := range claudeDirs() {
			pd := filepath.Join(cd, "projects", claudeSlug(s))
			if _, err := os.Stat(pd); err == nil {
				to := uniq(filepath.Join(dst, "_Claude 기록", "계정"+key, filepath.Base(pd)))
				os.MkdirAll(filepath.Dir(to), 0o755)
				os.Rename(pd, to)
			}
		}
	}
	return dst, true
}

// 프로젝트 삭제: 메신저가 만든 자리(<작업 폴더>/<프로젝트 이름>)에 있는 프로젝트 폴더만 보관 자리로 옮긴다.
func retireProj(dir string) (string, bool) {
	dir = expand(dir)
	h, _ := os.UserHomeDir()
	par := filepath.Dir(dir)
	if dir == h || par == dir || filepath.Dir(par) == par || par == h || hasSeg(dir, sessSeg) >= 0 || hasSeg(dir, archSeg) >= 0 {
		return "", false
	}
	if st, err := os.Lstat(dir); err != nil || !st.IsDir() {
		return "", true
	}
	dst := uniq(filepath.Join(filepath.Dir(par), archSeg, "_프로젝트 폴더", filepath.Base(dir)+" "+time.Now().Format("20060102-150405")))
	os.MkdirAll(filepath.Dir(dst), 0o755)
	if os.Rename(dir, dst) != nil {
		return "", false
	}
	for key, cd := range claudeDirs() {
		pd := filepath.Join(cd, "projects", claudeSlug(dir))
		if _, err := os.Stat(pd); err == nil {
			to := uniq(filepath.Join(dst, "_Claude 기록", "계정"+key))
			os.MkdirAll(filepath.Dir(to), 0o755)
			os.Rename(pd, to)
		}
	}
	return dst, true
}

// POST /api/cli/retire {room, dirs:[옛 세션 폴더…], proj:"지울 프로젝트 폴더"} → {ok, moved:[옮겨 간 자리…], left}
func handleRetire(w http.ResponseWriter, r *http.Request) {
	var q struct {
		Room string   `json:"room"`
		Dirs []string `json:"dirs"`
		Proj string   `json:"proj"`
	}
	if r.Method != "POST" || json.NewDecoder(io.LimitReader(r.Body, 1<<18)).Decode(&q) != nil || len(q.Dirs) > 200 {
		http.Error(w, "bad", 400)
		return
	}
	moved, left := []string{}, 0
	do := func(dst string, ok bool) {
		if !ok {
			left++
		} else if dst != "" {
			moved = append(moved, dst)
		}
	}
	for _, d := range q.Dirs {
		if strings.TrimSpace(d) != "" {
			do(retireDir(d))
		}
	}
	if strings.TrimSpace(q.Proj) != "" {
		do(retireProj(q.Proj))
	}
	wlog("치움 %s 옛 폴더 %d개를 보관으로 옮김, 못 옮김 %d개", q.Room, len(moved), left)
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	json.NewEncoder(w).Encode(map[string]any{"ok": left == 0, "moved": moved, "left": left})
}

// GET /api/own?root=<개인 컨텍스트/프로젝트 id> → {부서장 id: {dir, files}} : 이 프로젝트에서 부서장마다 가진 개인 컨텍스트 파일 목록
func handleOwn(w http.ResponseWriter, r *http.Request) {
	out := map[string]any{}
	root := expand(r.URL.Query().Get("root"))
	if hasSeg(root, sessSeg) >= 1 {
		ents, _ := os.ReadDir(root)
		for _, e := range ents {
			if !e.IsDir() {
				continue
			}
			d := filepath.Join(root, e.Name(), ctxDirName)
			if fs := listCtxIn(d); len(fs) > 0 {
				out[e.Name()] = map[string]any{"dir": d, "files": fs}
			}
		}
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(out)
}

// 리셋으로 보관 자리(brell-리셋보관)로 옮겨진 세션 폴더의 파일 찾기:
// 옛 답에 적힌 경로(brell-세션/…)에 파일이 없으면, 같은 자리의 보관 폴더에서 찾는다.
// 보관할 때 같은 이름이 이미 있으면 폴더 이름 뒤에 「-시각」이 붙으므로 그런 폴더도 같이 본다.
func archivedFile(full string) string {
	parts := strings.Split(filepath.ToSlash(full), "/")
	i := hasSeg(full, sessSeg)
	if i < 1 || i >= len(parts)-1 {
		return ""
	}
	root := filepath.FromSlash(strings.Join(parts[:i], "/"))
	if root == "" || strings.HasSuffix(root, ":") {
		root += string(filepath.Separator)
	}
	var find func(dir string, rest []string) string
	find = func(dir string, rest []string) string {
		if len(rest) == 1 {
			p := filepath.Join(dir, rest[0])
			if st, err := os.Stat(p); err == nil && !st.IsDir() {
				return p
			}
			return ""
		}
		es, err := os.ReadDir(dir)
		if err != nil {
			return ""
		}
		for _, e := range es {
			if e.IsDir() && (e.Name() == rest[0] || strings.HasPrefix(e.Name(), rest[0]+"-")) {
				if p := find(filepath.Join(dir, e.Name()), rest[1:]); p != "" {
					return p
				}
			}
		}
		return ""
	}
	return find(filepath.Join(root, archSeg), parts[i+1:])
}

// 답에 파일 이름만(또는 폴더 일부만) 적힌 경우 찾기. PC 기록으로 확인한 꼴:
//
//	`img\logo.png`                (자기 세션 폴더의 하위 폴더 안에 있음)
//	`…\캔바_표지\움짤\a.webp`      (앞을 줄임표로 줄여 적음)
//	`문하린-harin\2026…\보기.html`  (자기 폴더 이름부터 적음)
//	`투명로고.png`                 (같은 프로젝트의 다른 부서장 폴더에 있음)
//
// 찾는 순서: 그 답의 세션 폴더 → 같은 프로젝트의 세션 폴더들 → 프로젝트 폴더 → 같은 프로젝트의 보관 폴더.
// 한 곳에서 여러 개가 맞으면 가장 최근에 고친 파일. 다른 프로젝트의 폴더는 보지 않는다.
type fent struct {
	low  string // 비교용(소문자, /)
	real string
	mod  time.Time
}
type fidx struct {
	at    time.Time
	files []fent
}

var (
	fidxMu  sync.Mutex
	fidxMap = map[string]*fidx{}
)

func fileIndex(root string) []fent {
	root = filepath.Clean(root)
	h, _ := os.UserHomeDir()
	if rel, err := filepath.Rel(h, root); err != nil || rel == "." || strings.HasPrefix(rel, "..") {
		return nil // 사용자 폴더 전체나 그 밖은 훑지 않는다
	}
	fidxMu.Lock()
	defer fidxMu.Unlock()
	if x := fidxMap[root]; x != nil && time.Since(x.at) < 20*time.Second {
		return x.files
	}
	x := &fidx{}
	filepath.WalkDir(root, func(p string, e os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if e.IsDir() {
			if n := e.Name(); n == ".brell-messenger" || n == ".git" || n == "node_modules" {
				return filepath.SkipDir
			}
			return nil
		}
		if _, ok := fileTypes[strings.ToLower(filepath.Ext(p))]; !ok {
			return nil
		}
		if len(x.files) >= 60000 {
			return filepath.SkipAll
		}
		var mod time.Time
		if st, err := e.Info(); err == nil {
			mod = st.ModTime()
		}
		x.files = append(x.files, fent{strings.ToLower(filepath.ToSlash(p)), p, mod})
		return nil
	})
	x.at = time.Now()
	if len(fidxMap) > 40 {
		fidxMap = map[string]*fidx{}
	}
	fidxMap[root] = x
	return x.files
}

func findLoose(p, cwd, home, sess string) string {
	rel := strings.ReplaceAll(p, "\\", "/")
	for {
		t := strings.TrimLeft(rel, "/ ")
		t = strings.TrimPrefix(strings.TrimPrefix(strings.TrimPrefix(t, "…"), "..."), "./")
		if t == rel {
			break
		}
		rel = t
	}
	// 가운데를 줄임표로 줄인 경로(「강미란-miran\…\보기.html」)는 줄임표 뒤쪽만 가지고 찾는다
	for _, cut := range []string{"/…/", "/.../"} {
		if k := strings.LastIndex(rel, cut); k >= 0 {
			rel = rel[k+len(cut):]
		}
	}
	rel = strings.ToLower(rel)
	if rel == "" || strings.Contains(rel, "../") {
		return ""
	}
	var roots []string
	add := func(d string) {
		if d == "" {
			return
		}
		d = expand(d)
		for _, r := range roots {
			if r == d {
				return
			}
		}
		roots = append(roots, d)
	}
	add(cwd)
	parts := strings.Split(filepath.ToSlash(expand(cwd)), "/")
	i := hasSeg(expand(cwd), sessSeg)
	if i >= 1 && len(parts) > i+1 {
		add(filepath.FromSlash(strings.Join(parts[:i+2], "/"))) // 같은 프로젝트의 세션 폴더들
	}
	if hasSeg(expand(sess), sessSeg) >= 1 {
		add(sess) // 화면이 알려 준 이 프로젝트의 세션 폴더(그 답에 일한 폴더 기록이 없을 때)
	}
	add(home)
	if i >= 1 && len(parts) > i+1 {
		add(filepath.FromSlash(strings.Join(parts[:i], "/") + "/" + archSeg + "/" + parts[i+1]))
	}
	for _, root := range roots {
		var best *fent
		fs := fileIndex(root)
		for k := range fs {
			if strings.HasSuffix(fs[k].low, "/"+rel) && (best == nil || fs[k].mod.After(best.mod)) {
				best = &fs[k]
			}
		}
		if best != nil {
			return best.real
		}
	}
	// 이름 앞머리를 떼고 적은 경우(실제 「섹슈얼테일_신작 8권 … Ver0.3.html」을 「신작 8권 … Ver0.3.html」로 적음 — PC 기록으로 확인):
	// 파일 이름이 적힌 글자로 끝나고, 그 바로 앞 글자가 이름을 끊는 글자(_ - 빈칸 . · 괄호)일 때만 맞는 것으로 본다. 폴더 없이 이름만 적혔고 6자 이상일 때만.
	if !strings.Contains(rel, "/") && len([]rune(rel)) >= 6 {
		for _, root := range roots {
			var best *fent
			fs := fileIndex(root)
			for k := range fs {
				base := fs[k].low[strings.LastIndex(fs[k].low, "/")+1:]
				if !strings.HasSuffix(base, rel) || len(base) == len(rel) {
					continue
				}
				pre, _ := utf8.DecodeLastRuneInString(base[:len(base)-len(rel)])
				if strings.ContainsRune("_- .·()[]", pre) && (best == nil || fs[k].mod.After(best.mod)) {
					best = &fs[k]
				}
			}
			if best != nil {
				return best.real
			}
		}
	}
	return ""
}
