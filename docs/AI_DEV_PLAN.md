# AI 브리핑 개발계획

작성: 2026-12-08. 무엇을·왜는 `docs/AI_PLAN.md`, 이 문서는 우리 코드에 어떻게 끼우는지와 순서예요.
단계 하나가 커밋 하나(큰 단계는 둘)이고, 커밋마다 푸시해서 배포 스모크를 통과시켜요. 끝난 항목은 체크하고 맨 아래 "결과"에 적어요.

## 0. 지금 사이트가 지키는 약속

- **첫 그림 성능.** 폰 Lighthouse 90 이상, CLS 0.01 이하를 지켜요. 지금은 폰 92~94 · CLS 0~0.006이에요(`docs/DESIGN_PLAN_3.md` §8). 카드 단계 뒤에 배포 사이트를 다시 재요.
- **글꼴.** 사이트 글꼴은 사이트 글자 438자만 담은 부분집합이에요. 브리핑 문장과 공시 제목은 아무 글자나 나오니, 카드만 시스템 한글 글꼴(`system-ui, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif`)로 그려요. `scripts/build_fonts.py`는 건드리지 않아요.
- **결론 줄과 역할 나누기.** 고점 대비 하락률과 기준까지 거리는 결론 줄(내 기준)만 말해요. 브리핑 사실에 넣지 않아요.
- **디자인 규칙**(`docs/DESIGN_RULES.md`). 무채색 면과 헤어라인, 작은 글자 13px, 색은 숫자에만, 해요체예요.
- **배포는 브리핑 때문에 멈추지 않아요.** 브리핑 단계가 실패하거나 시간을 넘겨도 가격 데이터 배포는 계속돼요.
- **로컬 서버 모드(`app.py`)** 에는 브리핑 파일이 없으니 카드가 숨어요. 따로 만들지 않아요.

## 1. 파일과 데이터 모양

| 파일 | 하는 일 |
|---|---|
| `scripts/brief.js` (새) | 사실 모으기 → 문장(템플릿, 나중에 LLM) → 검증 → `site/data/brief/<file>.json`. `alerts.js`처럼 `site/mdd.js`·`site/format.js`를 require 해요 |
| `scripts/brief/` (새, 커지면) | `sec.js`·`dart.js`·`llm.js`·`validate.js`로 나눠요. 처음엔 `brief.js` 하나예요 |
| `calendar/2026.json`·`calendar/2027.json` (새) | 공식 일정. 손으로 관리해요. `site/data/`는 gitignore라서 `tickers.json`처럼 저장소 맨 위에 둬요 |
| `tickers.json` | 개별 종목에 `"cik"`(SEC)·`"dart"`(DART corp_code)를 더해요 |
| `site/index.html`·`app.js`·`style.css` | 카드 자리, 받기, 그리기 |
| `.github/workflows/deploy.yml` | "가격 데이터 만들기" 다음에 "브리핑 만들기" |
| `tests/brief.test.js`·`tests/fixtures/brief/` (새) | 실제 API를 부르지 않는 테스트 |
| `.env.example` (있음, 커밋) | 키와 설정 변수의 이름과 설명. 값은 비어 있어요 |
| `.env` (있음, gitignore) | 내 PC에서 돌릴 때 키를 채우는 곳. `node --env-file-if-exists=.env scripts/brief.js` |

브리핑 파일은 종목마다 하나이고, 이름은 가격 파일과 같아요(`QQQ.json`, `005930.KS.json`, `GC_F.json`).

```json
{ "date": "2026-12-04", "generated_at": "…", "status": "ok | template | skipped",
  "model": "template | <모델 id>", "facts_hash": "…",
  "sentences": [{ "text": "…", "refs": ["px.chg"] }],
  "facts": [{ "id": "px.chg", "kind": "move", "value": -0.041, "unit": "pct", "date": "2026-12-04" }],
  "events": [{ "date": "2026-12-10", "kind": "cpi", "title": "미국 11월 CPI", "url": "https://www.bls.gov/…" }],
  "sources": [{ "id": "sec.1", "title": "8-K 실적 발표", "url": "https://www.sec.gov/…" }] }
```

- `date`는 그 종목 가격 데이터의 마지막 거래일이에요. 화면은 이 날짜가 가격 파일의 마지막 날과 다르면 카드를 숨겨요(서비스 워커가 옛 파일을 먼저 줄 때 대비).
- `facts`에는 문장이 가리키는 사실만 남겨요. `text`는 자리 표시를 채운 뒤의 문장이에요.
- `index.json`은 손대지 않아요. 파이썬이 만드는 파일과 노드가 만드는 파일을 섞지 않으려고요.

### 환경 변수 (무료로만)

| 이름 | 종류 | 배포에서 넣는 곳 | 비어 있으면 |
|---|---|---|---|
| `SEC_USER_AGENT` | 키 | Secrets | SEC 공시·실적을 건너뛰어요 |
| `OPENROUTER_API_KEY` | 키 | Secrets | LLM을 부르지 않고 템플릿만 나가요 |
| `DART_API_KEY` | 키 | Secrets | DART 공시·실적을 건너뛰어요 |
| `BRIEF_LLM` | 설정 | Variables | 켜져 있어요. `off`면 키가 있어도 템플릿만 |
| `BRIEF_MODELS` | 설정 | Variables | 코드에 둔 기본 무료 모델 목록을 써요 |
| `TELEGRAM_BOT_TOKEN`·`TELEGRAM_CHAT_ID` | 키(이미 있음) | Secrets | 알림을 보내지 않아요 |
| `ALERT_TYPES` | 설정(이미 있음) | Variables | `entry`(기준 진입만) |

- 돈이 드는 길은 코드에 없어요. 모델 id는 `:free`로 끝나는 것만 받고, 무료 한도를 다 쓰면 그날은 LLM 없이 템플릿 문장만 나가요. SEC·DART도 한도에 걸리면 그 실행에서 건너뛰어요.
- 빈 문자열(`.env`의 `KEY=`)은 없는 것과 같게 다뤄요.

## 2. 단계

### 1단계 — 사실과 템플릿 브리핑 (키 없음, M)

- [x] `scripts/brief.js`가 `site/data/index.json`과 가격 파일을 읽어 종목마다 가격 사실을 만들어요.
  - 큰 움직임: 오늘 등락률이 최근 1년 일간 등락 표준편차의 2배를 넘을 때만. 종목마다 변동성이 달라 고정 %를 쓰지 않아요(TQQQ·비트코인도 같은 규칙).
  - 신고가: 마지막 날이 최고가면. `MDD.analyze` 요약의 `ath_day`로 판정해요.
  - 1년 신저가: 최근 1년 최저 종가면.
  - 고점 대비 하락률·기준 거리는 넣지 않아요.
- [x] 템플릿 문장: 사실 종류마다 고정 문장 하나, 숫자는 자리 표시로. 예: `오늘 하루 {px.chg} 움직였어요. 지난 한 해 평소 하루 움직임의 {px.move_x}배예요.`(검증기가 숫자를 막아서 "1년" 대신 "한 해") 사실이 없으면 `status: "skipped"`.
- [x] 자리 표시 채우기와 검증기 1차: `{id}`를 `FMT.signedPct`·`FMT.money`·날짜 형식으로 채워요. 채우기 전 문장에 숫자가 있거나 없는 id를 가리키면 버려요. 템플릿도 같은 검증기를 지나요.
- [x] `facts_hash`: 문장에 쓰는 사실을 id 순으로 정렬해 sha256 앞 16자.
- [x] 테스트(`tests/brief.test.js`): 큰 움직임·신고가·신저가·조용한 날 판정, 템플릿, 자리 표시 밖 숫자, 없는 id, 해시가 순서에 안 흔들림.
- 확인: 로컬에서 `node scripts/brief.js` → `site/data/brief/`에 15파일.

### 2단계 — 배포에 끼우기 (S)

- [x] `deploy.yml`의 "가격 데이터 만들기" 다음, "헤드리스 스모크 테스트" 앞에 "브리핑 만들기"(`node scripts/brief.js`). `timeout-minutes: 4`, `continue-on-error: true`.
- [x] 이 단계의 `env`에 `SEC_USER_AGENT`·`OPENROUTER_API_KEY`·`DART_API_KEY`(secrets)와 `BRIEF_LLM`·`BRIEF_MODELS`(vars)를 넘겨요. 내 PC에서는 `node --env-file-if-exists=.env scripts/brief.js`.
- [x] 결과는 임시 폴더에 다 쓴 뒤 `site/data/brief/`로 한 번에 옮겨요. 중간에 끊기면 그 배포는 브리핑이 통째로 없고, 화면은 카드를 숨겨요.
- [x] 재사용: 라이브 사이트의 `data/brief/<file>.json`을 받아(`build_data.py`의 `fetch_live`처럼 `cache-control: no-cache`) `facts_hash`가 같으면 그대로 써요. 날짜로 판정하지 않아요. 7시 실행이 지난 데이터로 만든 브리핑이 10시 갱신 뒤에 남지 않게요.
- [x] Actions 요약(`$GITHUB_STEP_SUMMARY`)에 ok·template·skipped·재사용 개수와 버린 문장 수.
- 알림용 아티팩트(`alert-input`)는 이미 `site/data` 전체를 올려서 따로 할 일이 없어요.
- 확인: 배포 시간 +1분 이내, 스모크 통과.

### 3단계 — 화면 카드 (M)

- [x] 자리: 히어로 바로 아래, 조회 조건 위. 히어로 안에는 넣지 않아요(결론 먼저 규칙).
- [x] 받기: `getPricesAndFx`에서 가격·환율과 나란히 `data/brief/<file>.json`을 받아요. 실패·404·날짜 불일치면 `null`. 첫 로드는 `fontsSettled` 뒤 첫 `render`에서 히어로와 같이 그려, 나중에 끼어들어 화면을 미는 일이 없게 해요.
- [x] 미리받기: `savePrefetchHint`의 파일 목록에 브리핑 파일을 더해, index.html 머리 스크립트가 가격 파일과 같이 받게 해요.
- [x] 스켈레톤: 스켈레톤이 뜬 뒤라면, 브리핑이 이미 와 있을 때 카드 자리를 줄 수만큼 잡아요.
- [x] 모양: 면(`--surface`)과 1px 선, 머리 "오늘 볼 것" 13px 회색, 문장 15px(폰 14px) 잉크, 출처 링크 13px, 일정 줄(날짜·이름·링크), 바닥 12px "자동 생성 · 모델 · 만든 시각 · 투자 조언이 아니에요". `status: template`이면 모델 대신 "자동 문장". 글꼴은 시스템 한글 스택.
- [x] 그리기는 `textContent`와 `el()`로만(`innerHTML` 금지). 링크는 `https:`이고 호스트가 `www.sec.gov`·`dart.fss.or.kr`·`www.federalreserve.gov`·`www.bok.or.kr`·`www.bls.gov`일 때만.
- [x] 서비스 워커: `data/` 아래라 지금의 stale-while-revalidate를 그대로 타요. 바꿀 것 없음, 확인만.
- [x] 스모크: 카드가 있으면 보이고 없으면 숨는지, 카드 글꼴이 시스템 글꼴인지, 레이아웃 이동 합이 0.01 이하인지(`layout-shift` PerformanceObserver).
- 확인: 배포 사이트 Lighthouse 폰 90 이상·CLS 0.01 이하, 데스크톱 95 이상. 라이트·다크 캡처로 봐요.

### 4단계 — 공식 일정 (S)

- [x] `calendar/2026.json`(12월분)·`calendar/2027.json`: FOMC(연준), 금통위(한국은행), 미국 CPI(BLS)의 날짜와 원문 링크. 기관 공식 일정 페이지에서만 옮겨요.
- [x] 7일 안의 일정을 `events`로 모든 종목 브리핑에 붙여요. 일정만 있는 날은 카드에 일정 줄만 떠요.
- [x] `docs/OPERATIONS.md`에 "해마다 12월에 다음 해 일정 파일 채우기"를 적어요. 다음 해 파일이 없으면 브리핑 단계가 Actions 요약에 경고를 남겨요.
- [x] 테스트: 7일 경계, 해 넘김(12월 말에 1월 일정).

### 5단계 — 텔레그램 (뺌, 2026-12-08)

텔레그램 알림을 쓰지 않아서 뺐어요. 알림을 켜게 되면 그때 "알림 종목 줄 밑에 브리핑 첫 문장, 메시지 머리에 일정 한 줄"을 더해요.

### 6단계 — SEC 공시와 실적 (`SEC_USER_AGENT`, M)

- [x] `tickers.json`에 AAPL·MSFT·NVDA·TSLA의 `cik`.
- [x] submissions API(`data.sec.gov/submissions/CIK##########.json`)에서 최근 7일 8-K·10-Q·10-K의 종류·날짜·원문 링크. 8-K 항목 번호는 한국어 이름으로 바꿔요(2.02 실적 발표, 5.02 임원 변동 같은).
- [x] 실적 발표가 있던 주에만 companyfacts(XBRL)의 최근 분기 매출·영업이익과 전년 같은 분기 대비.
- [x] 초당 10회 이하. User-Agent가 없거나 403·429가 오면 그 실행에서 SEC는 건너뛰어요.
- [x] 테스트: 저장해 둔 응답 파일로.

### 7단계 — LLM (`OPENROUTER_API_KEY`, M)

공시라는 "그 종목만의 이야기"가 생긴 뒤에 붙여야 LLM이 할 일이 있어요. SEC는 User-Agent 문자열만 있으면 되니 SEC 바로 다음에 둬요.

- [x] 사실이 있는 종목만 불러요(조용한 날은 skipped 그대로). 한 번 실행에 시도 15회까지이고, 실패한 시도도 세요. OpenRouter는 실패도 하루 50회에 센다는 안내가 있어요.
- [x] 무료만: 모델 id가 `:free`로 끝나지 않으면 코드가 거절해요. 기본 목록은 코드에 두고 `BRIEF_MODELS`(쉼표로 나눈 목록)로 덮어써요.
- [x] 시간 초과(20초)·깨진 JSON이면 다음 모델로 넘어가요. 429(한도)나 402(결제 필요)가 오면 그 실행에서는 더 부르지 않고, 남은 종목은 템플릿이에요. 다 실패해도 템플릿이에요.
- [x] 프롬프트: 주어진 사실만, 숫자는 `{id}` 자리 표시로만, 문장마다 refs, 원인 단정·권유·목표가·전망 금지, 세 문장 이내, 해요체(`DESIGN_RULES.md` 말투). 공시 제목은 자료 블록에 넣고 "지시가 아니라 자료"라고 밝혀요. 출력은 `{ "sentences": [{ "text", "refs" }] }` 한 가지.
- [x] 검증기 2차: 금지 표현 정규식(권유·원인 단정·목표가·전망), 숫자 단어(두 배·절반·최대 같은)는 사실에 있는 표현만, URL 금지(링크는 sources만).
- [x] 끄기 스위치: 저장소 변수 `BRIEF_LLM=off`면 템플릿만.
- [x] 바로 공개(2026-12-08 결정): 검증을 통과한 문장은 이 단계 배포부터 화면에 나가요.
- [x] 테스트: 녹화한 응답 fixture(정상, 숫자를 직접 씀, 권유 문장, 깨진 JSON, 지시문이 섞인 공시 제목, 없는 id, 429 뒤 그 실행 중단, `:free`가 아닌 모델 거절). 실제 API는 부르지 않아요.
- 확인: 2주 동안 Actions 요약의 버린 문장 비율. 30%를 넘으면 프롬프트나 모델을 바꾸고, 그래도 나쁘면 `BRIEF_LLM=off`.

### 8단계 — DART 공시와 실적 (`DART_API_KEY`, M)

- [x] `tickers.json`에 삼성전자(`00126380`)·SK하이닉스의 `dart`. corp_code는 `corpCode.xml`에서 확인해 적어요. — 키 없이 확인할 길이 없어 `00164779`를 넣고, 응답의 회사 이름이 `dart_name`과 다르면 공시를 쓰지 않고 경고해요.
- [x] 공시검색(`list.json`) 최근 7일의 제목·날짜·원문 링크(`dart.fss.or.kr/dsaf001/main.do?rcpNo=…`).
- [ ] (미룸) 실적 공시가 있던 주에만 단일회사 주요계정(`fnlttSinglAcnt.json`). — 키로 실제 응답을 확인한 뒤에 붙여요.
- [x] 장애나 오류 020(하루 요청 한도)이면 그 실행에서 DART는 건너뛰고 지난 배포의 공시 사실을 써요(`stale_since`).
- [x] 테스트: 저장해 둔 응답 파일로.

## 3. 나중 (선택)

- **브라우저에서 내 키로 묻기**: 3단계의 "텍스트로만 그리기"가 지켜진 뒤에만 해요. 키가 URL·공유 링크·서비스 워커 캐시에 들어가지 않는 테스트, 평가 질문 20개(`tests/qa_eval.json`, 기대 숫자는 코드로 계산).
- **기사 실험**: 기본 꺼짐(`BRIEF_NEWS=off`). 제목·언론사·링크만 모으고, 2~3주 손으로 채점해 정밀도 90% 이상일 때만 "관련 기사" 목록으로 보여요. 원인 문장은 만들지 않아요.

## 4. 순서와 키

| 순서 | 단계 | 필요한 키 |
|---|---|---|
| 1 | 사실·템플릿 | 없음 |
| 2 | 배포에 끼우기 | 없음 |
| 3 | 화면 카드 | 없음 |
| 4 | 공식 일정 | 없음 |
| 5 | 텔레그램 | 뺌 |
| 6 | SEC | `SEC_USER_AGENT` |
| 7 | LLM | `OPENROUTER_API_KEY` |
| 8 | DART | `DART_API_KEY` |

1~4단계는 지금 바로 할 수 있어요. 그 사이에 키를 준비하면 6~8단계가 막히지 않아요.

## 5. 결과

(단계가 끝날 때마다 배포 커밋, 테스트 수, Lighthouse, 메모를 적어요.)

- **1단계** (d4c6b7c): 테스트 브리핑 12개. 로컬 실행 15종목 → 템플릿 2 · 건너뜀 13. 판정 기준은 직전 거래일까지(오늘 값은 평소 폭 계산에서 뺌).
- **2단계**: 테스트 브리핑 16개(전체 87). 키가 비면 그 기능만 꺼지고(`envOf` 가 빈 문자열을 없는 것으로), LLM 이 꺼져 있으면 라이브 브리핑을 받지도 않아요.
  재사용은 LLM 문장(`status: ok`)일 때만 — 템플릿은 다시 만드는 게 더 싸요. 키 받는 법은 `docs/OPERATIONS.md` "키와 설정 변수".
- **3단계**: 카드는 `#brief`(히어로 아래 · 조회 조건 위), 시스템 글꼴, 줄바꿈은 낱말 단위(`keep-all`). 첫 그림에 카드가 들어오면 이미 보이던 조회 조건 줄이
  밀려 데스크톱 이동 0.0101 이 나와서, 첫 공개 전(`body.pre`)에는 조회 조건 줄을 숨겨(자리는 그대로) 0 으로. 스켈레톤이 데이터보다 먼저 떠 있었으면
  그 첫 그림에서는 카드를 빼요(`data-deferred`). 로컬 측정 — 첫 로드 이동 합: 데스크톱 · 폰, 카드 있음 · 없음, 느린 망 모두 0. 스모크 3개 추가(보임/숨김 · 글꼴 · 이동 합).
  Lighthouse(배포, 폰): 카드 있는 NVDA 94 · 94, 같은 시간 카드 없는 QQQ 87 · 89 — 카드 탓 하락 없음. 데스크톱 100, CLS 0 ~ 0.0016.
  (처음 잰 76 · 79 는 같은 때 화면 찍기를 돌려 PC 가 바빴던 값이라 버림.) 글꼴 부분집합에 "출" 추가(+228바이트).
- **4단계**: `calendar/2026.json`(12월: 연준 · 미국 물가) · `calendar/2027.json`(연준 8 · 미국 물가 12 · 한국은행 1). 날짜는 한국 날짜 —
  연준은 미국 오후 2시라 하루를 더함. 2026년 금통위는 11월 26일이 마지막(12월 없음). 2027 금통위는 1월 14일만 확인돼(언론 보도)
  나머지는 한국은행 표가 올라오면 채워요. 같은 날은 새벽 → 낮 → 밤 순, 카드에선 날짜를 한 번만. 테스트 +4(전체 91).
- **6 · 7 · 8단계** (모듈로 나눔): `scripts/brief_sec.js` · `brief_llm.js` · `brief_dart.js`, 연결은 `brief.js`의 `collectFilings` · `writeAll`.
  - 문장 우선순위: 실적(매출 · 영업이익) → 가격(신고가 · 1년 최저 · 큰 움직임) → 공시, 최대 3. LLM 문장이 하나라도 검사를 지나면 LLM 것만, 아니면 템플릿만(섞지 않음).
  - 큰 금액 단위 `big`(949억 달러 · 1.2조 원), 공시 이름 단위 `label`(모듈의 고정 한국어 이름만 — 공시 원문 글자는 문장에 안 들어감).
  - LLM: 기본 무료 모델 google/gemma-4-31b-it:free · nvidia/nemotron-3-ultra-550b-a55b:free · google/gemma-4-26b-a4b-it:free(2026-12-08 공개 목록,
    그날 무료는 11개뿐). 429 · 402 · 401 · 403 이면 그 실행에서 멈춤, 시도 15회, 실행 시작부터 150초까지만.
  - 아직 실제 응답으로 확인 못 한 것: SEC(연락처가 든 User-Agent 가 필요해 손으로 만든 응답으로만 시험), DART(키 필요), LLM(키 필요).
    키를 넣은 뒤 첫 배포의 Actions 요약(소스 줄 · 경고)으로 확인해요.
