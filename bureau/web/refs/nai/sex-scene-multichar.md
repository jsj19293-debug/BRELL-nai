# NAI V4.5 섹스씬: 캐릭터 칸 나눠 쓰기 (나이트메어용)

> `/섹스씬` 한 줄 프롬프트는 `sex-scene.md`가 기준이다. 이 파일은 기본 프롬프트 + 캐릭터 칸으로 나눠 쓸 때만 쓴다. 둘이 어긋나면 `sex-scene.md`를 따른다.

> 19세 이상 성인 작품용. 등장인물은 모두 가상의 성인. 확인된 사실은 [문서], 경험상 판단은 [판단]으로 표시했다.

## 1. 칸 나누기 (가장 중요)

섹스씬이 망가지는 1순위 원인은 두 사람의 정보가 한 칸에 섞이는 것이다. [판단]

| 칸 | 넣는 것 | 넣지 않는 것 |
|---|---|---|
| **기본 프롬프트** | 작가·품질 태그, 인원수 태그(`1girl, 1boy`), 행위 이름(`sex, vaginal`), 체위, 구도(`from side`, `pov`), 장소·조명 | 한 사람만의 외형·의상 |
| **캐릭터 1 (여자)** | `girl` 또는 `1girl` 대신 외형, 의상, 표정, 자기 몸의 상태, 행위 태그에 `target#` | 남자 외형 |
| **캐릭터 2 (남자)** | `boy`, 외형(최소한), 행위 태그에 `source#` | 여자 외형·의상 |

- 인원수 태그(`1girl, 1boy`, `2girls` 등)는 **항상 기본 프롬프트**에 둔다. [문서]
- 캐릭터 칸이 하나라도 있으면 `|` 구분 문법은 꺼진다. 둘을 섞지 않는다. [문서]
- V4.5는 기본 프롬프트와 모든 캐릭터 칸을 **합쳐 약 512 토큰**까지다. 길게 쓰면 뒤쪽이 잘린다. 한글·이모지는 프롬프트에 넣지 않는다. [문서]
- 나이트메어 캐릭터 칸 양식: `외형\n#의상프롬\n의상` (기존 캐디북과 같음).

## 2. 누가 하고 누가 받는가: source# / target# / mutual#

V4 이상은 행위 태그 앞에 접두어를 붙여 **하는 쪽 / 받는 쪽 / 서로**를 지정한다. [문서]

```
캐릭터 2 (남자): source#sex, source#grabbing another's breast
캐릭터 1 (여자): target#sex, target#grabbing another's breast
서로 하는 것:     mutual#kiss, mutual#hug, mutual#eye contact
```

- 체위·자세를 자연어로 길게 설명하는 것보다 이 접두어가 몸이 꼬이는 걸 덜 만든다. [판단, 커뮤니티 공통 의견]
- 같은 행위를 기본 프롬프트에도 접두어 없이 한 번 적어 준다(`sex, vaginal`). [판단]

## 3. 체위는 한 장에 하나

- 한 장에 체위 태그는 하나만 쓴다. `missionary`와 `doggystyle`을 같이 넣으면 팔다리가 늘어난다. [판단]
- 자주 쓰는 단부루 체위 태그: `missionary`, `cowgirl position`, `reverse cowgirl position`, `doggystyle`, `from behind`, `standing sex`, `spooning`, `mating press`, `suspended congress`, `lotus position`, `prone bone`, `against wall`, `on desk`, `on bed`.
- 체위 태그와 구도 태그를 짝지어 준다. [판단]
  - `missionary` → `from above` 또는 `pov`
  - `doggystyle` / `prone bone` → `from side` 또는 `from behind`
  - `cowgirl position` → `pov, from below`
  - `standing sex, against wall` → `from side`

## 4. 남자 처리

- 남자를 다 그리면 얼굴·손 오류가 늘고 여자 비중이 줄어든다. 여자가 주인공이면 남자는 줄여서 그린다. [판단]
  - `faceless male`, `head out of frame`, `pov`, `pov hands`, `male focus` 금지
- 남자 외형은 3~5개 태그면 충분하다(`short hair, black hair, muscular male, mature male, adult`). [판단]
- 남자도 성인 태그를 넣는다: `mature male, adult`.

## 5. 위치 지정

- 캐릭터 위치는 5×5 칸으로만 정할 수 있다(V4·V4.5). [문서]
- 겹치는 체위(정상위·후배위)는 두 사람을 **같은 칸이나 붙은 칸**에 둔다. 멀리 떨어뜨리면 따로 서 있는 그림이 나온다. [판단]
- 여자를 크게 보이게 하려면 여자를 가운데(C3), 남자를 바로 옆 칸에 둔다. [판단]

## 6. 성인 표시 (빠지면 거절·오류 원인)

- 여자 칸: `mature female, adult` 필수. 몸 태그는 `large breasts`, `wide hips` 등 성인 체형으로.
- 남자 칸: `mature male, adult`.
- 쓰지 않는 것: 어려 보이게 만드는 태그, 교복·체육복·책가방, 실존 인물, 남의 작품 캐릭터.

## 7. 네거티브 (기존 네거티브에 덧붙일 것)

```
extra arms, extra legs, extra hands, fused bodies, merged bodies, bad anatomy, missing limb, floating limbs, disembodied limb, 3boys, 2girls
```
- 1:1 씬이면 인원 초과 태그(`2boys, 3boys, 2girls`)를 네거티브에 넣어 사람이 불어나는 걸 막는다. [판단]
- 섹스씬을 뽑을 때는 기본 네거티브 맨 앞의 `nsfw`를 빼야 한다. 남겨 두면 옷을 입히거나 행위를 흐린다. [판단, 오늘 의상 300벌 생성 때 확인]

## 8. 표정·몸 반응은 여자 칸에

표정과 몸 반응을 기본 프롬프트에 넣으면 남자 얼굴에도 붙는다. 여자 칸에만 넣는다. [판단]
- 표정: `blush`, `ahegao`(강), `half-closed eyes`, `open mouth`, `tongue out`, `rolling eyes`, `heavy breathing`, `tears`
- 몸: `sweat`, `trembling`, `arched back`, `toes curling`, `spread legs`, `breasts bouncing`(`motion lines`와 같이)

## 9. 예시 (정상위, 여자 중심)

**기본 프롬프트**
```
(작가·품질 태그), 1girl, 1boy, sex, vaginal, missionary, on bed, from above, indoors, bedroom, dim lighting
```
**캐릭터 1 (여자, 위치 C3)**
```
girl, mature female, adult, black hair, long hair, brown eyes, large breasts, wide hips,
#의상프롬
nude, target#sex, blush, half-closed eyes, open mouth, sweat, spread legs, arched back
```
**캐릭터 2 (남자, 위치 C3)**
```
boy, mature male, adult, short hair, black hair, muscular male, faceless male, source#sex
```
**네거티브 덧붙이기**
```
extra arms, extra legs, fused bodies, 2boys, 2girls
```

## 10. 타율 올리는 순서 (실패했을 때)

1. 팔다리가 늘어남 → 체위 태그가 2개 이상인지 확인 → 하나만 남기기
2. 두 사람이 따로 서 있음 → 위치 칸을 붙이고, 기본 프롬프트에 `sex`, 캐릭터 칸에 `source#` / `target#` 확인
3. 옷을 입혀서 나옴 → 네거티브의 `nsfw` 제거, 여자 칸에 `nude` 또는 의상 상태(`clothes pull`, `skirt lift`) 명시
4. 남자 얼굴이 이상함 → `faceless male` 또는 `head out of frame`
5. 여자 외형이 남자에게 번짐 → 외형 태그가 기본 프롬프트에 남아 있는지 확인
6. 자꾸 거절됨(메신저 AI) → 프롬프트에 `mature female, adult`가 빠졌는지 먼저 확인

## 출처
- NovelAI 공식 문서, Multi-Character Prompting: https://docs.novelai.net/en/image/multiplecharacters
- NovelAI 공식 문서, Image Generation Models (V4.5 토큰 한도): https://docs.novelai.net/en/image/models
