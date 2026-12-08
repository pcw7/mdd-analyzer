# 운영 메모

배포 · 알림 · 종목 관리 · 데이터 조건 · 의존성 갱신의 자세한 설명이에요. 짧은 안내는 README 에 있어요.

## GitHub Pages로 배포하기

1. GitHub에서 저장소를 만들고 이 폴더를 `main` 브랜치에 push해요.
2. 저장소의 **Settings → Pages → Build and deployment → Source**를 **GitHub Actions**로 바꿔요.
3. **Actions** 탭에서 "사이트 배포"가 끝나면 `https://<아이디>.github.io/<저장소 이름>/` 에서 볼 수 있어요.
   - 처음 한 번은 Actions 탭에서 "사이트 배포" → **Run workflow**로 직접 실행해도 돼요.

이후에는 화~토 한국시간 오전 7시쯤 데이터가 자동으로 갱신돼요 (GitHub 사정으로 몇 시간 늦어지기도 해서, 오전 10시쯤 한 번 더 시도해요).
공개 저장소는 60일 동안 커밋이 없으면 예약 실행이 멈추는데, 워크플로가 실행될 때마다 스스로 다시 켜서 이를 막아요.
그래도 Actions 탭에서 멈춰 있으면 직접 다시 켜 주세요.
종목 하나를 못 받으면 그 종목만 지난 배포의 데이터를 그대로 유지하고 나머지는 갱신해요. 화면의 종목 정보 줄에 "N일 전 배포 데이터"라고 표시되고,
텔레그램 알림을 켰다면 그날 한 번 알려 줘요. 지난 배포에도 없던 종목(새로 넣은 종목 등)을 못 받거나 빌드·배포가 통째로 실패하면 배포를 멈추고
이전 사이트를 그대로 둔 채 텔레그램(또는 GitHub 실패 메일)으로 알려요. Actions 로그에서 원인을 확인해 주세요.

## 키와 설정 변수

키와 설정 변수는 이름과 설명을 저장소 맨 위 `.env.example` 에 모아 뒀어요. 내 PC 에서는 같은 이름으로 `.env` 에 채우고(`.env` 는 git 에 올라가지 않아요),
배포에서는 저장소 **Settings → Secrets and variables → Actions** 에 넣어요. 키는 Secrets, 설정은 Variables 예요. 비어 있으면 그 기능만 건너뛰고, 돈이 드는 길은 없어요.
내 PC 에서 돌릴 때는 `node --env-file-if-exists=.env scripts/alerts.js ...` 처럼 `.env` 를 읽게 해요.

### AI 브리핑에 쓰는 세 가지 — 모두 무료

| 이름 | 무엇 | 받는 법 |
|---|---|---|
| `SEC_USER_AGENT` | 미국 공시(SEC) 를 읽을 때 밝히는 내 이름과 연락처. 발급받는 키가 아니에요 | 가입 없이 직접 써요. `이름 이메일` 한 줄, 예: `MDD Analyzer hong@example.com`. 이메일은 실제로 받는 주소로 써요(SEC 가 문제 있을 때 연락하는 곳이에요) |
| `OPENROUTER_API_KEY` | 문장을 다듬는 무료 LLM 키 | ① openrouter.ai 에서 Google · GitHub 로 로그인 ② 오른쪽 위 메뉴 **Keys** → **Create Key** ③ 이름을 넣고 Credit limit 은 `1`(0 이면 무료 모델까지 막힐 수 있어요), Expiration 은 만료 없음 또는 가장 긴 기간으로 만들면 `sk-or-v1-…` 가 **한 번만** 보여요 — 바로 복사해 둬요. 카드 등록 · 크레딧 충전은 하지 않아요(크레딧이 0 이라 한도와 상관없이 돈은 안 나가요). 만료되면 Actions 요약에 `멈춤: 401` 이 뜨고 템플릿 문장만 나가요 — 새 키로 Secret 만 바꿔요 |
| `DART_API_KEY` | 한국 공시(DART) 키 | ① opendart.fss.or.kr → **회원가입**(이메일 인증) ② **인증키 신청/관리 → 인증키 신청**, 사용 용도는 개인 · 학습으로 ③ 승인되면 **오픈API 이용현황**에 40자리 키가 보여요 |

넣는 곳

- **배포**: GitHub 저장소 → **Settings → Secrets and variables → Actions → Secrets 탭 → New repository secret**. Name 칸에 위 이름을 그대로,
  Secret 칸에 값을 붙여 넣어요. 다음 예약 실행(평일 아침 7시 17분 · 10시 17분)부터 쓰여요. 바로 보고 싶으면 **Actions → Deploy → Run workflow**.
- **내 PC**: `.env` 의 같은 이름 뒤 `=` 다음에 따옴표 없이 붙여 넣어요.
- OpenRouter 에서 "No endpoints found matching your data policy" 가 나오면 **Settings → Privacy** 에서 무료 모델 사용을 켜요.
- 무료 한도(OpenRouter 하루 50번)를 다 쓰면 그날은 템플릿 문장만 나가요. 끄고 싶으면 Variables 에 `BRIEF_LLM` = `off`.
- 모델을 바꾸려면 Variables 에 `BRIEF_MODELS` = 쉼표로 나눈 모델 id. `:free` 로 끝나지 않는 id 는 코드가 빼고 경고해요(유료로는 절대 안 불러요).

키를 넣은 뒤 확인: **Actions → 가장 최근 Deploy → Summary** 의 "AI 브리핑" 표와 그 아래 줄
(`SEC ok 1 none 3 · DART ok 1 none 1 · LLM 시도 4` 같은 모양)과 ⚠ 경고를 봐요.

- `SEC blocked` — User-Agent 형식(이름 · 이메일)을 확인해요.
- `DART error … 다른 회사(…)` — `tickers.json` 의 `dart`(고유번호)가 다른 회사예요. 종목을 더할 때 OpenDART 의 고유번호 파일(corpCode.xml)에서
  찾아 적고, `dart_name` 은 공시 목록에 나오는 이름(예: `SK하이닉스`, 정식 이름 `에스케이하이닉스(주)` 아님)으로 적어요.
- `LLM 시도 n(멈춤: 401)` — 키가 틀렸어요. `429` 는 오늘 무료 한도를 다 쓴 것이라 내일 저절로 돌아와요.

## 공식 일정 채우기 (해마다 12월)

브리핑 카드의 "일정" 줄은 저장소 `calendar/<해>.json` 에서 와요. `scripts/brief.js` 가 오늘부터 7일 안의 일정을 모든 종목에 붙여요.
해마다 12월 첫 주에 다음 해 파일을 만들어요 — 12월에 다음 해 파일이 없으면 배포 요약(Actions)에 경고가 떠요.

- 날짜는 **한국 날짜**예요. 연준 금리 결정은 미국 오후 2시라 회의 둘째 날에 하루를 더하고, 미국 소비자물가 · 한국은행은 그대로 써요.
- 원문: [연준 회의 일정](https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm) ·
  [BLS 소비자물가 발표 일정](https://www.bls.gov/schedule/news_release/cpi.htm) ·
  [한국은행 통화정책방향 결정회의 일정](https://www.bok.or.kr/portal/singl/crncyPolicyDrcMtg/listYear.do?menuNo=200755)
- 한 줄 모양: `{"date": "2027-01-14", "kind": "bok", "title": "한국은행 기준금리 결정", "url": "<위 원문 주소>"}`.
  `kind` 는 `fomc` · `cpi` · `bok`, `url` 은 https 이면서 위 세 사이트여야 해요. 틀린 줄은 빠지고 경고가 떠요(`node --test` 도 잡아요).
- 지금 비어 있는 곳: 2027 한국은행은 1월 14일만 넣었어요(한국은행 표가 아직 비어 있어요). 표가 올라오면 나머지를 채워요.

## 텔레그램 알림 받기

종목이 기준1~3이나 저점매수 구간 아래로 **새로** 내려온 날, 배포가 끝날 때 텔레그램으로 알려 줘요.
이전 배포와 비교하므로 이미 아래에 있던 종목은 다시 알리지 않아요. 기준선 바로 위에서 오르내리는 경우도, 기준보다 0.5%p 이상
위에 있었던 적(이전 배포 때나 최근 10거래일 안)이 있어야 다시 알려요.

1. 텔레그램에서 [@BotFather](https://t.me/BotFather)에게 `/newbot`을 보내 봇을 만들고 토큰을 받아요.
2. 봇에게 아무 메시지나 보낸 뒤 `https://api.telegram.org/bot<토큰>/getUpdates`를 열면 `chat.id`가 보여요.
   지인과 같이 받으려면 그룹을 만들어 봇을 넣고 그 그룹의 `chat.id`(음수)를 써요.
3. 저장소의 **Settings → Secrets and variables → Actions**에 `TELEGRAM_BOT_TOKEN`과 `TELEGRAM_CHAT_ID`를 넣어요.

빌드가 최근 400일 데이터에서 **빠진 날**(주식·ETF는 7일 이상, 코인은 2일 이상)이나 **하루 40% 넘는 급변**(코인은 50%, 분할 미반영 의심)을
찾으면 같은 메시지 끝에 "⚠ 데이터 점검"으로 덧붙여요. 이전 배포에 없던 경고만 보내고, Actions 로그에도 `⚠` 줄로 남아요.

알림 종류는 저장소 **Settings → Secrets and variables → Actions → Variables**의 `ALERT_TYPES`로 골라요(쉼표로 이어요).
`entry`(기준 아래로 진입, 기본), `recovery`(기준 위로 복귀), `ath`(5% 넘게 빠졌다가 신고점), `weekly`(화요일 아침 전 종목 요약).
예: `entry,recovery,weekly`.

시크릿이 없으면 보내지 않고 Actions 로그에 "보냈을 내용"만 남겨요. 기준은 `tickers.json`에 종목별 `levels`가 있으면 그것, 없으면 사이트 기본값(−15 · −20 · −35%)이고, 저점매수 구간은 늘 더해요.
직접 돌려 보려면: `node scripts/alerts.js --prev https://pcw7.github.io/mdd-analyzer/data/index.json`

## 종목 바꾸기

`tickers.json`을 고쳐서 push하면 돼요. `label`은 화면에 보일 이름이에요(생략 가능).
push하면 바로 배포가 돌고, 기다리기 싫으면 Actions 탭의 "사이트 배포" → **Run workflow**로 직접 돌려도 돼요.
지인이 종목을 넣고 싶으면 [이슈](https://github.com/pcw7/mdd-analyzer/issues/new)에 코드만 적어 주면 돼요. 저장소에 직접 고칠 수 있으면 PR도 좋아요.

```json
[
  { "code": "QQQ" },
  { "code": "005930", "label": "삼성전자" },
  { "code": "BTCUSD", "label": "비트코인" }
]
```

`levels`를 주면 그 종목의 기준1·2·3 기본값이 돼요(알림도 같은 값을 써요). 예: `{ "code": "TQQQ", "levels": [-20, -35, -50] }`.
화면에서 바꾼 기준은 종목별로 내 브라우저에 저장되고, 다음에 열 때 그대로예요.

| 입력 | 예시 |
|---|---|
| 미국 주식·ETF | `QQQ`, `SPY`, `AAPL` |
| 국내 종목 (6자리) | `005930`, `247540` (코스피 → 코스닥 순으로 찾아요) |
| 비트코인·금 | `BTCUSD`, `GCW00` (구글 시트 코드도 돼요) |
| 지수 | `KOSPI`, `KOSDAQ`, `SPX`, `^NDX` |
| 그 밖의 야후 코드 | `7203.T`, `BTC-USD`, `GC=F` |

## 방문 집계(선택)

지인이 실제로 쓰는지만 보고 싶다면 개인정보를 모으지 않는 [GoatCounter](https://www.goatcounter.com/)를 쓸 수 있어요(무료, 쿠키 없음).
계정을 만들어 `<이름>.goatcounter.com` 주소를 받은 뒤 `site/index.html`의 `</body>` 바로 위에 한 줄을 넣으면 돼요.

```html
<script data-goatcounter="https://<이름>.goatcounter.com/count" async src="//gc.zgo.at/count.js"></script>
```

넣지 않으면 아무것도 집계하지 않아요. 이 저장소는 기본으로 넣지 않았어요.

## 데이터와 이용 조건

- 야후 파이낸스(yfinance)의 일별 종가를 써요. 기본은 액면분할만 반영한 종가이고, "배당 반영"을 켜면 수정주가를 써요.
- 아직 끝나지 않은 거래일의 봉은 빼요. 비트코인처럼 24시간 거래되는 자산은 받는 날의 봉이 늘 미완성이고, 주식도 장중에 받으면 그래요. 마감 뒤 30분까지는 종가가 확정되지 않은 것으로 봐요.
- 원화 기준은 같은 날의 환율(USD/KRW 등)로 환산하며, 환율 데이터는 2003년 12월부터 있어요.
- yfinance는 야후와 관계없는 오픈소스 도구이고, 야후 데이터는 개인 용도로만 쓰도록 되어 있어요.
  그래서 가격 데이터는 저장소에 커밋하지 않고 배포할 때만 만들며, 광고나 유료 기능은 넣지 않아요.
- 국내 종목(6자리 코드)은 야후가 실패할 때만 FinanceDataReader(네이버 금융 데이터)로 한 번 더 받아요.
  이 소스는 이용 조건이 명시돼 있지 않으므로 개인적·비상업 용도로만 쓰고, 받은 데이터는 저장소에 올리지 않아요.
  최근 약 3000거래일(약 12년)까지만 주고 액면분할만 반영하므로, 배당 반영 값은 종가와 같아요.

## 의존성 고정과 갱신

배포는 `requirements.lock`(버전과 해시를 모두 고정)으로 설치하고, 워크플로의 액션도 태그 대신 커밋 해시로 고정해요.
패키지가 바꿔치기되거나 갑자기 새 버전이 나와도 배포가 깨지지 않게요. 로컬 개발은 `requirements.txt`로 설치해도 돼요.

한 달에 한 번쯤 갱신해요(마지막 갱신 2026-12-05):

    python -m pip install pip-tools
    python -m piptools compile --generate-hashes --strip-extras --output-file requirements.lock requirements.txt

그다음 테스트를 돌려 보고 커밋하면 다음 배포부터 새 버전으로 설치돼요. 액션은 각 저장소의 최신 태그가 가리키는 커밋 해시로
`.github/workflows/deploy.yml`의 `uses:` 줄을 바꾸고 옆 주석의 버전도 맞춰요.

