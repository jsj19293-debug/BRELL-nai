package main

import (
	"bufio"
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// 메신저 창(디버깅 포트 9223)을 직접 다루는 아주 작은 CDP 클라이언트.
// 🔔 알림은 이 창(메신저 전용 프로필)에 로그인해 둔 사이트를 보이지 않는 창에서 읽는다 — Chrome 확장이 필요 없다.

type cdpConn struct {
	c    net.Conn
	r    *bufio.Reader
	mu   sync.Mutex
	seq  int64
	wait map[int64]chan json.RawMessage
	wmu  sync.Mutex
	dead chan struct{}
}

func cdpBrowserWS() (string, error) {
	cl := &http.Client{Timeout: 5 * time.Second}
	res, err := cl.Get("http://127.0.0.1:9223/json/version")
	if err != nil {
		return "", errors.New("메신저 창이 꺼져 있어요")
	}
	defer res.Body.Close()
	var v struct {
		WS string `json:"webSocketDebuggerUrl"`
	}
	json.NewDecoder(res.Body).Decode(&v)
	if v.WS == "" {
		return "", errors.New("메신저 창 연결 주소를 못 받았어요")
	}
	return v.WS, nil
}

func cdpDial() (*cdpConn, error) {
	ws, err := cdpBrowserWS()
	if err != nil {
		return nil, err
	}
	u, err := url.Parse(ws)
	if err != nil {
		return nil, err
	}
	c, err := net.DialTimeout("tcp", u.Host, 5*time.Second)
	if err != nil {
		return nil, err
	}
	kb := make([]byte, 16)
	rand.Read(kb)
	key := base64.StdEncoding.EncodeToString(kb)
	fmt.Fprintf(c, "GET %s HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n", u.RequestURI(), u.Host, key)
	r := bufio.NewReaderSize(c, 1<<20)
	line, err := r.ReadString('\n')
	if err != nil || !strings.Contains(line, "101") {
		c.Close()
		return nil, errors.New("메신저 창 연결 실패")
	}
	for {
		l, err := r.ReadString('\n')
		if err != nil {
			c.Close()
			return nil, err
		}
		if l == "\r\n" {
			break
		}
	}
	cc := &cdpConn{c: c, r: r, wait: map[int64]chan json.RawMessage{}, dead: make(chan struct{})}
	go cc.readLoop()
	return cc, nil
}

func (cc *cdpConn) Close() { cc.c.Close() }

func (cc *cdpConn) writeText(b []byte) error {
	cc.wmu.Lock()
	defer cc.wmu.Unlock()
	h := []byte{0x81}
	n := len(b)
	switch {
	case n < 126:
		h = append(h, byte(0x80|n))
	case n < 65536:
		h = append(h, 0x80|126, byte(n>>8), byte(n))
	default:
		h = append(h, 0x80|127)
		var l [8]byte
		binary.BigEndian.PutUint64(l[:], uint64(n))
		h = append(h, l[:]...)
	}
	m := make([]byte, 4)
	rand.Read(m)
	h = append(h, m...)
	p := make([]byte, n)
	for i := range b {
		p[i] = b[i] ^ m[i%4]
	}
	_, err := cc.c.Write(append(h, p...))
	return err
}

func (cc *cdpConn) readFrame() ([]byte, error) {
	var msg []byte
	for {
		var h [2]byte
		if _, err := io.ReadFull(cc.r, h[:]); err != nil {
			return nil, err
		}
		fin, op := h[0]&0x80 != 0, h[0]&0x0f
		n := int64(h[1] & 0x7f)
		if n == 126 {
			var l [2]byte
			io.ReadFull(cc.r, l[:])
			n = int64(binary.BigEndian.Uint16(l[:]))
		} else if n == 127 {
			var l [8]byte
			io.ReadFull(cc.r, l[:])
			n = int64(binary.BigEndian.Uint64(l[:]))
		}
		var mask [4]byte
		if h[1]&0x80 != 0 {
			io.ReadFull(cc.r, mask[:])
		}
		p := make([]byte, n)
		if _, err := io.ReadFull(cc.r, p); err != nil {
			return nil, err
		}
		if h[1]&0x80 != 0 {
			for i := range p {
				p[i] ^= mask[i%4]
			}
		}
		if op == 8 {
			return nil, io.EOF
		}
		if op == 9 || op == 10 {
			continue
		}
		msg = append(msg, p...)
		if fin {
			return msg, nil
		}
	}
}

func (cc *cdpConn) readLoop() {
	defer close(cc.dead)
	for {
		b, err := cc.readFrame()
		if err != nil {
			return
		}
		var m struct {
			ID int64 `json:"id"`
		}
		if json.Unmarshal(b, &m) != nil || m.ID == 0 {
			continue
		}
		cc.mu.Lock()
		ch := cc.wait[m.ID]
		delete(cc.wait, m.ID)
		cc.mu.Unlock()
		if ch != nil {
			ch <- b
		}
	}
}

// 명령 하나를 보내고 결과(result)를 받는다
func (cc *cdpConn) call(session, method string, params any, timeout time.Duration) (json.RawMessage, error) {
	cc.mu.Lock()
	cc.seq++
	id := cc.seq
	ch := make(chan json.RawMessage, 1)
	cc.wait[id] = ch
	cc.mu.Unlock()
	req := map[string]any{"id": id, "method": method, "params": params}
	if session != "" {
		req["sessionId"] = session
	}
	b, _ := json.Marshal(req)
	if err := cc.writeText(b); err != nil {
		return nil, err
	}
	select {
	case raw := <-ch:
		var r struct {
			Result json.RawMessage `json:"result"`
			Error  *struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		json.Unmarshal(raw, &r)
		if r.Error != nil {
			return nil, errors.New(r.Error.Message)
		}
		return r.Result, nil
	case <-time.After(timeout):
		return nil, errors.New(method + " 시간 초과")
	case <-cc.dead:
		return nil, errors.New("메신저 창 연결이 끊겼어요")
	}
}

// 보이지 않게(최소화) 둘 창 하나를 만든다
type cdpPage struct {
	cc      *cdpConn
	target  string
	session string
}

func cdpNewPage(cc *cdpConn, url string, visible bool) (*cdpPage, error) {
	r, err := cc.call("", "Target.createTarget", map[string]any{"url": url, "newWindow": true, "background": !visible}, 15*time.Second)
	if err != nil {
		return nil, err
	}
	var t struct {
		TargetID string `json:"targetId"`
	}
	json.Unmarshal(r, &t)
	p := &cdpPage{cc: cc, target: t.TargetID}
	if !visible {
		if w, err := cc.call("", "Browser.getWindowForTarget", map[string]any{"targetId": t.TargetID}, 5*time.Second); err == nil {
			var wi struct {
				WindowID int `json:"windowId"`
			}
			json.Unmarshal(w, &wi)
			cc.call("", "Browser.setWindowBounds", map[string]any{"windowId": wi.WindowID, "bounds": map[string]any{"windowState": "minimized"}}, 5*time.Second)
		}
	}
	a, err := cc.call("", "Target.attachToTarget", map[string]any{"targetId": t.TargetID, "flatten": true}, 10*time.Second)
	if err != nil {
		return nil, err
	}
	var s struct {
		SessionID string `json:"sessionId"`
	}
	json.Unmarshal(a, &s)
	p.session = s.SessionID
	return p, nil
}

func (p *cdpPage) Close() {
	p.cc.call("", "Target.closeTarget", map[string]any{"targetId": p.target}, 5*time.Second)
}

// 주소를 열고 다 뜰 때까지 기다린다
func (p *cdpPage) Goto(url string) error {
	if _, err := p.cc.call(p.session, "Page.navigate", map[string]any{"url": url}, 20*time.Second); err != nil {
		return err
	}
	time.Sleep(800 * time.Millisecond)
	for i := 0; i < 50; i++ {
		v, err := p.Eval(`document.readyState`, 5*time.Second)
		if err == nil && string(v) == `"complete"` {
			return nil
		}
		time.Sleep(400 * time.Millisecond)
	}
	return nil
}

// 페이지 안에서 식을 돌려 값(JSON)을 받는다. Promise면 끝날 때까지 기다린다.
func (p *cdpPage) Eval(expr string, timeout time.Duration) (json.RawMessage, error) {
	r, err := p.cc.call(p.session, "Runtime.evaluate", map[string]any{"expression": expr, "awaitPromise": true, "returnByValue": true}, timeout)
	if err != nil {
		return nil, err
	}
	var v struct {
		Result struct {
			Value json.RawMessage `json:"value"`
		} `json:"result"`
		Exc *struct {
			Text string `json:"text"`
		} `json:"exceptionDetails"`
	}
	json.Unmarshal(r, &v)
	if v.Exc != nil {
		return nil, errors.New("페이지 스크립트 오류: " + v.Exc.Text)
	}
	return v.Result.Value, nil
}
