# MDD 분석기

**👉 https://pcw7.github.io/mdd-analyzer/**

종목의 고점 대비 하락률(MDD)과 하락률 분포를 보고 저점매수 구간을 찾는 웹사이트예요.
GitHub Pages 에 올려 두고 폰·PC 어디서나 열고, 내 PC 에서 실행하면 아무 종목이나 조회할 수 있어요.

> 투자 권유가 아니에요. 과거의 하락 패턴이 앞으로도 반복된다는 보장은 없어요.

<p align="center"><img src="docs/img/desktop.png" alt="데스크톱 첫 화면: QQQ 고점 대비 −13.9%, 결론 한 줄, 낙폭 자, 기간별 수익률 칩, 현재가·최대 하락 KPI, 차트와 매수 기준가" width="100%"></p>

| 폰 | 링크를 붙이면 보이는 카드 |
|:-:|:-:|
| <img src="docs/img/phone.png" alt="폰 첫 화면" width="250"> | <img src="docs/img/card.png" alt="QQQ 공유 카드: 고점 대비 −13.9%, 결론 한 줄, 낙폭 자" width="540"> |

## 무엇을 보여 주나요

- **고점 대비 하락률과 결론 한 줄.** 지금이 매수 구간인지, 아니면 기준1까지 몇 % 더 빠져야 하는지.
- **낙폭 자.** 0% 부터 역대 최대 하락까지 한 줄에 내 기준(−15% · −20% …)과 저점매수 눈금, 지금 위치.
- **하락률 분포.** 조회 기간 거래일 중 지금보다 깊이 빠져 있던 날의 비율, 하락장 기록, 하락 사다리.
- **매수 기준가와 분할매수 시뮬레이션.** 기준별 가격과 과거 도달 횟수, 투자금을 나눠 샀을 때의 결과.
- **두 종목 비교 · 달러/원화 · 배당 반영 · 다크/라이트.** 폰에서는 홈 화면에 추가해 앱처럼 쓰고, 오프라인에서도 마지막 데이터가 보여요.

## 사용하기

- **종목 링크 공유.** `https://pcw7.github.io/mdd-analyzer/s/QQQ/` 처럼 `s/종목코드/` 링크를 카카오톡·텔레그램에 붙이면 위 카드가 미리보기로 떠요.
- **두 종목 비교.** 주소에 `?compare=SPY` 를 붙이거나(예: `?q=QQQ&compare=SPY`) 차트 위 비교 상자에서 골라요.
- **홈 화면에 추가.** 안드로이드 Chrome 은 메뉴, 아이폰 Safari 는 공유 버튼의 "홈 화면에 추가".
- **텔레그램 알림.** 종목이 기준1~3이나 저점매수 구간 아래로 **새로** 내려온 날 알려 줘요. 저장소 Secrets 에 `TELEGRAM_BOT_TOKEN` · `TELEGRAM_CHAT_ID` 를 넣으면 켜져요.

## 직접 돌리기

| 하고 싶은 것 | 방법 |
|---|---|
| 내 PC 에서 아무 종목이나 조회 | `run.bat` 더블클릭 → http://127.0.0.1:8050 |
| 배포될 사이트 그대로 미리보기 | `.venv\Scripts\python scripts\build_data.py` 뒤 `.venv\Scripts\python -m http.server 8010 -d site` → http://127.0.0.1:8010 |
| 종목 바꾸기 | `tickers.json` 에 `{ "code": "005930", "label": "삼성전자" }` 처럼 넣고 push |
| 내 저장소로 배포 | fork → Settings → Pages → Source 를 **GitHub Actions** 로. 이후 화~토 아침 7시쯤 데이터가 자동으로 갱신돼요 |
| 테스트 | `.venv\Scripts\python -m pytest -q` · `node --test "tests/*.test.js"` · 브라우저 스모크 `node tests/smoke.mjs http://127.0.0.1:8010/` |

## 폴더 구성

| 경로 | 내용 |
|---|---|
| `site/` | 웹사이트. `mdd.js` 계산 · `format.js` 글자 · `app.js` 화면 · `sw.js` 서비스 워커 · `fonts/` 부분집합 글꼴 |
| `site/data/` | 가격 데이터. 배포 때 만들고 저장소에는 올리지 않아요 |
| `tickers.json` | 사이트에 넣을 종목 목록 |
| `scripts/` | `build_data.py` 데이터 · `share_cards.py` 공유 카드 · `build_fonts.py` 글꼴 · `alerts.js` 텔레그램 알림 |
| `.github/workflows/deploy.yml` | 테스트 → 데이터 → GitHub Pages 배포 → 알림 |
| `app.py` | 내 PC용 서버 |
| `tests/` · `docs/` | 테스트와 문서 |

## 더 읽기

- [운영 메모](docs/OPERATIONS.md) — 배포 · 텔레그램 알림 · 종목 관리 · 방문 집계 · 데이터와 이용 조건 · 의존성 갱신
- [화면에 나오는 숫자](docs/NUMBERS.md) — 고점 대비 하락률 · 최대 하락 · 기준가 · 회복률이 무엇인지
- [디자인 원칙](docs/DESIGN_RULES.md) — 색 · 숫자 위계 · 모션 · 폰 · 첫 그림 성능 규칙
- 계획서: [1차](docs/DESIGN_PLAN.md) · [2차](docs/DESIGN_PLAN_2.md) · [3차](docs/DESIGN_PLAN_3.md)

## 데이터

야후 파이낸스(yfinance)의 일별 종가를 쓰고, 원화는 같은 날 환율로 바꿔요. 가격 데이터는 저장소에 올리지 않고 배포할 때만 만들어요.
