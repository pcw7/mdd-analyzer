# 디자인 업그레이드 계획 (2026-12-05)

> 2차 계획(2026-12-05, "한 색 장부")은 `DESIGN_PLAN_2.md` 에 있다. 이 문서의 1~7단계는 모두 끝났다.

목표: "보기 좋고, 약간 동적인" 화면. 결과 우선이라는 지금의 장점은 지키고, 장식을 덜어 내면서 반응(호버·전환·로딩)을 정교하게 만든다.
라이브러리는 바꾸지 않고(빌드 없음, Chart.js 4 유지) CSS 변수와 수십 줄의 JS로 끝낸다.

## 1. 조사 요약

### 흐름과 원칙
- 숫자가 주인공인 화면은 **tabular figures**(표·축), 색은 **의미에만**, 모션은 **100~500ms** 안(피드백 100ms, 전환 200~300ms, 500ms부터 느림). — NN/g, Apple HIG
- 모션은 정보 전달의 유일한 수단이면 안 되고, 자주 하는 조작(호버·툴팁)에는 애니메이션을 두지 않는다. `prefers-reduced-motion`에서는 줄이거나 없앤다. — Apple HIG, web.dev
- 색 관습: 한국은 상승 빨강·하락 파랑, 미국은 반대. 한 곳에서 정하고 읽는 법에 밝힌다.

### 설치된 디자인 스킬(tasteskill 앱 화면 규칙, dataviz)에서 우리 화면에 해당하는 것
- 색은 데이터에만. UI 껍데기(버튼·탭·활성 항목)에는 색을 쓰지 않는다(채색 픽셀 1~3%). 기본 버튼은 근검정.
- KPI는 타일이 아니라 글자: 카드 5개 대신 얇은 선으로 나눈 컨테이너 하나. 값 24~30px, 라벨은 위에 12~14px 회색. 아이콘·스파크라인 없음.
- 카드는 평면: 1px 테두리 **또는** 톤 한 단계 차이 중 하나. 테두리+그림자 동시 사용 금지. 반경은 한 가지(4~8px).
- 사이드바는 바탕과 같은 색, 활성 항목은 중립 회색 알약. 색 있는 왼쪽 막대 금지.
- 차트: 시리즈 하나면 범례 없음. 가로 격자 3~5개 1px 실선, y축 선 제거. 선 2px 직선(곡선 보간·점 마커 없음), 면은 없거나 10~14% 평면 틴트. 기준선은 1px 점선 + 끝 라벨.
- 표: 머리글 12px 회색, 줄무늬·머리글 배경띠 없음, 숫자 우측 정렬·고정 소수, 없는 값은 회색 "–", 핵심 숫자만 진하게.
- 상태색(손익)은 칩이나 짧은 값에만, 0이나 정의되지 않은 변화에는 쓰지 않는다.
- 글꼴 한 종류, 크기 4~9단계(12/14/16/24…), 11px 미만 금지, 글자 대비 4.5:1 이상(가장 연한 회색 #6b6b6b).
- 앱 화면에는 **입장 연출이 없다**. 모션은 피드백(누름·호버·포커스·시트 열림·행 추가)일 때만.
- 필터·종목 전환 때는 이전 데이터를 낮은 불투명도로 두고 레이아웃 점프를 만들지 않는다.
- 이 사이트는 10월에 같은 스킬의 **Achromatic ledger**(무채색 장부) 방향으로 만들었다(`.taste-skill/direction.json`). 다크 테마는 같은 라이브러리의 **Data terminal**(주식 리서치용 다크)을 참고한다.

### 기술 선택(정적 사이트·CDN+SRI·모바일 조건)
- **Chart.js 4.4.1 유지.** 지금 설정(animation:false, parsing:false, min-max decimation)이 이미 7,000점에 맞다. uPlot·Lightweight Charts·ECharts·Plotly로 바꿀 가치는 낮다(재작성 비용, 라이선스 표기 의무, 번들 크기).
- 크로스헤어는 플러그인(chartjs-plugin-crosshair, Chart.js 4 호환 명시 없음) 대신 **인라인 플러그인 10여 줄**로 세로선·축 칩을 그린다. 툴팁은 내장 `external` 또는 캔버스 그대로.
- 선 그리기는 공식 progressive-line 방식이 7,000점에는 부적합(총 시간 고정). **클립 방식 reveal**(캔버스 위 덮개를 400~600ms에 걷기)로 1회만.
- 라이브러리 없이: CSS 변수 토큰, 다크 모드(`prefers-color-scheme` 이미 있음 + `data-theme` 토글), 카운트업(rAF 수십 줄), 스켈레톤, `font-variant-numeric`.
- 순차 등장은 CSS animation + IntersectionObserver, scroll-driven은 `@supports`로 점진적 향상. View Transitions는 `document.startViewTransition` 기능 감지(Safari 18+, iOS 18+, Firefox 144+).
- Pretendard 웹폰트는 보류(서브셋 CSS가 내부에서 폰트를 추가로 받아 SRI로 보호되지 않음). 시스템 폰트 스택 유지.
- reduced-motion: CSS는 style.css의 전역 규칙 한 곳, JS는 `matchMedia('(prefers-reduced-motion: reduce)')` 하나를 공유해 즉시 최종값.

### 참고 사이트 비교(캡처)
- richcounter(국내 MDD 계산기): 긴 사이드바·광고칸·큰 제목 때문에 결과가 스크롤 아래. 우리 첫 화면이 더 낫다.
- TradingView lightweight-charts: 점선 크로스헤어 + 축 라벨 칩, 툴팁 최소, 격자 거의 없음, 선 2px, 면은 위쪽만 진한 그라데이션. → 차트 상호작용의 기준.
- Linear·Vercel: 흑백 중립 팔레트, 헤어라인 테두리, 요소 적고 위계 한 줄. → 껍데기 톤의 기준.
- testfol.io: 기간 칩 버튼. Portfolio Visualizer: 구식, 참고 가치 낮음.

## 2. 현재 진단 (데스크톱·모바일 캡처 기준)

강점: 결과 우선 구성, 큰 숫자 하나의 위계, 다크 모드 기본 지원, 표 숫자 tabular, reduced-motion 규칙 있음, 토큰 변수 이미 있음.

약점:
1. **한 열로 길다.** 모바일 전체 높이 약 5,700px. 요약→상세 접기나 이동 수단이 없다.
2. **모바일 표 잘림.** 분할매수 시뮬레이션(평단·투입액 열), 하락 사다리·연도별 요약의 오른쪽 열.
3. **차트 장식 과다.** 점선 기준선 4개 + 라벨 6개 + 넓은 파란 면, 선은 가늘고 곡선. 비교 시 범례까지.
4. **파란 강조가 껍데기에도.** 버튼·탭·활성 항목·차트가 모두 파랑, KPI 5개가 각각 카드. "키트 느낌".
5. **반응이 없다.** 호버·크로스헤어 피드백이 없고 종목 전환은 전체가 흐려졌다 통째로 바뀐다. 로딩은 문구뿐.
6. **손익 색 규칙 미정.** 지금은 양수 초록·음수 빨강(국제식). 하락률이 주인공이라 음수를 모두 빨갛게 칠하면 화면이 붉어진다.

## 3. 방향: "조용한 계기판"

- 껍데기는 무채색(Achromatic ledger 유지·강화). 파랑은 차트 데이터 한 곳에만, 비교 종목은 주황 한 곳.
- 하락률 숫자는 잉크색(중립). 상태색은 **수익률·변화 신호**에만.
- 모션은 피드백과 전환에만: 호버 크로스헤어, 종목 전환 크로스페이드, KPI 카운트업, 첫 로드 1회 차트 reveal. 스크롤 등장·입장 연출은 하지 않는다.
- 다크 테마를 정식으로(토글 + 시스템 기본).

결정이 필요한 것(기본값을 적어 둠):
- (a) 손익 색: **기본 = 한국식**(상승·이익 빨강, 하락·손실 파랑) — 쓰는 사람이 한국 사용자. 대안: 국제식(현재), 또는 부호만 쓰고 색 없음.
- (b) 다크 모드: **기본 = 토글 + 시스템 설정 따름**(localStorage 기억). 대안: 시스템만.
- (c) 글꼴: **기본 = 시스템 스택 유지.** 대안: Pretendard(SRI 한계 감수).

## 4. 단계별 계획 (항목마다 커밋 하나, 끝나면 체크)

### 1단계 — 토큰과 골격 (S~M)
- [x] **디자인 토큰 정리** — 색 역할(ground/surface/border/rule/text/muted/accent/positive/negative/chart-1/chart-2), 4px 간격 격자, 반경 한 가지(8px), 그림자 제거(테두리만). 라이트·다크 양쪽을 `prefers-color-scheme`과 `[data-theme]`에 선언. (S)
- [x] **강조색 재배치** — 파랑을 차트 데이터에만. 기본 버튼은 근검정, 탭·세그먼트·사이드바 활성 항목은 중립 회색 알약. (S)
- [x] **KPI 한 덩어리** — 카드 5개 → 컨테이너 하나를 얇은 선으로 나눔. 값 28~30px(비례 숫자), 라벨 위 12px. (S)
- [x] **표 규칙 통일** — 머리글 12px 회색, 줄무늬 없음, 숫자 우측 정렬·고정 소수, 없는 값 "–", 핵심 열만 진하게. 사다리 막대는 단색, 0은 조각 없음. (S)
- [x] **다크 테마 토글** — 헤더의 작은 스위치(시스템/라이트/다크), Data terminal 톤 참고(#131217 카드 on #171719, 선택 표시는 1px 강조선). (M)

### 2단계 — 차트 다듬기와 반응 (M)
- [x] **차트 장식 줄이기** — 가로 격자 3~5개 1px 실선, y축 선 제거, 선 2px 직선(tension 0), 면 10~14% 평면, 기준선은 점선+끝 라벨만(라벨 겹침 정리), 단일 시리즈면 범례 없음. (S)
- [x] **크로스헤어** — 세로 점선 + x축 날짜 칩 + y축 값 칩(인라인 플러그인). 툴팁은 한 줄(날짜 · 낙폭 · 가격), 비교 중이면 두 값. 애니메이션 없음. (M)
- [x] **첫 로드 reveal과 깜빡임 없는 전환** — 처음 그릴 때만 클립 reveal 400~600ms. 종목·기간 전환은 이전 차트를 낮은 불투명도로 두고 새 차트로 교체(destroy→recreate 깜빡임 제거). (M)
- [x] **표 ↔ 차트 연결** — 하락장 기록 행을 호버·탭하면 차트에 그 구간이 음영으로 강조되고, 차트 구간을 호버하면 해당 행이 강조. 가장 "동적"으로 느껴질 요소. (M)

### 3단계 — 동적 요소 (S~M)
- [x] **KPI 카운트업** — 값이 바뀔 때만 300~400ms rAF. 최종값은 즉시 DOM에 두고 표시만 보간. reduced-motion이면 생략. (S)
- [x] **종목 전환 크로스페이드** — `startViewTransition` 있으면 200ms, 없으면 즉시. 사이드바 활성 알약은 위치 이동 transition. 스크롤 위치 유지. (S)
- [x] **스켈레톤 로딩** — 사이드바·KPI·차트 자리에 같은 크기의 회색 블록(레이아웃 점프 없음). 데이터가 500ms 안에 오면 보여 주지 않음. (S)
- [x] **피드백 모션 통일** — 버튼 누름·행 호버·시트 열림 150~200ms, 이징 `cubic-bezier(0.2, 0, 0, 1)`. 첫 로드 카드 페이드는 1회, 총 400ms 이내만 허용. (S)
- [x] (검토) **사이드바 미니 하락률 선** — 종목마다 1년 하락률 스파크라인. 스킬 규칙(KPI에 스파크라인 금지)과 부딪히므로 사이드바에만, 단색 회색, 켜고 끄기 가능. (M)

### 4단계 — 모바일과 위계 (M)
- [x] **모바일 표** — 첫 열 sticky + 가로 스크롤 힌트 확실히, 또는 핵심 열만 보이고 행을 펼쳐 나머지 보기. 잘리는 열 0개가 목표. (M)
- [x] **섹션 접기와 이동** — 사다리·하락장 기록·연도별·읽는 법은 5행 미리보기 + "전체 보기"(일부 있음), 모바일 하단 고정 탭(요약·차트·기준가·기록)으로 점프. (M)
- [x] **컨트롤 한 줄** — 기간 칩·통화·배당·비교를 툴바 한 줄로, 차트 제목 줄은 제목+범례만. (S)
- [x] **읽는 법 위치** — 각 카드의 ⓘ 팝오버로 옮기고 맨 아래 긴 목록은 줄임. (S)

### 5단계 — 마감 (S)
- [x] **reduced-motion 한 곳** — CSS 전역 규칙 + JS 공유 매치미디어. (S)
- [x] **성능** — 캔버스 재생성 횟수, LCP, 모션 총량 측정. 7,000점 decimation 유지 확인. (S)
      2026-12-05 측정(로컬): 전환당 Chart 생성 0회·update 1회, LCP 144ms, long task 0개, decimation 8,521→약 2,000점(1280px)·1,160점(390px), app.js 83KB·style.css 32KB. 고친 것 없음.
- [x] **배포 점검** — sw.js 캐시 VERSION 올리기, 새 자원 SRI, 공유 카드 색을 새 토큰에 맞춤. (S)
- [x] **회귀 확인** — 데스크톱·모바일·다크 3장 캡처 비교, 글자 대비 4.5:1 점검(agent-browser + 스킬 인스펙터). (S)
      2026-12-05 배포 사이트 확인: 데스크톱·모바일·다크 캡처에서 겹침·잘림 없음. 글자 대비 최소 5.0:1(faint/ground, 라이트), 수익률 색 5.6:1 이상. 서비스 워커 캐시 mdd-v2, 콘솔 에러 0. 남은 사소한 점: 차트 기준1·2 라벨이 오른쪽 끝 선에 살짝 닿음.
- [x] **README** — 디자인 원칙 한 절(색 규칙, 모션 규칙). (S)

### 6단계 — 눈에 띄는 변화 (2026-12-05 사용자 결정: "1 + 2 합친 걸로")
1~5단계는 정리와 상호작용이라 정지 화면에서 변화가 작았다. 껍데기를 바꿔 첫 화면이 확실히 달라지게 한다.
- [x] **다크 기본 + 강조색** — 다크를 기본 테마로(토글은 다크·라이트·시스템 순), 더 깊은 다크 팔레트, 강조색은 청록 하나(차트 선 + 글로우, 활성 표시). 손익 빨강·파랑과 겹치지 않게. 큰 숫자 56px. 라이트 테마도 같은 강조색. (M)
- [x] **히어로 띠** — 맨 위에 종목명·코드/유형 칩·고점 대비 하락률 큰 숫자·최근 1년 스파크라인·상태 칩("기준1 아래", "저점매수 구간", "회복 중")을 넣은 띠. 상태에 따라 배경을 옅게 물들임. KPI 블록은 나머지 4개. (M)
- [x] **사이드바 스파크라인** — 빌드가 index.json에 종목별 최근 1년 하락률 52점을 넣고, 사이드바 종목마다 미니 선(회색, 활성은 강조색)을 그림. (M)
- [x] **마감** — 공유 카드·매니페스트 색 맞춤, sw.js VERSION v3, README 디자인 원칙 갱신, 배포 사이트 캡처 확인. (S)

6단계 결과(2026-12-05, 커밋 b40a085 · 2a90d52 · cb74a9a · b3055b1): 배포 사이트에서 저장값 없는 첫 방문이 다크(바탕 #0e0f12)로 뜨고, 히어로 띠·상태 칩·최근 1년 스파크라인, 사이드바 15종목 미니 선(index.json `spark` 52점), KPI 4칸, sw 캐시 v3 를 확인했어요. 콘솔 오류 0. 남은 것: 로컬 Flask(api) 모드는 사이드바에 `spark` 가 없어 빈 자리만 보여요.

### 7단계 — 살아 있는 느낌 (2026-12-05 사용자 의견 "디자인이 좀 정적인 것 같다" → 추천 묶음 1·2·3·5·7 + 8 로 결정)

원칙: 움직임은 데이터와 조작에만 붙이고(장식은 "히어로 배경 흐름" 하나), 전부 OS 동작 줄이기(`RM`)를 따른다. 차트 쪽 모션은 데시메이션 뒤
2,500점 이하에서만 켜서 긴 작업(50ms 초과)이 생기지 않게 한다. 각 항목은 끝나면 커밋·푸시한다.

- [x] **그려지는 선** — 종목 전환마다 차트 선·히어로 스파크라인이 왼쪽→오른쪽으로 그려짐(500ms). 사이드바 미니 선은 첫 로드에 40ms 간격으로 순차 등장. (M)
- [x] **현재 점 맥박** — 차트와 히어로 스파크라인 끝의 "현재" 점이 2초 주기로 은은하게 맥박. (S)
- [x] **범위 전환 모핑** — 전체·20년·10년·5년·직접 기간을 바꿀 때 선이 새 모양으로 흘러감(300ms). 종목 전환은 모핑 대신 그려짐. (M)
- [x] **미끄러지는 알약** — 기간·통화·테마·하락률/가격 세그먼트의 활성 알약이 자리를 옮길 때 미끄러짐(150ms). (S)
- [x] **차트 드래그 구간 선택** — 차트를 가로로 드래그하면 반투명 띠가 따라오고, 놓으면 그 기간이 시작·끝 필터로 들어감. 더블클릭하면 전체로. (M)
- [x] **히어로 배경 흐름** — 상태색 글로우가 8초 주기로 아주 천천히 움직임(동작 줄이기면 정지). (S)
- [x] **마감** — sw.js VERSION v4, README 모션 규칙 갱신, 배포 사이트 캡처 확인. (S)

7단계 결과(2026-12-05, 커밋 3288734 · a3ff6a2 · 812039f · 6e939ea · 0eb3c05 · 0d893cd · d4bd78b): 배포 사이트를 헤드리스 Chrome(CDP 로
`prefers-reduced-motion: no-preference` 에뮬레이션)에서 확인했어요. 로드 직후 `hero-glow`·`dot-pulse` 가 돌고, 종목 전환 420ms 시점에 크로스페이드와
차트 덮개가 살아 있고, 5년 클릭 뒤 알약이 옮겨 가고, sw 캐시 v4, 콘솔 오류 0. 측정: 모핑 프레임은 약 2ms 이지만 기간 클릭 작업은 render 비용을
포함해 약 100~160ms(모핑 전 52~79ms)로 늘었어요 — 한 번짜리 비용이라 받아들였어요. 참고: agent-browser 의 Chrome 은 동작 줄이기가 기본이라
모션 확인은 CDP 스크립트가 필요해요. 남은 것: 터치 기기에서는 드래그 구간 선택이 없어요(스크롤·십자선과 충돌).

## 5. 하지 않을 것
- 차트 라이브러리 교체, 크로스헤어 플러그인 추가, Pretendard 웹폰트(보류).
- 보라·인디고·그라데이션·글래스·아이콘 원형 칩·이모지, 네이비 다크.
- 스크롤 등장·입장 연출 남발, 호버·툴팁 애니메이션, 500ms 넘는 모션.
- 광고칸·큰 히어로·설명문이 결과보다 앞서는 구성.

## 6. 출처
- NN/g 애니메이션 시간: https://www.nngroup.com/articles/animation-duration/
- Apple HIG Motion: https://developer.apple.com/design/human-interface-guidelines/motion
- web.dev prefers-reduced-motion: https://web.dev/articles/prefers-reduced-motion
- Smashing Magazine, 모션 선호 존중: https://www.smashingmagazine.com/2021/10/respecting-users-motion-preferences/
- MDN font-variant-numeric: https://developer.mozilla.org/docs/Web/CSS/font-variant-numeric
- Chart.js 애니메이션: https://www.chartjs.org/docs/latest/configuration/animations.html
- Chart.js progressive line 샘플: https://www.chartjs.org/docs/latest/samples/animations/progressive-line.html
- Chart.js decimation: https://www.chartjs.org/docs/latest/configuration/decimation.html
- Chart.js tooltip(external): https://www.chartjs.org/docs/latest/configuration/tooltip.html
- chartjs-plugin-crosshair: https://github.com/AbelHeinsbroek/chartjs-plugin-crosshair
- uPlot: https://github.com/leeoniya/uPlot · Lightweight Charts: https://tradingview.github.io/lightweight-charts/docs
- View Transitions 지원: https://caniuse.com/view-transitions · scroll-driven animations: https://web.dev/blog/web-platform-10-2026
- Pretendard: https://github.com/orioncactus/pretendard
- 한국·미국 색 관습: https://view.asiae.co.kr/en/article/2026071309151503447
- 참고 화면: https://richcounter.com/calculators/mdd · https://tradingview.github.io/lightweight-charts/ · https://testfol.io/ · https://linear.app/ · https://vercel.com/
- 설치된 스킬: `.claude/skills/design-taste-frontend/references/app-screens.md`, dataviz `references/palette.md`
