package main

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// Cloudflare R2에 이 컴퓨터에서 바로 올린다 (크기 제한 없이, 여러 파일을 동시에).
// 열쇠(Access Key)는 대표님이 메신저 설정 칸에 직접 넣고, 이 컴퓨터의 r2.json에만 둔다.

type r2Conf struct {
	Account string `json:"account"`
	Bucket  string `json:"bucket"`
	Public  string `json:"public"` // 공개 주소 앞부분 (예: https://brell.uk)
	Key     string `json:"key"`
	Secret  string `json:"secret"`
}

var r2Mu sync.Mutex

func r2Path() string { return filepath.Join(dataDir(), "r2.json") }

func r2Load() r2Conf {
	c := r2Conf{Account: "9d13cfb4a9110400c06eee32542b3000", Bucket: "brell7", Public: "https://brell.uk"}
	if b, err := os.ReadFile(r2Path()); err == nil {
		json.Unmarshal(b, &c)
	}
	return c
}

// GET: 설정(열쇠는 넣었는지만) · POST: 설정 저장 (빈 칸은 예전 값을 그대로 둔다)
func handleR2Config(w http.ResponseWriter, r *http.Request) {
	r2Mu.Lock()
	defer r2Mu.Unlock()
	c := r2Load()
	if r.Method == "POST" {
		var q r2Conf
		if json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&q) != nil {
			http.Error(w, "bad", 400)
			return
		}
		set := func(dst *string, v string) {
			if v = strings.TrimSpace(v); v != "" {
				*dst = v
			}
		}
		set(&c.Account, q.Account)
		set(&c.Bucket, q.Bucket)
		set(&c.Public, strings.TrimRight(strings.TrimSpace(q.Public), "/"))
		set(&c.Key, q.Key)
		set(&c.Secret, q.Secret)
		b, _ := json.Marshal(c)
		if err := os.WriteFile(r2Path(), b, 0o600); err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	json.NewEncoder(w).Encode(map[string]any{"account": c.Account, "bucket": c.Bucket, "public": c.Public, "hasKey": c.Key != "" && c.Secret != ""})
}

func r2Enc(p string) string {
	var b strings.Builder
	for _, c := range []byte(p) {
		if c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-' || c == '_' || c == '.' || c == '~' || c == '/' {
			b.WriteByte(c)
		} else {
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

func r2Hmac(k []byte, s string) []byte {
	h := hmac.New(sha256.New, k)
	h.Write([]byte(s))
	return h.Sum(nil)
}

var r2HTTP = &http.Client{Timeout: 30 * time.Minute}

// 파일 하나를 올린다 (S3 호환 PUT, 서명 v4, 본문은 서명하지 않음 → 큰 파일도 그대로 흘려보낸다)
func r2Put(ctx context.Context, c r2Conf, key string, body io.Reader, size int64, ctype string) error {
	host := c.Account + ".r2.cloudflarestorage.com"
	uri := "/" + r2Enc(c.Bucket) + "/" + r2Enc(key)
	now := time.Now().UTC()
	amz, day := now.Format("20060102T150405Z"), now.Format("20060102")
	canon := "PUT\n" + uri + "\n\nhost:" + host + "\nx-amz-content-sha256:UNSIGNED-PAYLOAD\nx-amz-date:" + amz + "\n\nhost;x-amz-content-sha256;x-amz-date\nUNSIGNED-PAYLOAD"
	hs := sha256.Sum256([]byte(canon))
	scope := day + "/auto/s3/aws4_request"
	sts := "AWS4-HMAC-SHA256\n" + amz + "\n" + scope + "\n" + hex.EncodeToString(hs[:])
	k := r2Hmac(r2Hmac(r2Hmac(r2Hmac([]byte("AWS4"+c.Secret), day), "auto"), "s3"), "aws4_request")
	sig := hex.EncodeToString(r2Hmac(k, sts))
	req, err := http.NewRequestWithContext(ctx, "PUT", "https://"+host+uri, body)
	if err != nil {
		return err
	}
	req.ContentLength = size
	req.Header.Set("x-amz-date", amz)
	req.Header.Set("x-amz-content-sha256", "UNSIGNED-PAYLOAD")
	req.Header.Set("Authorization", "AWS4-HMAC-SHA256 Credential="+c.Key+"/"+scope+", SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature="+sig)
	if ctype != "" {
		req.Header.Set("Content-Type", ctype)
	}
	res, err := r2HTTP.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 {
		b, _ := io.ReadAll(io.LimitReader(res.Body, 600))
		m := string(b)
		if i := strings.Index(m, "<Message>"); i >= 0 {
			m = m[i+9:]
			if j := strings.Index(m, "</Message>"); j >= 0 {
				m = m[:j]
			}
		}
		return fmt.Errorf("HTTP %d %s", res.StatusCode, strings.TrimSpace(m))
	}
	return nil
}

func r2Type(name string) string {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".webp":
		return "image/webp"
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".gif":
		return "image/gif"
	case ".svg":
		return "image/svg+xml"
	case ".mp4":
		return "video/mp4"
	case ".webm":
		return "video/webm"
	case ".mp3":
		return "audio/mpeg"
	case ".json":
		return "application/json"
	case ".html", ".htm":
		return "text/html; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".js":
		return "text/javascript; charset=utf-8"
	case ".txt", ".md":
		return "text/plain; charset=utf-8"
	}
	if t := mime.TypeByExtension(filepath.Ext(name)); t != "" {
		return t
	}
	return "application/octet-stream"
}

type r2Item struct {
	key  string
	size int64
	open func() (io.ReadCloser, error)
}

func r2Skip(name string) bool {
	b := path.Base(name)
	return b == "" || strings.HasPrefix(name, "__MACOSX/") || strings.Contains(name, "/__MACOSX/") || b == "Thumbs.db" || b == ".DS_Store" || b == "desktop.ini"
}

// 올릴 것(파일·폴더·zip)을 파일 목록으로 편다. zip은 풀지 않고 안의 파일을 바로 읽어 올린다.
func r2Collect(src, prefix string, unzip bool, closers *[]io.Closer) ([]r2Item, error) {
	st, err := os.Stat(src)
	if err != nil {
		return nil, errors.New("파일을 못 찾았어요: " + src)
	}
	items := []r2Item{}
	if st.IsDir() {
		filepath.Walk(src, func(p string, info os.FileInfo, err error) error {
			if err != nil || info.IsDir() {
				return nil
			}
			rel, _ := filepath.Rel(src, p)
			rel = filepath.ToSlash(rel)
			if r2Skip(rel) {
				return nil
			}
			pp := p
			items = append(items, r2Item{key: prefix + rel, size: info.Size(), open: func() (io.ReadCloser, error) { return os.Open(pp) }})
			return nil
		})
		return items, nil
	}
	if unzip && strings.EqualFold(filepath.Ext(src), ".zip") {
		zr, err := zip.OpenReader(src)
		if err != nil {
			return nil, errors.New("zip을 못 열었어요 (알집의 alz·egg는 안 돼요. zip으로 묶어 주세요)")
		}
		*closers = append(*closers, zr)
		for _, f := range zr.File {
			name := strings.ReplaceAll(f.Name, "\\", "/")
			if f.FileInfo().IsDir() || r2Skip(name) || strings.Contains(name, "..") {
				continue
			}
			if !utf8.ValidString(name) {
				return nil, errors.New("zip 안에 한글 이름이 깨진 파일이 있어요. 파일 이름을 영문·숫자로 바꾸거나 폴더째 올려 주세요: " + strings.ToValidUTF8(name, "?"))
			}
			ff := f
			items = append(items, r2Item{key: prefix + name, size: int64(f.UncompressedSize64), open: func() (io.ReadCloser, error) { return ff.Open() }})
		}
		return items, nil
	}
	items = append(items, r2Item{key: prefix + filepath.Base(src), size: st.Size(), open: func() (io.ReadCloser, error) { return os.Open(src) }})
	return items, nil
}

// POST /api/r2/upload
//   - JSON {paths:["C:\\...\\a.zip","C:\\...\\폴더"], prefix:"M12/", unzip:true}  ← 부서장이 쓰는 방식
//   - 또는 본문에 파일 그대로 + ?name=a.zip&prefix=M12/                           ← 화면에서 끌어다 놓기
//
// 진행 상황을 한 줄씩(JSON) 흘려보내고, 마지막 줄에 결과를 준다.
func handleR2Upload(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		http.Error(w, "POST", 405)
		return
	}
	c := r2Load()
	if c.Key == "" || c.Secret == "" {
		http.Error(w, "R2 열쇠가 아직 없어요. 메신저 「☁ R2」 창의 설정에 Access Key ID와 Secret Access Key를 넣어 주세요", 400)
		return
	}
	var q struct {
		Paths  []string `json:"paths"`
		Prefix string   `json:"prefix"`
		Unzip  *bool    `json:"unzip"`
	}
	var tmp string
	if name := r.URL.Query().Get("name"); name != "" {
		f, err := os.CreateTemp("", "r2up-*"+filepath.Ext(name))
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		tmp = f.Name()
		_, err = io.Copy(f, r.Body)
		f.Close()
		defer os.Remove(tmp)
		if err != nil {
			http.Error(w, "파일을 받다가 끊겼어요", 400)
			return
		}
		q.Prefix = r.URL.Query().Get("prefix")
		q.Paths = []string{tmp}
	} else if json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&q) != nil || len(q.Paths) == 0 {
		http.Error(w, "bad", 400)
		return
	}
	unzip := q.Unzip == nil || *q.Unzip
	prefix := strings.TrimLeft(strings.ReplaceAll(strings.TrimSpace(q.Prefix), "\\", "/"), "/")
	if prefix != "" && !strings.HasSuffix(prefix, "/") {
		prefix += "/"
	}
	closers := []io.Closer{}
	defer func() {
		for _, x := range closers {
			x.Close()
		}
	}()
	items := []r2Item{}
	for _, p := range q.Paths {
		src := p
		if src != tmp {
			src = expand(p)
		}
		it, err := r2Collect(src, prefix, unzip, &closers)
		if err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		// 화면에서 받은 임시 파일이 zip이 아니면 원래 이름으로 올린다
		if src == tmp && len(it) == 1 && !(unzip && strings.EqualFold(filepath.Ext(tmp), ".zip")) {
			it[0].key = prefix + filepath.Base(r.URL.Query().Get("name"))
		}
		items = append(items, it...)
	}
	if len(items) == 0 {
		http.Error(w, "올릴 파일이 없어요", 400)
		return
	}
	w.Header().Set("Content-Type", "application/x-ndjson; charset=utf-8")
	fl, _ := w.(http.Flusher)
	var wmu sync.Mutex
	emit := func(v any) {
		wmu.Lock()
		json.NewEncoder(w).Encode(v)
		if fl != nil {
			fl.Flush()
		}
		wmu.Unlock()
	}
	var total int64
	for _, it := range items {
		total += it.size
	}
	emit(map[string]any{"start": len(items), "bytes": total})
	type res struct {
		Key  string `json:"key"`
		URL  string `json:"url"`
		Size int64  `json:"size"`
		Err  string `json:"err,omitempty"`
	}
	out := make([]res, len(items))
	// 「중지」를 누르면(화면이 요청을 끊으면) 남은 파일은 보내지 않고, 올리던 파일도 바로 끊는다
	ctx := r.Context()
	ch := make(chan int)
	var wg sync.WaitGroup
	var done int
	var dmu sync.Mutex
	for n := 0; n < 8; n++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range ch {
				it := items[i]
				if ctx.Err() != nil {
					out[i] = res{Key: it.key, Size: it.size, Err: "중지함"}
					continue
				}
				var err error
				for try := 0; try < 3; try++ {
					var rc io.ReadCloser
					if rc, err = it.open(); err != nil {
						break
					}
					var body io.Reader = rc
					if it.size == 0 {
						body = bytes.NewReader(nil)
					}
					err = r2Put(ctx, c, it.key, body, it.size, r2Type(it.key))
					rc.Close()
					if err == nil || ctx.Err() != nil || strings.Contains(err.Error(), "HTTP 4") {
						break
					}
					time.Sleep(time.Duration(try+1) * time.Second)
				}
				o := res{Key: it.key, URL: c.Public + "/" + r2Enc(it.key), Size: it.size}
				if err != nil {
					o.Err = err.Error()
				}
				out[i] = o
				dmu.Lock()
				done++
				d := done
				dmu.Unlock()
				emit(map[string]any{"n": d, "of": len(items), "key": it.key, "err": o.Err})
			}
		}()
	}
	for i := range items {
		ch <- i
	}
	close(ch)
	wg.Wait()
	sort.Slice(out, func(a, b int) bool { return out[a].Key < out[b].Key })
	fail := 0
	for _, o := range out {
		if o.Err != "" {
			fail++
		}
	}
	emit(map[string]any{"done": true, "ok": len(out) - fail, "fail": fail, "stopped": ctx.Err() != nil, "files": out})
}
