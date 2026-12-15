package main

import (
	"net/url"
	"strconv"
	"time"
)

// 바베챗 정확한 대화수: 「캐릭터 관리」 화면은 73만처럼 반올림해서 보여 주므로,
// 로그인 없이 열리는 바베챗 API에서 정확한 누적 대화수(chatCount)와 약 30분 간격 기록을 받는다.
// - 검색: babe-api.fastwrtn.com/babechat/search?search=브렐 → 공개 작품의 id·name·chatCount·creatorUserId
// - 기록: babe-api.fastwrtn.com/character?characterId={id}&period=month → 30일치 누적값 → 날짜별 처음·마지막 값을 채운다(어제·7일이 바로 나오게)
// 검색에 안 나오는 작품(비공개 등)은 예전처럼 Chrome으로 읽은 값을 쓴다.

const (
	monBabeAPI      = "https://babe-api.fastwrtn.com"
	monBabeNick     = "브렐"
	monBabeCreator  = "05E1069A"
	monBabeHistEach = 6 * time.Hour // 30일치 기록은 무거우니 6시간에 한 번만 다시 받는다
)

var monBabeHistAt = map[string]time.Time{}

type monBabeHit struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	ChatCount int64  `json:"chatCount"`
	Creator   string `json:"creatorUserId"`
}

// 정확한 값을 읽은 작품 제목들을 돌려준다(Chrome으로 읽은 값이 이 작품들을 덮지 않게). 못 읽었으면 nil.
func monBabeHTTP() map[string]bool {
	hits := []monBabeHit{}
	for off := 0; off < 500; off += 50 {
		var res struct {
			Data []monBabeHit `json:"data"`
		}
		u := monBabeAPI + "/babechat/search?search=" + url.QueryEscape(monBabeNick) + "&sort=popular&limit=50&offset=" + strconv.Itoa(off) + "&isSafetyEnabled=false"
		if monGetJSON(u, &res) != nil {
			if off == 0 {
				return nil
			}
			break
		}
		for _, x := range res.Data {
			if x.Creator == monBabeCreator && x.ID != "" && x.Name != "" && x.ChatCount > 0 {
				hits = append(hits, x)
			}
		}
		if len(res.Data) < 50 {
			break
		}
	}
	if len(hits) == 0 {
		return nil
	}
	works := []monWorkIn{}
	got := map[string]bool{}
	for _, h := range hits {
		// 예전 기록과 이어지게 작품 키는 지금처럼 제목으로 둔다
		works = append(works, monWorkIn{ID: h.Name, Title: h.Name, URL: "https://babechat.ai/character/my", Chats: h.ChatCount})
		got[h.Name] = true
	}
	monApply("babe", works, nil, "")
	for _, h := range hits {
		if time.Since(monBabeHistAt[h.ID]) < monBabeHistEach {
			continue
		}
		var res struct {
			Data []struct {
				Datas []struct {
					ChatCount int64  `json:"chatCount"`
					CreatedAt string `json:"createdAt"`
				} `json:"datas"`
			} `json:"data"`
		}
		if monGetJSON(monBabeAPI+"/character?characterId="+url.QueryEscape(h.ID)+"&period=month", &res) != nil || len(res.Data) == 0 {
			continue
		}
		pts := []monPoint{}
		for _, x := range res.Data[0].Datas {
			t, err := time.Parse(time.RFC3339, x.CreatedAt)
			if err != nil || x.ChatCount <= 0 {
				continue
			}
			pts = append(pts, monPoint{t, x.ChatCount})
		}
		if monBackfill("babe", h.Name, pts) {
			monBabeHistAt[h.ID] = time.Now()
		}
	}
	return got
}

type monPoint struct {
	At    time.Time
	Chats int64
}

// 사이트가 준 시간별 누적값으로 날짜별 처음·마지막 값을 채운다. 오늘 값은 지금 읽은 값보다 작으면 건드리지 않는다.
func monBackfill(plat, id string, pts []monPoint) bool {
	if len(pts) == 0 {
		return false
	}
	monMu.Lock()
	defer monMu.Unlock()
	d := monLoad()
	mw := d.Works[plat+":"+id]
	if mw == nil {
		return false
	}
	first, last := map[string]int64{}, map[string]int64{}
	firstAt, lastAt := map[string]time.Time{}, map[string]time.Time{}
	for _, p := range pts {
		day := monDay(p.At)
		if t, ok := firstAt[day]; !ok || p.At.Before(t) {
			firstAt[day], first[day] = p.At, p.Chats
		}
		if t, ok := lastAt[day]; !ok || p.At.After(t) {
			lastAt[day], last[day] = p.At, p.Chats
		}
	}
	today := monDay(time.Now())
	for day, v := range last {
		if day == today {
			if cur, ok := mw.Days[day]; !ok || cur < v {
				mw.Days[day] = v
			}
		} else {
			mw.Days[day] = v
		}
		mw.First[day] = first[day]
	}
	mw.Approx = false
	monSave()
	return true
}
