package main

import (
	"os"
	"path/filepath"
	"regexp"
	"time"
)

// 손으로 넣은 화면 덮어쓰기 파일(web\index.html)이 이 exe보다 옛 판이면 켤 때 스스로 보관 이름으로 바꾼다.
// → GitHub에서 새 판을 받기만 하면 exe 안의 새 화면이 뜬다(손으로 파일 이름을 바꿀 필요 없음). 파일은 지우지 않는다.
var webVerRe = regexp.MustCompile(`const VER='(브렐 메신저 [0-9.]+)'`)

func retireOldWeb() {
	p := filepath.Join(webDir(), "index.html")
	b, err := os.ReadFile(p)
	if err != nil {
		return
	}
	m := webVerRe.FindSubmatch(b)
	if m == nil || !newer(version, string(m[1])) {
		return
	}
	dst := filepath.Join(webDir(), "index_보관_"+string(verNumsStr(string(m[1])))+"_"+time.Now().Format("20060102-150405")+".html")
	os.Rename(p, dst)
}

func verNumsStr(s string) string {
	if f := regexp.MustCompile(`[0-9.]+$`).FindString(s); f != "" {
		return f
	}
	return "old"
}
