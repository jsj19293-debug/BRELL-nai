package main

// 휴대폰 전용 알림 (웹 푸시).
// 휴대폰 화면이 알림을 켜면 구독 주소를 PC에 맡긴다. PC 메신저 화면이 「답이 왔다」를 알리면
// PC가 구독 주소마다 빈 푸시를 보내고, 휴대폰의 서비스 워커가 /api/push/latest 로 내용을 받아 알림을 띄운다.
// 내용을 푸시에 싣지 않으므로 암호화가 필요 없고, 글은 열쇠 쿠키가 있는 휴대폰만 가져갈 수 있다.

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"math/big"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

type pushSub struct {
	Endpoint string `json:"endpoint"`
	Seen     int64  `json:"seen"` // 이 휴대폰이 받아 간 마지막 알림 번호
	At       int64  `json:"at"`
}

type pushNote struct {
	N     int64  `json:"n"`
	Title string `json:"title"`
	Body  string `json:"body"`
	Room  string `json:"room"`
	At    int64  `json:"at"`
}

var (
	pushMu    sync.Mutex
	pushKeyD  []byte // VAPID 개인 키 (P-256)
	pushSubs  []*pushSub
	pushNotes []pushNote
	pushSeq   int64
	pushReady bool
)

func pushPath() string { return filepath.Join(dataDir(), "push.json") }

func pushLoad() {
	if pushReady {
		return
	}
	pushReady = true
	var st struct {
		Key  string     `json:"key"`
		Subs []*pushSub `json:"subs"`
		Seq  int64      `json:"seq"`
	}
	if b, err := os.ReadFile(pushPath()); err == nil {
		json.Unmarshal(b, &st)
	}
	if d, err := base64.RawURLEncoding.DecodeString(st.Key); err == nil && len(d) == 32 {
		pushKeyD = d
	} else {
		k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		if err == nil {
			pushKeyD = k.D.FillBytes(make([]byte, 32))
		}
	}
	pushSubs, pushSeq = st.Subs, st.Seq
	pushSave()
}

func pushSave() {
	b, _ := json.Marshal(map[string]any{"key": base64.RawURLEncoding.EncodeToString(pushKeyD), "subs": pushSubs, "seq": pushSeq})
	os.WriteFile(pushPath(), b, 0o600)
}

func pushPriv() *ecdsa.PrivateKey {
	c := elliptic.P256()
	k := &ecdsa.PrivateKey{D: new(big.Int).SetBytes(pushKeyD)}
	k.PublicKey.Curve = c
	k.PublicKey.X, k.PublicKey.Y = c.ScalarBaseMult(pushKeyD)
	return k
}

func pushPub() string {
	k := pushPriv()
	return base64.RawURLEncoding.EncodeToString(elliptic.Marshal(k.Curve, k.X, k.Y))
}

// VAPID 서명 (RFC 8292)
func pushJWT(aud string) (string, error) {
	enc := base64.RawURLEncoding
	rcMu.Lock()
	host := rc.Host
	rcMu.Unlock()
	sub := "https://" + host
	if host == "" {
		sub = "https://localhost"
	}
	h, _ := json.Marshal(map[string]string{"typ": "JWT", "alg": "ES256"})
	c, _ := json.Marshal(map[string]any{"aud": aud, "exp": time.Now().Add(12 * time.Hour).Unix(), "sub": sub})
	in := enc.EncodeToString(h) + "." + enc.EncodeToString(c)
	sum := sha256.Sum256([]byte(in))
	r, s, err := ecdsa.Sign(rand.Reader, pushPriv(), sum[:])
	if err != nil {
		return "", err
	}
	sig := append(r.FillBytes(make([]byte, 32)), s.FillBytes(make([]byte, 32))...)
	return in + "." + enc.EncodeToString(sig), nil
}

func pushOne(ep string) int {
	u, err := url.Parse(ep)
	if err != nil || u.Scheme != "https" {
		return 0
	}
	jwt, err := pushJWT(u.Scheme + "://" + u.Host)
	if err != nil {
		return 0
	}
	pushMu.Lock()
	pub := pushPub()
	pushMu.Unlock()
	req, _ := http.NewRequest("POST", ep, nil)
	req.Header.Set("Authorization", "vapid t="+jwt+", k="+pub)
	req.Header.Set("TTL", "86400")
	req.Header.Set("Urgency", "high")
	req.ContentLength = 0
	cl := &http.Client{Timeout: 15 * time.Second}
	resp, err := cl.Do(req)
	if err != nil {
		return 0
	}
	resp.Body.Close()
	return resp.StatusCode
}

// GET /api/push/key: 휴대폰이 구독할 때 쓰는 공개 키
// POST /api/push/sub {endpoint, off}: 구독 저장(off면 지움)
// GET /api/push/latest?ep=: 이 휴대폰이 아직 안 받은 알림
// POST /api/push/send {title, body, room}: PC 화면이 알림을 보낸다 (PC에서만)
func handlePush(w http.ResponseWriter, r *http.Request) {
	pushMu.Lock()
	pushLoad()
	pushMu.Unlock()
	w.Header().Set("Cache-Control", "no-store")
	switch strings.TrimPrefix(r.URL.Path, "/api/push/") {
	case "key":
		pushMu.Lock()
		k := pushPub()
		pushMu.Unlock()
		json.NewEncoder(w).Encode(map[string]string{"key": k})
	case "sub":
		var q struct {
			Endpoint string `json:"endpoint"`
			Off      bool   `json:"off"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<14)).Decode(&q) != nil || !strings.HasPrefix(q.Endpoint, "https://") {
			http.Error(w, "bad", 400)
			return
		}
		pushMu.Lock()
		out := pushSubs[:0]
		for _, s := range pushSubs {
			if s.Endpoint != q.Endpoint {
				out = append(out, s)
			}
		}
		pushSubs = out
		if !q.Off {
			pushSubs = append(pushSubs, &pushSub{Endpoint: q.Endpoint, Seen: pushSeq, At: time.Now().Unix()})
		}
		pushSave()
		n := len(pushSubs)
		pushMu.Unlock()
		json.NewEncoder(w).Encode(map[string]any{"ok": true, "subs": n})
	case "latest":
		ep := r.URL.Query().Get("ep")
		pushMu.Lock()
		var s *pushSub
		for _, x := range pushSubs {
			if x.Endpoint == ep {
				s = x
			}
		}
		res := []pushNote{}
		for _, n := range pushNotes {
			if s == nil || n.N > s.Seen {
				res = append(res, n)
			}
		}
		if s == nil && len(res) > 1 {
			res = res[len(res)-1:]
		}
		if s != nil {
			s.Seen = pushSeq
			pushSave()
		}
		pushMu.Unlock()
		json.NewEncoder(w).Encode(map[string]any{"notes": res})
	case "send":
		if isRemote(r) || r.Method != "POST" {
			http.Error(w, "forbidden", 403)
			return
		}
		var q pushNote
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&q) != nil {
			http.Error(w, "bad", 400)
			return
		}
		q.Title, q.Body = cutRunes(q.Title, 60), cutRunes(q.Body, 160)
		pushMu.Lock()
		pushSeq++
		q.N, q.At = pushSeq, time.Now().UnixMilli()
		pushNotes = append(pushNotes, q)
		if len(pushNotes) > 30 {
			pushNotes = pushNotes[len(pushNotes)-30:]
		}
		eps := []string{}
		for _, s := range pushSubs {
			eps = append(eps, s.Endpoint)
		}
		pushSave()
		pushMu.Unlock()
		go func() {
			gone := map[string]bool{}
			for _, ep := range eps {
				if c := pushOne(ep); c == 404 || c == 410 { // 휴대폰에서 알림을 끄거나 앱을 지운 구독
					gone[ep] = true
				}
			}
			if len(gone) > 0 {
				pushMu.Lock()
				out := pushSubs[:0]
				for _, s := range pushSubs {
					if !gone[s.Endpoint] {
						out = append(out, s)
					}
				}
				pushSubs = out
				pushSave()
				pushMu.Unlock()
			}
		}()
		json.NewEncoder(w).Encode(map[string]any{"ok": true, "subs": len(eps), "n": strconv.FormatInt(q.N, 10)})
	default:
		http.NotFound(w, r)
	}
}

func cutRunes(s string, n int) string {
	r := []rune(s)
	if len(r) > n {
		return string(r[:n-1]) + "…"
	}
	return s
}
