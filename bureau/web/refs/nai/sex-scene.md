# `/섹스씬` NAI 4.5 섹스씬 프롬프트

`/섹스씬`, `/NAI 섹스씬`이면 켠다. 성인 섹스씬 장면 프롬프트(NAIS 씬 프리셋 한 장면 = 한 줄)를 낸다. 기준 자료: 제작자 NAIS 프리셋 15개(2026-12-06).

`nai.md` 절대규칙(오리지널만·작가/퀄리티/그림체 태그 금지·영어만·가중치 -3~3·성인만·교차검증)은 그대로 지킨다. 아래는 nai.md의 「배경 기본값」「프롬프트 구조」「출력 형식」「가중치 3~5곳」보다 우선한다.

## 작성 원칙

- **단부루 태그 우선.** 태그로 되는 것은 전부 태그. 단부루 위키에 없어도 뜻이 유추되는 영어 태그면 쓴다(예: `o-face`, `legs on shoulders`, `penis in pussy`, 검열 고정 태그). 위키에 없다는 이유로 빼거나 문장으로 풀지 않는다(제작자 지시 2026-12-06).
- **관계 문장은 한 장면에 한 문장, 압축.** 태그로 안 되는 위치·관계만(누가 어디를 무엇으로). `1.3::문장 ::`으로 건다. 태그와 같은 말을 다시 쓰지 않는다. 고정구(`his head is out of frame`, 얼굴X 크롭 문장)는 세지 않는다.
- **쓸데없는 서술 금지.** 분위기·감정·추상어 문장, 같은 단어 반복, 구도와 무관한 묘사 금지.
- 제작자가 쓴 단어(자지·보지 등)는 순화하지 않는다. 프롬프트는 영어 단부루 철자(penis·pussy).

## 프롬프트 순서

```
[인원] [의상] [1.5::체위·행위 ::] [1.3::관계 문장 ::] [구도] [표정] [장소] [남자] [검열 또는 음수]
```

| 칸 | 기본값 |
|---|---|
| 인원 | `1girl, 1boy, hetero` / 혼자 `1girl, solo` / FFM `2girls, 1boy, hetero, ffm threesome` |
| 의상(누드) | `completely nude, -1.5::clothes ::` |
| 의상(착의) | 캐릭터 코디 태그 + `clothes lift`·`dress lift`·`panties aside`·`breasts out` 중 필요한 것 |
| 행위 | 삽입 `1.5::sex, (체위), vaginal ::` / 비삽입 `1.5::(행위 태그) ::` |
| 남자(얼굴 안 보임) | `muscular male, faceless male, his head is out of frame` |
| 남자(POV) | 남자 외형 태그 없음(인원 태그는 둔다). `pov` 하나 |
| 인원 고정 | 남자 1명: `-1.5::multiple boys ::` / 혼자: `-1.5::1boy, penis ::` |

## 표정 묶음 (그대로 붙여 쓴다)

| 이름 | 태그 |
|---|---|
| 황홀 | `blush, half-closed eyes, smile, heart-shaped pupils, drooling` |
| 오호 | `1.4::o-face, rolling eyes, nose blush, open mouth, pursed lips ::` |
| 아헤 | `1.4::ahegao, rolling eyes, tongue out, drooling ::` |
| 수치 | `blush, embarrassed, parted lips, tears` |
| 절정 | `1.4::female orgasm, open mouth, blush ::, trembling` |
| 얼굴X | `1.2::head out of frame ::, lips, 1.3::the image is cropped just below her nose so only her lips and chin show ::` |

## 검열 (제작자 지시 2026-12-06)

**검열 태그 고정**: `2::black censored, black blank censor penis, black blank censor testicle::`

| 구도상 자지·고환이 | 넣는 것 |
|---|---|
| **보임** | 검열 태그 |
| **안 보임** | 검열 태그 뺌 |

**보임으로 본다**: 펠라·딥스롯·이라마치오, 파이즈리, 대딸·풋잡·스마타·버트잡, 얼굴·몸 위 사정(손에 쥔 자지가 프레임 안), 결합부가 정면에 보이는 구도(역기승위·풀넬슨 straight-on, 결합부 close-up, 다리 벌린 from below, 쪼그린 기승위), 뒤·아래에서 고환이 보이는 삽입(교배프레스·후배위 from behind), 빼는 순간(`gaping`)

**안 보임으로 본다**: 옆에서 본 삽입(후배위·정상위·교배프레스 from side, 측위, 프론본), POV 정상위·기승위(결합부가 프레임 아래), 얼굴·상반신·발 클로즈업, 커닐링구스, 혼자 컷(사후·셀카·인증), 이불·커튼·문틈에 가려진 컷

- `penis in pussy`는 결합부가 보일 때만 쓴다(검열과 짝). 안 보이면 `vaginal`만 쓴다.

## 화면 비율

| 비율 | 크기 | 쓰는 구도 |
|---|---|---|
| 세로 | 832×1216 | 서서 하기(들박·벽·풀넬슨·선 후배위), 기승위·역기승위, 무릎 꿇은 펠라, 셀카, 전신 |
| 가로 | 1216×832 | 누운 체위(정상위 from side, 교배프레스, 프론본, 측위), 엎드린 후배위 from side, 2인 나란히(FFM) |
| 정사각 | 1024×1024 | 클로즈업(얼굴·결합부·가슴·손), 상반신, 사정 직후 얼굴 |

## 체위 태그 (단부루)

| 체위 | 태그 | 비율 | 자지(기본 구도, 판정은 검열 절 우선) |
|---|---|---|---|
| 정상위 | `missionary` (+`spread legs`/`leg lock`/`legs on shoulders`) | 가로 | 안 보임 |
| 교배프레스 | `mating press, legs up` | 가로 | from side 안 보임 / from above·from behind 보임 |
| 후배위 | `doggystyle` / 선 채 `standing sex, sex from behind, bent over` | 가로/세로 | from side 안 보임 / from behind·from below 보임 |
| 프론본 | `prone bone, lying, on stomach` | 가로 | 안 보임 |
| 측위 | `spooning` (+`leg lift`) | 가로 | 안 보임 |
| 기승위 | `cowgirl position` / `squatting cowgirl position` | 세로 | POV·from side 안 보임 / straight-on·from below·쪼그린 자세 보임 |
| 역기승위 | `reverse cowgirl position` | 세로 | straight-on 보임 |
| 대면좌위 | `upright straddle, sitting on lap` | 세로 | 안 보임 |
| 들박 | `suspended congress, carrying` (+`against wall`) | 세로 | from side 안 보임 / from below 보임 |
| 풀넬슨 | `full nelson, spread legs` | 세로 | straight-on 보임 |
| 파일드라이버 | `piledriver (sex), legs up` | 세로/가로 | 안 보임 |
| 앤빌 | `anvil position, legs over head` | 가로 | 안 보임 |
| 아마존 | `amazon position` | 가로 | from side 안 보임 / from below 보임 |
| 발레리나 | `standing split, leg on shoulder` | 세로 | from side 안 보임 / from below 보임 |
| 펠라 | `fellatio, kneeling, looking up` / `deepthroat`·`irrumatio` | 세로 | 보임 |
| 파이즈리 | `paizuri` | 정사각 | 보임 |
| 대딸 | `handjob` | 정사각 | 보임 |
| 풋잡 | `footjob` | 가로 | 보임 |
| 커닐링구스 | `cunnilingus` / `sitting on face` | 세로/가로 | 안 보임 |
| 사정 | `cum in pussy, cumdrip`(안) / `facial, cum on breasts`(밖) | 체위 따름(사정 직후 얼굴은 정사각) | 자지가 프레임 안일 때만 보임 |

## 출력 형식

````
### (번호) | (한국어 장면명) · (세로/가로/정사각)
```
(프롬프트 한 줄)
```
````

- 장면 여러 개면 위 블록만 반복한다. 설명 문단·디자인 메모 없음.
- 맨 끝에 한 줄: `NAI 설정: Add Quality Tags OFF · UC None` 그리고 걸린 자가검수 항목만.

## 예시

```
### 01 | 거울 앞 선 후배위 · 세로
1girl, 1boy, hetero, completely nude, -1.5::clothes ::, 1.5::sex, standing sex, sex from behind, bent over, vaginal ::, 1.3::both her hands are on the mirror ::, reflection, 1.4::o-face, rolling eyes, nose blush, open mouth, pursed lips ::, fitting room, muscular male, faceless male, his head is out of frame

### 02 | 무릎 꿇고 펠라 (POV) · 세로
1girl, 1boy, hetero, completely nude, -1.5::clothes ::, 1.5::fellatio, kneeling, looking up ::, pov, from above, saliva, blush, half-closed eyes, smile, heart-shaped pupils, drooling, bedroom, 2::black censored, black blank censor penis, black blank censor testicle::, -1.5::multiple boys ::
```

## 자가검수 (/섹스씬)

1. 자지가 보이는 구도에만 검열 태그가 있고, 안 보이는 구도엔 검열 태그가 없는가
2. 검열 태그가 고정 문자열과 한 글자도 다르지 않은가
3. 비율이 표와 맞는가
4. 관계 문장이 1문장 이하이고 태그와 겹치지 않는가
5. 금지 태그 없음(banned-tags.md + 프리셋 잔재 `realistic skin texture`·`highly detailed`·`cinematic lighting`·`(tag:1.2)` 문법), 가중치 -3~3, `::` 닫힘, 영어만, 성인만
