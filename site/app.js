(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const MDD = window.MDD;
  // 숫자·날짜·기간 표기는 format.js (순수 함수라 따로 테스트한다)
  const { MINUS, pct, signedPct, money, int, spanParts, span, localISO, timeTicks } = window.FMT;

  // 'static' = GitHub Pages (미리 만든 data/ 파일), 'api' = 로컬 서버(app.py)로 아무 종목이나 조회
  const MODE = window.MDD_MODE === 'api' ? 'api' : 'static';

  const API_EXAMPLES = [
    { code: 'QQQ' }, { code: 'SPY' }, { code: 'SOXX' },
    { code: '005930', label: '삼성전자' }, { code: 'BTCUSD', label: '비트코인' }, { code: 'GCW00', label: '금' },
  ];
  // 회복률 기준을 80%로 두는 유형 (나머지는 90%)
  const LOW_BASE_TYPES = new Set(['ETF', 'INDEX', 'MUTUALFUND']);
  const CURRENCY_NAMES = { USD: '달러', KRW: '원화', JPY: '엔화', EUR: '유로', CNY: '위안', HKD: '홍콩달러', GBP: '파운드' };
  const TYPE_NAMES = {
    ETF: 'ETF', EQUITY: '주식', INDEX: '지수', CRYPTOCURRENCY: '암호화폐',
    FUTURE: '선물', MUTUALFUND: '펀드', CURRENCY: '환율',
  };
  const EPISODE_MIN_DEPTH = -0.10;
  const PREVIEW_ROWS = 5; // 표는 5행만 미리 보여 주고 "전체 보기"로 펼친다
  const LADDER_PREVIEW_ROWS = 7; // 하락 사다리만 7행(0%~−30%): 옆의 하락장 기록 카드(5행 + 달력 + 요약)와 바닥을 맞추려고(3차 6단계 검사기 ragged-row)

  function loadChartMode() {
    try { const m = localStorage.getItem('mdd.chartMode'); return m === 'price' || m === 'overlay' ? m : 'dd'; } catch { return 'dd'; }
  }

  const state = {
    catalog: null, // static 모드의 data/index.json
    raw: null, // 지금 보고 있는 종목의 가격
    code: '', // 지금 보고 있는 종목의 입력 코드
    fx: null,
    views: null,
    viewsKey: '',
    view: 'native',
    baseTouched: false,
    preset: 0,
    req: 0,
    statusKind: '',
    extra: [], // api 모드에서 검색해 본 종목
    ddByCode: {}, // api 모드: 불러온 종목의 현재 하락률
    showAllEpisodes: false,
    showAllYears: false,
    showAllLadder: false,
    showAllSim: false, // 펼침 상태는 종목을 바꿔도 유지, 새로 고침하면 초기화
    cmp: null, // 비교 종목 { raw, fx }
    cmpCode: '',
    cmpNote: '',
    cmpReq: 0,
    cmpKey: '',
    cmpData: null,
    chartMode: loadChartMode(), // 'dd'(하락률) | 'price'(가격, 로그)
  };
  const cache = new Map();
  let chart = null;

  // Chart.js 는 첫 그림 뒤에 불러온다(3차 6단계 폰 성능): 결론·숫자보다 먼저 59KB 를 받고 실행할 이유가 없다. 오기 전의 그리기 요청은 마지막 것만 기억했다가 도착하면 한다
  const CHART_SRC = 'https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js';
  const CHART_SRI = 'sha384-bs/nf9FbdNouRbMiFcrcZfLXYPKiPaGVGplVbv7dLGECccEXDW+S3zjqSKR5ZEaD';
  let chartLoad = null; // null(아직) · 'loading' · 'ok' · 'failed'
  let chartPending = null;
  let chartHold = false; // 첫 로드: 결론이 공개된 뒤에 받는다(3차 폰 성능 — LCP 전에 시작된 요청은 모두 LCP 의 의존으로 셈한다)
  function ensureChartJs() {
    if (chartLoad || typeof Chart !== 'undefined') return;
    if (chartHold) return; // 공개 뒤 load() 가 다시 부른다(chartPending 이 남아 있다)
    chartLoad = 'loading';
    const s = document.createElement('script');
    s.src = CHART_SRC; s.integrity = CHART_SRI; s.crossOrigin = 'anonymous'; s.async = true;
    const done = (ok) => { chartLoad = ok ? 'ok' : 'failed'; const f = chartPending; chartPending = null; if (f) f(); };
    s.onload = () => done(true);
    s.onerror = () => done(false);
    document.head.append(s);
  }

  // 그리기 뒤 한 프레임에 레이아웃 읽기를 모은다(3차 6단계 폰 성능): render() 도중 offsetLeft·getBoundingClientRect 를 읽으면 그때마다 강제 레이아웃이 돈다.
  // late 는 쓰기(라벨 숨김 등)를 하는 일 — 다른 읽기들 뒤에 돌려 레이아웃을 한 번만 돌린다
  const afterPaint = (() => {
    const early = new Set(), late = new Set();
    let scheduled = false;
    return (fn, isLate = false) => {
      (isLate ? late : early).add(fn);
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        const fns = [...early, ...late];
        early.clear(); late.clear();
        for (const f of fns) f();
      });
    };
  })();

  /* ---------- 작은 도우미 ---------- */

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value == null || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key === 'style') Object.assign(node.style, value);
      else node.setAttribute(key, value);
    }
    for (const child of children.flat()) {
      if (child == null || child === false) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const norm = (s) => String(s || '').replace(/\s+/g, '').toUpperCase();

  const fmtDay = (day) => (day == null ? '–' : MDD.dayToISO(day).replaceAll('-', '.'));

  // 기간을 단위만 작게 쓴 노드로
  const spanNode = (days) => {
    const p = spanParts(days);
    return p ? p.flatMap(([n, u]) => [String(n), el('small', { text: u })]) : ['–'];
  };

  function css(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  // kind: 'info' | 'error' | 'compute'(기간 설정 오류 — 설정을 고치면 저절로 지운다)
  // retry 를 주면 "다시 시도" 단추를 붙인다 (네트워크 오류·타임아웃·깨진 데이터처럼 다시 받으면 될 수 있는 실패)
  function setStatus(text, kind = 'info', retry = null) {
    const box = $('status');
    box.textContent = text;
    if (text && retry) {
      const btn = el('button', { type: 'button', class: 'mini-btn status-retry', text: '다시 시도' });
      btn.addEventListener('click', retry);
      box.append(' ', btn);
    }
    box.hidden = !text;
    box.classList.toggle('error', !!text && kind !== 'info');
    state.statusKind = text ? kind : '';
  }

  // 실패했을 때: 이전 종목의 결과를 숨기고 제목에 오류 상태를 보여 준다
  function showFailure(title) {
    skelClear(true);
    $('result').hidden = true;
    $('name').textContent = title;
    $('finding').replaceChildren();
    $('symbol-meta').textContent = '';
    clearHero();
    document.title = `${title} · MDD 분석기`;
  }

  /* ---------- 첫 로드 스켈레톤 ----------
     500ms 안에 데이터가 오면 보이지 않고, 보였다면 최소 300ms 유지한다. 종목 전환 때는 쓰지 않는다(이전 화면 흐림 사용). */
  const skel = { timer: 0, shownAt: 0 };

  function skelBegin() {
    if (state.raw || skel.timer || skel.shownAt) return;
    skel.timer = setTimeout(skelShow, 500);
  }

  // 스켈레톤을 지금 띄운다 — skelBegin 의 타이머, 또는 데이터는 왔는데 글꼴을 기다려야 할 때(force)
  function skelShow(force) {
      skel.timer = 0;
      if ((state.raw && force !== true) || skel.shownAt) return;
      skel.shownAt = Date.now();
      document.body.classList.add('skel');
      const blk = (cls, w) => el('span', { class: `sk ${cls}`, style: { width: w } });
      if (!$('watchlist').childElementCount) {
        // 줄 수는 실제 목록과 같게(목록이 이미 왔으면) — 바뀔 때 아래 꼬리말이 밀리지 않게(데스크톱 CLS). 아직 모르면 8줄
        const n = Math.max(1, Math.min(entries().length || 8, 15));
        const widths = ['70%', '55%', '64%', '48%', '60%', '52%', '66%', '58%'];
        $('watchlist').replaceChildren(...Array.from({ length: n }, (_, i) =>
          el('div', { class: 'watch sk-row', 'aria-hidden': 'true' }, blk('sk-line', widths[i % widths.length]), blk('sk-line', '28px'))));
      }
      if (!$('kpis').childElementCount) {
        $('kpis').replaceChildren(...['55%', '60%', '50%', '58%'].map((w) =>
          el('div', { class: 'kpi', 'aria-hidden': 'true' },
            el('div', { class: 'kpi-label' }, blk('sk-label', '45%')),
            el('div', { class: 'kpi-value' }, blk('sk-value', w)),
            el('div', { class: 'kpi-sub' }, ...Array.from({ length: 3 }, (_, n) => blk('sk-label', n === 0 ? '90%' : '65%'))))));
      }
      $('result').hidden = false;
  }

  // 스켈레톤이 보이고 있었다면 최소 유지 시간(300ms)이 찰 때까지 기다린다
  async function skelHold() {
    clearTimeout(skel.timer);
    skel.timer = 0;
    if (!skel.shownAt) return;
    const wait = skel.shownAt + 300 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }

  function skelClear(hideResult) {
    clearTimeout(skel.timer);
    skel.timer = 0;
    if (!skel.shownAt) return;
    skel.shownAt = 0;
    document.body.classList.remove('skel');
    if (hideResult) { $('kpis').replaceChildren(); $('result').hidden = true; }
  }

  /* ---------- 데이터 불러오기 ---------- */

  // 불러오기: 15초 타임아웃. 네트워크 오류·타임아웃·5xx·깨진 응답은 1초 뒤 한 번 더 받아 본다.
  // 4xx 는 다시 받아도 같으니 바로 실패. 실패 오류에는 retryable 을 달아 "다시 시도" 단추를 보일지 정한다
  const FETCH_TIMEOUT = 15000;
  async function getJSON(url, { retries = 1, timeoutMs = FETCH_TIMEOUT } = {}) {
    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 1000));
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      let res;
      try {
        res = await fetch(url, { signal: ctrl.signal });
      } catch (err) {
        lastErr = new Error(err && err.name === 'AbortError'
          ? `${timeoutMs / 1000}초 안에 응답이 없었어요. 잠시 뒤 다시 시도해 주세요.`
          : MODE === 'api'
            ? '서버에 연결하지 못했어요. app.py가 실행 중인지 확인해 주세요.'
            : '데이터를 불러오지 못했어요. 인터넷 연결을 확인해 주세요.');
        lastErr.retryable = true;
        continue;
      } finally {
        clearTimeout(timer);
      }
      let body = null;
      try {
        body = await res.json();
      } catch {
        // JSON이 아닌 응답(404 페이지, 잘린 파일 등)
      }
      if (!res.ok) {
        lastErr = new Error((body && body.error) || `데이터를 불러오지 못했어요 (HTTP ${res.status}).`);
        lastErr.status = res.status;
        lastErr.retryable = res.status >= 500 || res.status === 429;
        if (!lastErr.retryable) break;
        continue;
      }
      if (!body) {
        lastErr = new Error('데이터 형식이 올바르지 않아요.');
        lastErr.retryable = true;
        continue;
      }
      return body;
    }
    throw lastErr;
  }

  // 받은 JSON 이 깨졌으면(길이 불일치·키 누락) 오류로 바꾼다. 배포 중에 잠깐 그럴 수 있으니 다시 시도는 열어 둔다
  const checked = (check) => (body) => {
    const why = check(body);
    if (why) {
      const err = new Error(why);
      err.retryable = true;
      throw err;
    }
    return body;
  };

  function cached(key, fn) {
    if (!cache.has(key)) {
      cache.set(key, fn().catch((err) => {
        cache.delete(key);
        throw err;
      }));
    }
    return cache.get(key);
  }

  function entries() {
    if (MODE === 'static') return sortByPins((state.catalog && state.catalog.tickers) || []);
    const seen = new Set(API_EXAMPLES.map((e) => norm(e.code)));
    return [...API_EXAMPLES, ...state.extra.filter((e) => !seen.has(norm(e.code)))];
  }

  function findEntry(query) {
    const q = norm(query);
    return entries().find((e) => [e.code, e.symbol, e.label, e.name].some((v) => v && norm(v) === q)) || null;
  }

  // 야후에서 못 받아 지난 배포 데이터를 유지한 종목이면 그 사실을 알린다 (index 의 stale_since = 처음 못 받은 날의 배포 날짜)
  function staleNote(raw) {
    const entry = findEntry(raw.code);
    if (!entry || !entry.stale_since) return null;
    const { days } = MDD.dataAge(entry.stale_since, Date.now(), 0);
    const ago = days == null ? '' : ` (${Math.max(1, Math.round(days))}일 전)`;
    return `⚠ 야후에서 새 데이터를 받지 못해 ${entry.stale_since.replaceAll('-', '.')} 배포 데이터예요${ago}`;
  }

  async function getPrices(query) {
    if (MODE === 'api') {
      const prices = await cached(`p:${norm(query)}`, () => getJSON(`api/prices?q=${encodeURIComponent(query)}`).then(checked(MDD.checkPrices)));
      const known = findEntry(query);
      return { ...prices, label: known ? known.label : null, code: known ? known.code : query.trim().toUpperCase() };
    }
    const entry = findEntry(query);
    if (!entry) throw new Error(`'${query}'는 이 사이트 종목 목록에 없어요. 종목 목록에서 골라 주세요.`);
    const prices = await cached(`p:${entry.file}`, () => getJSON(`data/${entry.file}`).then(checked(MDD.checkPrices)));
    return { ...prices, label: entry.label, code: entry.code };
  }

  async function getFx(currency) {
    if (!currency || currency === 'KRW') return null;
    try {
      if (MODE === 'api') {
        return await cached(`fx:${currency}`, () => getJSON(`api/fx?currency=${encodeURIComponent(currency)}`).then(checked(MDD.checkSeries)));
      }
      const rel = state.catalog && state.catalog.fx && state.catalog.fx[currency];
      if (!rel) return null;
      return await cached(`fx:${currency}`, () => getJSON(`data/${rel}`).then(checked(MDD.checkSeries)));
    } catch {
      return null; // 환율이 없어도 현지 통화 기준은 볼 수 있게 한다
    }
  }

  // 종목 가격과 환율을 함께 받는다. static 모드는 목록에 통화가 있어 환율 요청을 가격 요청과 같이 보낸다(3차 폰 성능: 사슬 한 단 줄임).
  // getFx 는 실패하면 null 을 돌려주므로 먼저 보낸 약속이 버려져도 unhandled rejection 이 없다
  async function getPricesAndFx(query) {
    const entry = MODE === 'static' ? findEntry(query) : null;
    const early = entry ? getFx(entry.currency) : null;
    const pendingBrief = getBrief(entry);
    const raw = await getPrices(query);
    const fx = early && entry.currency === raw.currency ? await early : await getFx(raw.currency);
    return { raw, fx, brief: await briefFor(raw, pendingBrief) };
  }

  // AI 브리핑(정적 모드만): 가격 파일과 같은 이름의 data/brief/<파일>. 없거나 깨지면 null — 카드만 안 보이고 나머지는 그대로.
  // 가격과 같이 보내고(머리 스크립트가 미리 받는다) 가격이 온 뒤로는 1.5초까지만 기다린다. 날짜가 가격 마지막 날과 다르면 버린다
  const BRIEF_WAIT = 1500;
  // 화면에 카드를 보일지. 2026-12-09 사용자 결정으로 숨김 — 품질을 다시 본 뒤 살릴지 정한다. false 면 브리핑 파일을 받지도 미리 받지도 않는다
  // (배포의 브리핑 만들기는 그대로 돌아 data/brief/ 에 쌓인다). 살리려면 true 로 바꾸고 index.html 머리 스크립트 기본 목록에 'brief/QQQ.json' 을 되돌린다
  const SHOW_BRIEF = false;
  function getBrief(entry) {
    if (!SHOW_BRIEF || MODE !== 'static' || !entry) return Promise.resolve(null);
    return cached(`b:${entry.file}`, () => getJSON(`data/brief/${entry.file}`, { retries: 0, timeoutMs: 5000 })).catch(() => null);
  }
  async function briefFor(raw, pending) {
    let timer = 0;
    const late = new Promise((r) => { timer = setTimeout(r, BRIEF_WAIT, null); });
    const brief = await Promise.race([pending, late]);
    clearTimeout(timer);
    const last = raw && raw.d && raw.d.length ? MDD.dayToISO(raw.d[raw.d.length - 1]) : '';
    return brief && typeof brief === 'object' && brief.date === last ? brief : null;
  }

  async function loadCatalog() {
    if (MODE === 'api') return;
    try {
      state.catalog = await getJSON('data/index.json').then(checked(MDD.checkIndex));
      savePrefetchHint();
    } catch (err) {
      const e = new Error(err.status === 404
        ? '아직 데이터가 없어요. python scripts/build_data.py 를 실행하거나, GitHub Actions 배포가 끝났는지 확인해 주세요.'
        : err.message);
      e.retryable = !!err.retryable;
      throw e;
    }
  }

  // 3차 폰 성능: 다음 방문의 index.html 머리 스크립트가 데이터 파일을 미리 받을 수 있게, 목록(코드·심볼·이름 → [종목 파일, 환율 파일])과
  // 기본으로 열 종목(핀 반영)을 남긴다. 핀을 바꾸면 기본 종목도 바뀌므로 saveWatchPrefs 에서도 다시 쓴다
  const PREFETCH_KEY = 'mdd.prefetch';
  function savePrefetchHint() {
    if (MODE !== 'static' || !state.catalog) return;
    try {
      const fx = state.catalog.fx || {};
      const map = {};
      for (const e of state.catalog.tickers) {
        const files = [e.file, fx[e.currency] || null, SHOW_BRIEF ? `brief/${e.file}` : null];
        for (const k of [e.code, e.symbol, e.label, e.name]) if (k) map[norm(k)] = files;
      }
      const list = entries();
      localStorage.setItem(PREFETCH_KEY, JSON.stringify({ first: list.length ? norm(list[0].code) : '', map }));
    } catch { /* 저장 못 해도 괜찮아요 */ }
  }

  // 첫 로드 카드 페이드: 한 번만. 최대 8개까지 28ms 간격(마지막 끝 약 400ms), 이후는 끝나면 클래스 제거
  let introPending = false;
  function startIntro() {
    if (RM.matches) return;
    const root = $('result');
    const items = [...root.querySelectorAll(':scope > .kpis, .panel')];
    items.forEach((n, i) => { n.style.animationDelay = `${Math.min(i, 7) * 28}ms`; });
    root.classList.add('intro');
    setTimeout(() => {
      root.classList.remove('intro');
      items.forEach((n) => { n.style.animationDelay = ''; });
    }, 7 * 28 + 200 + 50);
  }

  // 3차 폰 성능: 첫 그림은 글꼴이 온 뒤에 한 번만 그린다. 데이터가 미리받기로 글꼴보다 먼저 오면 시스템 글꼴로 그려진 뒤 글꼴이 바뀌면서
  // 글자 폭이 달라 줄이 밀리고(CLS) 화면 전체가 다시 레이아웃된다. 글꼴 파일(사이트 글자만 담은 부분집합 2개, 같은 origin, index.html 이 preload)
  // 까지 기다리되 2초를 넘기지 않는다. 두 번째 방문부터는 캐시에서 바로 온다.
  // 기다리는 동안 보일 게 없으면(데이터가 스켈레톤 500ms 전에 왔다) 스켈레톤을 바로 띄운다
  const FONT_PROBE = [['Noto Sans KR', '한'], ['Geist', 'A']];
  function fontsReady() {
    return FONT_PROBE.every(([family, ch]) => document.fonts.check(`400 16px "${family}"`, ch));
  }
  async function fontsSettled() {
    if (!document.fonts || !document.fonts.load) return;
    if (fontsReady()) return;
    if (!skel.shownAt) skelShow(true);
    const loads = FONT_PROBE.map(([family, ch]) => document.fonts.load(`400 16px "${family}"`, ch).catch(() => null));
    await Promise.race([Promise.all(loads), new Promise((r) => setTimeout(r, 2000))]);
    performance.mark('mdd:fonts');
  }

  async function load(query) {
    const q = String(query || '').trim();
    if (!q) return false;
    const my = ++state.req;
    setStatus(`${q.toUpperCase()} 불러오는 중…`);
    document.body.classList.add('loading');
    $('result').setAttribute('aria-busy', 'true');
    let deferredDone = false;
    try {
      const { raw, fx, brief } = await getPricesAndFx(q);
      if (my !== state.req) return false;
      const skelFirst = !!skel.shownAt; // 데이터보다 스켈레톤이 먼저 떠 있었다(느린 망) — 첫 그림의 카드 자리가 예약돼 있지 않다
      await skelHold();
      if (my !== state.req) return false;

      const hadPrev = !!state.raw;
      state.raw = raw;
      state.code = raw.code;
      applyLevels(raw);
      state.fx = fx;
      state.viewsKey = '';
      if (!state.baseTouched) $('base').value = LOW_BASE_TYPES.has(raw.type) ? 80 : 90;
      if (MODE === 'api') rememberApiTicker(raw);
      updateUrl();
      setStatus('');
      // 종목 전환: 흐림 → 데이터 도착 → (View Transition 안에서) 교체 + 흐림 해제 → 200ms 크로스페이드
      if (hadPrev && document.startViewTransition && !RM.matches) {
        const done = () => { document.body.classList.remove('loading', 'vt'); $('result').removeAttribute('aria-busy'); };
        document.body.classList.add('vt');
        let t;
        const paint = () => { cancelDraw(); drawing = true; try { renderBrief(brief); render(); } finally { drawing = false; } };
        try {
          t = document.startViewTransition(() => { paint(); done(); });
        } catch { paint(); playDraw(); return true; }
        deferredDone = true;
        t.finished.then(done, done);
        // 크로스페이드(200ms)가 끝난 뒤에 그려짐 시작 → 두 모션이 순차. 그 사이 선은 숨긴 상태로 대기
        t.finished.then(playDraw, playDraw);
      } else {
        if (!hadPrev) {
          // 브리핑 카드는 시스템 글꼴이라 글꼴을 기다리지 않고 지금 넣는다 — 글꼴을 기다리며 스켈레톤이 뜨면 카드 자리까지 같이 잡혀
          // 공개 때 아래가 밀리지 않는다. 스켈레톤이 데이터보다 먼저 떠 있었다면 이번 첫 그림에서는 카드를 뺀다(다음 종목부터 보여요)
          renderBrief(skelFirst ? null : brief, skelFirst && !!brief);
          await fontsSettled(); // 첫 그림은 글꼴이 온 뒤에 한 번만 그린다(시스템 글꼴로 그렸다 바꾸면 줄이 밀리고 전부 다시 레이아웃)
          if (my !== state.req) return false;
        } else {
          renderBrief(brief);
        }
        cancelDraw();
        drawing = true;
        let staged = null;
        chartHold = !hadPrev;
        try { staged = render(!hadPrev); } finally { drawing = false; }
        playDraw();
        if (!hadPrev) { // 글꼴까지 왔으니 드러낸다: 스켈레톤을 걷고 카드 등장 시작. Chart.js 와 서비스 워커는 이제부터
          skelClear(false); startIntro();
          document.body.classList.remove('pre');
          performance.mark('mdd:reveal');
          chartHold = false;
          if (chartPending) ensureChartJs();
          scheduleServiceWorker(1000);
        }
        if (staged) await staged; // 표까지 그려진 뒤에 finally(loading 해제)가 돈다
      }
      return true;
    } catch (err) {
      if (my !== state.req) return false;
      state.raw = null;
      state.viewsKey = '';
      renderBrief(null);
      showFailure('불러오지 못했어요');
      setStatus(err.message, 'error', err.retryable ? () => load(q) : null);
      return false;
    } finally {
      if (my === state.req) { skelClear(false); document.body.classList.remove('pre'); }
      if (refreshPending && my === state.req) setTimeout(() => { if (refreshPending) scheduleRefresh(); }, 0);
      if (introPending) { introPending = false; startIntro(); }
      if (my === state.req && !deferredDone) {
        document.body.classList.remove('loading');
        $('result').removeAttribute('aria-busy');
      }
    }
  }

  // api 모드: 검색해 본 종목을 목록에 남기고, 전체 기간 고점 대비 하락률을 표시한다
  function rememberApiTicker(raw) {
    const key = norm(raw.code);
    if (!findEntry(raw.code)) state.extra.push({ code: raw.code, name: raw.name });
    const valid = raw.close.filter((v) => v != null && Number.isFinite(v) && v > 0);
    if (valid.length) {
      let peak = 0;
      for (const v of valid) if (v > peak) peak = v;
      state.ddByCode[key] = valid[valid.length - 1] / peak - 1;
    } else {
      delete state.ddByCode[key];
    }
    renderWatchlist();
  }

  function updateUrl() {
    const params = new URLSearchParams({ q: state.code });
    if ($('start').value) params.set('start', $('start').value);
    if ($('end').value) params.set('end', $('end').value);
    if ($('adjusted').checked) params.set('adjusted', '1');
    if (state.cmpCode) params.set('compare', state.cmpCode);
    history.replaceState(null, '', `?${params}`);
  }

  /* ---------- 두 종목 비교 ---------- */

  // 비교 종목을 현재 종목과 같은 로더로 받는다. 빈 값이면 비교를 끄고, 실패하면 조용히 끄고 안내만 남긴다
  async function loadCompare(query) {
    const q = String(query || '').trim();
    const my = ++state.cmpReq;
    state.cmpKey = '';
    if (!q) {
      state.cmp = null; state.cmpCode = ''; state.cmpNote = '';
    } else {
      try {
        const { raw, fx } = await getPricesAndFx(q);
        if (my !== state.cmpReq) return;
        state.cmp = { raw, fx };
        state.cmpCode = raw.code;
        state.cmpNote = '';
      } catch {
        if (my !== state.cmpReq) return;
        state.cmp = null; state.cmpCode = '';
        state.cmpNote = `비교 종목 '${q}'를 불러오지 못해서 비교를 껐어요.`;
      }
    }
    if (state.code) updateUrl();
    render();
  }

  // 같은 기간·통화·배당 설정으로 두 종목을 함께 있는 기간으로 맞춰 다시 분석한다. 실패하면 null(이유는 state.cmpNote)
  function getCompareData(view) {
    const c = state.cmp;
    if (!c) return null;
    const key = [state.viewsKey, state.view, c.raw.symbol, c.fx ? c.fx.symbol : ''].join('|');
    if (state.cmpKey === key) return state.cmpData;
    state.cmpKey = key;
    state.cmpData = null;
    const name = c.raw.label || c.raw.name;
    try {
      const adjusted = $('adjusted').checked && !!c.raw.adj;
      const start = $('start').value;
      const end = $('end').value;
      const cut = MDD.slice(c.raw.d, adjusted ? c.raw.adj : c.raw.close,
        start ? MDD.isoToDay(start) : null, end ? MDD.isoToDay(end) : null);
      let ser = cut;
      if (state.view === 'krw' && c.raw.currency && c.raw.currency !== 'KRW') {
        if (!c.fx) { state.cmpNote = `${name}의 환율 데이터가 없어서 원화 기준 비교는 껐어요.`; return null; }
        ser = MDD.toKrw(cut.days, cut.values, c.fx.d, c.fx.close);
      }
      const days = view.series.days;
      const lo = Math.max(days[0], ser.days[0]);
      const hi = Math.min(days[days.length - 1], ser.days[ser.days.length - 1]);
      if (!(hi - lo >= 30)) { state.cmpNote = `${name}와 함께 있는 기간이 너무 짧아서 비교는 껐어요.`; return null; }
      const a = MDD.slice(days, view.series.close, lo, hi);
      const b = MDD.slice(ser.days, ser.values, lo, hi);
      state.cmpData = {
        name, lo, hi,
        main: MDD.analyze(a.days, a.values),
        cmp: MDD.analyze(b.days, b.values),
      };
      state.cmpNote = '';
    } catch {
      state.cmpNote = `${name} 비교는 선택한 기간의 데이터가 부족해서 껐어요.`;
    }
    return state.cmpData;
  }

  function renderCompareNote(view) {
    const note = $('compare-note');
    if (state.chartMode !== 'dd' && state.cmp) { note.textContent = '비교는 하락률 보기에서만 볼 수 있어요.'; return; }
    const d = state.cmp && getCompareData(view);
    note.textContent = d
      ? `${d.name}와 함께 있는 기간(${fmtDay(d.lo)} ~ ${fmtDay(d.hi)})만 보고, 그 안에서 두 곡선의 고점을 다시 잡았어요.`
      : state.cmpNote;
  }

  function renderCompareControls() {
    const sel = $('compare-select');
    const inp = $('compare-input');
    sel.hidden = MODE !== 'static';
    inp.hidden = MODE === 'static';
    $('compare-box').classList.toggle('on', !!state.cmpCode);
    if (MODE === 'static') {
      const list = entries();
      if (sel.options.length !== list.length + 1) {
        sel.replaceChildren(new Option('없음', ''), ...list.map((e) => new Option(e.label || e.name || e.code, e.code)));
      }
      sel.value = state.cmpCode || '';
    } else if (document.activeElement !== inp) {
      inp.value = state.cmpCode || '';
    }
  }

  /* ---------- 계산 ---------- */

  function readSettings() {
    return MDD.parseSettings($('base').value, ['t1', 't2', 't3'].map((id) => $(id).value));
  }

  // 기간·배당 반영 설정이 바뀔 때만 다시 계산한다.
  function getViews() {
    const raw = state.raw;
    const adjusted = $('adjusted').checked && !!raw.adj;
    const start = $('start').value;
    const end = $('end').value;
    const key = [raw.symbol, adjusted, start, end, state.fx ? state.fx.symbol : ''].join('|');
    if (key === state.viewsKey) return state.views;
    state.views = MDD.buildViews(raw, { adjusted, start, end, fx: state.fx });
    state.viewsKey = key;
    return state.views;
  }

  /* ---------- 화면 그리기 ---------- */

  function render(staged = false) {
    if (!state.raw) return null;
    if (costState.symbol !== state.raw.symbol) loadCost();
    let views;
    try {
      views = getViews();
    } catch (err) {
      showFailure(`${state.raw.label || state.raw.name} · 확인 필요`);
      setStatus(err.message, 'compute');
      return;
    }
    if (state.statusKind === 'compute') setStatus('');

    if (!views.krw && state.view === 'krw') state.view = 'native';
    const view = views[state.view];
    const cur = view.currency;
    const { base, thresholds } = readSettings();
    const buy = MDD.buyLine(view.distribution, base);

    $('result').hidden = false;
    renderControls(views);
    renderCompareControls();
    renderTitle(views, view, cur);
    renderHero(view, cur, thresholds, buy);
    renderKpis(view.summary, cur);
    renderPeriods();
    renderLevels(view, cur, thresholds, buy, base);
    renderCost(view, cur);
    renderChart(view, cur, thresholds, buy);
    renderCompareNote(view);
    markWatch();
    // 표 넷은 첫 로드에서만 다음 태스크로(3차 6단계 폰 성능): 결론·숫자가 먼저 그려지고(LCP), 긴 태스크가 둘로 나뉜다.
    // 그 사이 body.staging 이 표 자리를 가린다(스켈레톤과 같은 규칙). 종목 전환·기간 변경은 지금처럼 한 번에
    const tables = () => {
      renderLadder(view, cur, base, buy);
      renderEpisodes(view);
      renderCalendar();
      renderSimulation(view, cur, thresholds, buy);
      renderYearly(view, cur);
      afterPaint(updateScrollHints);
    };
    if (!staged) { tables(); return null; }
    document.body.classList.add('staging');
    return new Promise((resolve) => requestAnimationFrame(() => setTimeout(() => {
      document.body.classList.remove('staging');
      if (state.views === views) tables(); // 그 사이 다른 종목·기간으로 바뀌었으면 그쪽이 이미 다 그렸다
      resolve();
    }, 0)));
  }

  function renderControls(views) {
    const raw = state.raw;
    const nativeCur = raw.currency;
    $('currency').hidden = !nativeCur || nativeCur === 'KRW';
    $('currency-native').textContent = CURRENCY_NAMES[nativeCur] || nativeCur || '현지통화';
    for (const b of $('chart-mode').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.mode === state.chartMode));
    for (const b of $('currency').querySelectorAll('button')) {
      b.setAttribute('aria-pressed', String(b.dataset.view === state.view));
      if (b.dataset.view === 'krw') {
        b.disabled = !views.krw;
        b.title = views.krw ? '' : (views.krwNote || '원화 기준을 계산할 수 없어요.');
      }
    }
    const adj = $('adjusted');
    adj.disabled = !raw.adj;
    adj.closest('label').title = raw.adj ? '' : '이 종목은 배당 반영 가격이 종가와 같아요.';
  }

  // 공유 페이지 폴더: index.json의 file에서 .json을 뗀 이름. static 모드에서 목록에 있는 종목만
  function shareStem() {
    if (MODE !== 'static' || !state.raw) return null;
    const q = norm(state.raw.code || '');
    const e = entries().find((x) => [x.code, x.symbol].some((v) => v && norm(v) === q));
    return e && e.file ? e.file.replace(/\.json$/i, '') : null;
  }

  function renderShare() {
    const btn = $('share-link');
    btn.hidden = !shareStem();
    btn.textContent = '링크 복사';
  }

  async function copyShareLink() {
    const stem = shareStem();
    if (!stem) return;
    const dir = location.pathname.replace(/[^/]*$/, '');
    const url = `${location.origin}${dir}s/${stem}/`;
    const btn = $('share-link');
    try {
      await navigator.clipboard.writeText(url);
      btn.textContent = '복사했어요';
      clearTimeout(copyShareLink.timer);
      copyShareLink.timer = setTimeout(() => { btn.textContent = '링크 복사'; }, 2000);
    } catch {
      window.prompt('이 링크를 복사해 주세요', url);
    }
  }

  function renderTitle(views, view, cur) {
    const raw = state.raw;
    const s = view.summary;
    const title = raw.label || raw.name;
    $('name').textContent = title;
    document.title = `${title} · MDD 분석기`;

    // 코드 · 유형 · 통화는 칩, 기간·거래일은 작은 글자
    $('hero-chips').replaceChildren(...[
      raw.symbol,
      TYPE_NAMES[raw.type] || raw.type,
      `${CURRENCY_NAMES[cur] || cur} 기준${views.adjusted ? ' · 배당 반영' : ''}`,
    ].filter(Boolean).map((t) => el('span', { class: 'chip', text: t })));
    $('symbol-meta').textContent = [
      title !== raw.name ? raw.name : null,
      `${fmtDay(s.first_day)} ~ ${fmtDay(s.last_day)} · ${int(s.days)}거래일`,
      staleNote(raw),
    ].filter(Boolean).join(' · ');
    $('sr-live').textContent = `${title}, 고점 대비 ${pct(s.current_dd)}`;
    renderShare();

    // 이 화면의 발견: 지금 위치와, 그게 역사적으로 얼마나 흔한지
    const f = $('finding');
    f.replaceChildren();
    const since = `${fmtDay(s.first_day)} 이후 거래일의 `;
    if (s.current_dd > -0.0005) {
      f.append('지금이 조회 기간의 최고가예요. ', since, el('strong', { text: pct(s.deeper_than_now_pct) }), '는 지금보다 아래에 있었어요.');
    } else {
      // 2차 디자인 3단계-3: 최고가·차이는 등락 한 쌍(hero-pair)이 말하므로, 여기엔 "역사적으로 얼마나 흔한지" 한 문장만
      f.append(since, el('strong', { text: pct(s.deeper_than_now_pct) }), '는 지금보다 깊이 빠져 있었어요.');
    }
    const note = state.view === 'krw' || !views.krw ? views.krwNote : null;
    if (note) f.append(el('br'), note);
  }

  // 모션 줄이기 설정(reveal·카운트업 공용)
  const RM = window.matchMedia('(prefers-reduced-motion: reduce)');

  // KPI 카운트업: 값이 바뀔 때만 이전 표시값→새 값을 0.35초 보간한다(서식은 매 프레임 그대로 적용).
  // 최종값은 DOM 의 data-value 와 처음 텍스트에 즉시 두고 화면 글자만 움직인다. 첫 로드·통화 변경은 즉시 표시.
  const kpiState = {};
  const KPI_MS = 350;
  const easeOut = (t) => 1 - Math.pow(1 - t, 4);
  function countUp(node, id, num, cur) {
    const prev = kpiState[id];
    if (prev && prev.raf) cancelAnimationFrame(prev.raf);
    const st = { target: num.value, cur, shown: num.value, raf: 0, node, fmt: num.fmt };
    kpiState[id] = st;
    if (!prev || prev.cur !== cur || RM.matches || !Number.isFinite(prev.shown) || !Number.isFinite(num.value) || prev.shown === num.value) return;
    const from = prev.shown;
    const to = num.value;
    st.shown = from;
    const t0 = performance.now();
    node.classList.add('counting');
    const tick = (now) => {
      const t = Math.min(1, (now - t0) / KPI_MS);
      st.shown = t >= 1 ? to : from + (to - from) * easeOut(t);
      node.textContent = num.fmt(st.shown);
      if (t < 1) st.raf = requestAnimationFrame(tick);
      else { st.raf = 0; node.classList.remove('counting'); }
    };
    node.textContent = num.fmt(from);
    st.raf = requestAnimationFrame(tick);
  }

  // 설정이 바뀌면 진행 중인 카운트업·reveal·intro 를 즉시 최종 상태로
  RM.addEventListener('change', () => {
    if (!RM.matches) return;
    for (const st of Object.values(kpiState)) {
      if (!st.raf) continue;
      cancelAnimationFrame(st.raf);
      st.raf = 0;
      st.shown = st.target;
      st.node.textContent = st.fmt(st.target);
      st.node.classList.remove('counting');
    }
    document.querySelectorAll('.chart-reveal').forEach((c) => c.remove());
    const root = $('result');
    root.classList.remove('intro');
    root.querySelectorAll('[style*="animation-delay"]').forEach((n) => { n.style.animationDelay = ''; });
    document.documentElement.classList.remove('theme-switching');
  });


  function kpi(label, value, sub, opts = {}) {
    const valueNode = el('div', opts.id ? { class: 'kpi-value', 'data-kpi': opts.id } : { class: 'kpi-value' }, value);
    if (opts.num) {
      valueNode.setAttribute('data-value', String(valueNode.textContent));
      countUp(valueNode, opts.id, opts.num, opts.cur);
    }
    return el('div', { class: opts.lead ? 'kpi lead' : 'kpi' },
      el('div', { class: 'kpi-label' }, label, opts.help ? el('button', { type: 'button', class: 'info', 'aria-label': '설명', 'aria-expanded': 'false', 'data-help': 'help-kpi' }, 'ⓘ') : null),
      valueNode,
      sub ? el('div', { class: 'kpi-sub', text: sub }) : null);
  }

  // 회복에 필요한 수익률 문구: +13.0%, 1,000%를 넘으면 소수 없이
  function recoverText(v) {
    return Number.isFinite(v) ? signedPct(v, v >= 10 ? 0 : 1) : '–';
  }

  function clearHero() {
    $('hero-num').textContent = '';
    $('hero-sub').textContent = '';
    $('hero-status').replaceChildren();
    $('verdict-text').replaceChildren();
    $('hero-chips').replaceChildren();
    $('hero-spark').replaceChildren();
    $('hero-spark-box').querySelector('.spark-dot')?.remove();
    $('hero').className = 'hero hero--calm';
  }

  // 히어로 띠: 큰 하락률 · 상태 칩 · 배경 틴트 · 최근 1년 스파크라인
  // 상태 판정(우선순위 순, 칩 최대 2개): 저점매수(dd <= buy.level/100) → 기준N 아래(통과한 가장 깊은 기준 t.level)
  // → 회복 중(현재 에피소드 저점 대비 상승률 > 0, dd < 0) → 고점(dd == 0)
  // AI 브리핑 카드 "오늘 볼 것". 문장(최대 3) · 7일 안의 공식 일정 · 출처 링크. 문장도 일정도 없으면 숨긴다.
  // 글은 textContent 로만 넣고(el), 링크는 https 이면서 아래 공식 사이트일 때만 단다 — 브리핑 파일은 LLM · 공시 제목을 거친 글이라 그대로 믿지 않는다
  const BRIEF_HOSTS = new Set(['www.sec.gov', 'dart.fss.or.kr', 'www.federalreserve.gov', 'www.bok.or.kr', 'www.bls.gov']);
  function briefLink(url) {
    try {
      const u = new URL(String(url));
      return u.protocol === 'https:' && BRIEF_HOSTS.has(u.hostname) ? u.href : null;
    } catch { return null; }
  }
  const textOf = (v) => (typeof v === 'string' ? v.trim() : '');
  function renderBrief(brief, deferred = false) {
    const box = $('brief');
    if (deferred) box.dataset.deferred = '1'; else delete box.dataset.deferred;
    const lines = (brief && Array.isArray(brief.sentences) ? brief.sentences : []).map((x) => textOf(x && x.text)).filter(Boolean).slice(0, 3);
    const events = (brief && Array.isArray(brief.events) ? brief.events : [])
      .filter((e) => e && /^\d{4}-\d{2}-\d{2}$/.test(e.date) && textOf(e.title)).slice(0, 4);
    if (!lines.length && !events.length) {
      box.hidden = true;
      box.replaceChildren();
      return;
    }
    const link = (href, text) => (href ? el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text) : el('span', {}, text));
    const kids = [el('h2', { class: 'brief-head' }, '오늘 볼 것',
      el('span', { class: 'brief-day' }, `${brief.date.replaceAll('-', '.')} 종가 기준`),
      brief.status === 'ok' ? el('span', { class: 'chip' }, 'AI 정리') : null)];
    if (lines.length) kids.push(el('ul', { class: 'brief-lines' }, lines.map((t) => el('li', {}, t))));
    if (events.length) {
      kids.push(el('p', { class: 'brief-events' }, el('span', { class: 'brief-label' }, '일정'),
        events.map((e, i) => el('span', { class: 'brief-event' },
          i && events[i - 1].date === e.date ? null // 같은 날이면 날짜는 한 번만
            : el('span', { class: 'brief-date' }, `${Number(e.date.slice(5, 7))}월 ${Number(e.date.slice(8, 10))}일`),
          link(briefLink(e.url), textOf(e.title))))));
    }
    const sources = (Array.isArray(brief.sources) ? brief.sources : [])
      .map((x) => x && { href: briefLink(x.url), title: textOf(x.title) }).filter((x) => x && x.href && x.title).slice(0, 4);
    if (sources.length) {
      kids.push(el('p', { class: 'brief-src' }, el('span', { class: 'brief-label' }, '출처'),
        sources.map((x) => el('span', { class: 'brief-event' }, link(x.href, x.title)))));
    }
    box.replaceChildren(...kids);
    box.hidden = false;
  }

  function renderHero(view, cur, thresholds, buy) {
    const s = view.summary;
    const dd = s.current_dd;
    const atPeak = dd > -0.0005;
    const numNode = $('hero-num');
    numNode.textContent = pct(dd);
    numNode.setAttribute('data-value', numNode.textContent);
    countUp(numNode, 'current', { value: dd, fmt: (v) => pct(v) }, cur);
    $('mini-name').textContent = state.raw.label || state.raw.name;
    $('mini-dd').textContent = pct(dd);
    $('hero-sub').textContent = `최고가 ${money(s.ath, cur)} · ${fmtDay(s.ath_day)}${s.recover_needed > 0 ? ` · 회복까지 ${recoverText(s.recover_needed)}` : ''}`;
    // 등락 한 쌍(2차 3단계-2): 현재가와 최고가 대비 금액(±%). 증권 앱 관습대로 한국식 색은 숫자에만
    const pair = $('hero-pair');
    pair.replaceChildren();
    if (atPeak) pair.append(money(s.last_close, cur), ' · 최고가');
    else pair.append(money(s.last_close, cur), ' · 최고가보다 ', el('span', { class: 'loss', text: `−${money(s.ath - s.last_close, cur)} (${pct(dd)})` }));

    const chips = [];
    const inBuy = !atPeak && !!buy && dd <= buy.level / 100 + 1e-12;
    let below = null;
    for (const t of thresholds) if (t.level < 0 && dd <= t.level + 1e-12 && (!below || t.level < below.level)) below = t;
    if (inBuy) chips.push(['buy', '저점매수 구간']);
    if (below) chips.push(['below', `${below.name} 아래`]);
    const cur_ep = view.episodes[view.episodes.length - 1];
    if (!atPeak && cur_ep && !cur_ep.recovered && cur_ep.trough_price > 0) {
      const up = s.last_close / cur_ep.trough_price - 1;
      if (up > 0.0005) chips.push(['rec', `회복 중 ${signedPct(up)}`]);
    }
    if (atPeak) chips.push(['peak', '고점']);
    $('hero-status').replaceChildren(...chips.slice(0, 2).map(([k, t]) => el('span', { class: `chip chip--${k}`, text: t })));
    $('hero').className = `hero ${inBuy ? 'hero--buy' : below ? 'hero--below' : 'hero--calm'}`;
    renderVerdict(view, cur, thresholds, buy, atPeak);
    renderRuler(view, thresholds, buy);

    // 스파크라인: 전체 일별 하락률의 최근 1년(달력일 365일, 거래일 수가 아니라), x 균등
    const sr = view.series;
    let start = sr.days.length - 1;
    const from = sr.days[start] - 365;
    while (start > 0 && sr.days[start - 1] >= from) start--;
    const n = Math.min(sr.dd.length, Math.max(2, sr.dd.length - start));
    const dds = sr.dd.slice(sr.dd.length - n);
    // 같은 1년 안에서 지금보다 더 빠졌던 날의 비율 — 지금이 1년 중 어디쯤인지
    const rc = MDD.recentDeeper(sr.days, sr.dd, 365);
    $('hero-spark-box').querySelector('.spark-label').textContent = rc.days >= 20 ? `최근 1년 · 지금보다 더 빠진 날 ${pct(rc.share, 0)}` : '최근 1년';
    const W = 240, H = 64;
    const sp = sparkPath(dds, W, H, { padX: 3, padY: 4 });
    const { xs, ys, d: line } = sp;
    const NS = SVG_NS;
    const mk = svgEl;
    const area = `${line}L${xs(n - 1).toFixed(1)},${ys(0).toFixed(1)}L${xs(0).toFixed(1)},${ys(0).toFixed(1)}Z`;
    const grad = mk('linearGradient', { id: 'spark-fill', x1: '0', y1: '0', x2: '0', y2: '1' });
    grad.append(mk('stop', { offset: '0', 'stop-color': 'var(--muted)', 'stop-opacity': '0.12' }), mk('stop', { offset: '1', 'stop-color': 'var(--muted)', 'stop-opacity': '0' })); // 2차 디자인 1단계: 면도 중립, 색은 끝점만
    $('hero-spark').replaceChildren(
      mk('defs', {}),
      mk('line', { x1: '0', x2: String(W), y1: ys(0).toFixed(1), y2: ys(0).toFixed(1), class: 'spark-zero', 'vector-effect': 'non-scaling-stroke' }),
      mk('path', { d: area, fill: 'url(#spark-fill)' }),
      mk('path', { d: line, class: 'spark-line', fill: 'none', 'vector-effect': 'non-scaling-stroke', pathLength: '1', 'stroke-dasharray': '1' }),
    );
    $('hero-spark').firstChild.append(grad);
    const box = $('hero-spark-box').querySelector('.spark-wrap');
    box.querySelector('.spark-dot')?.remove();
    const dotEl = el('span', { class: 'spark-dot', 'aria-hidden': 'true' });
    dotEl.style.left = `${(xs(n - 1) / W) * 100}%`;
    dotEl.style.top = `${(ys(dds[n - 1]) / H) * 100}%`;
    box.append(dotEl);
    // 맥박 고리는 그려짐(팝)이 끝난 뒤에 시작한다
    const live = () => dotEl.classList.add('live');
    if (drawing && !RM.matches) {
      const kids = $('hero-spark').children; // defs, zero, area, line
      const pop = drawHeroSpark(kids[3], kids[2], dotEl);
      pop.onfinish = live;
      pop.oncancel = live;
    } else {
      live();
    }
  }

  // 낙폭 자(2차 디자인 3단계-1): 0%(고점)부터 가장 깊은 값(최대 하락·기준·저점매수 중 깊은 것)까지 한 줄.
  // 지금 점과 0→지금 채움만 청록, 기준·저점매수는 회색 눈금. 눈금은 버튼이라 누르면 매수 기준가 카드로 간다
  function renderRuler(view, thresholds, buy) {
    const s = view.summary;
    const dd = s.current_dd;
    const atPeak = dd > -0.0005;
    const marks = [
      ...thresholds.map((t, i) => ({ v: t.level, label: `${t.name} ${pct(t.level, 0)}`, row: i })).filter((m) => m.v < 0),
      ...(buy && buy.level < 0 ? [{ v: buy.level / 100, label: `저점매수 ${pct(buy.level / 100, 0)}`, row: 3, bold: true }] : []),
    ];
    const floor = Math.min(-0.05, s.mdd, dd, ...marks.map((m) => m.v));
    const at = (v) => Math.min(100, Math.max(0, (v / floor) * 100));
    const left = (v) => ({ left: `${at(v).toFixed(2)}%` });
    const nowText = atPeak ? '지금 고점' : `지금 ${pct(dd)}`;
    const nowAt = at(dd);
    const kids = [
      el('div', { class: 'ruler-line' }),
      el('div', { class: 'ruler-fill', style: { width: `${nowAt.toFixed(2)}%` } }),
      el('span', { class: 'ruler-end l', text: '0%' }),
      el('span', { class: 'ruler-end r', text: `최대 ${pct(s.mdd)}` }),
    ];
    for (const m of marks) {
      kids.push(el('button', { type: 'button', class: `ruler-tick${m.bold ? ' bold' : ''}`, style: left(m.v), 'data-row': String(m.row), 'aria-label': `${m.label} · 매수 기준가 카드로`, title: m.label }));
      kids.push(el('span', { class: `ruler-tick-label${m.bold ? ' bold' : ''}`, style: left(m.v), text: m.label, 'aria-hidden': 'true' }));
    }
    kids.push(el('span', { class: 'ruler-now', style: left(dd), 'aria-hidden': 'true' }));
    kids.push(el('span', { class: `ruler-now-label${nowAt < 8 ? ' edge-l' : nowAt > 92 ? ' edge-r' : ''}`, style: left(dd), text: nowText, 'aria-hidden': 'true' }));
    const box = $('ruler');
    box.replaceChildren(...kids);
    box.setAttribute('aria-label', `낙폭 자: ${nowText}, ${marks.map((m) => m.label).join(', ')}, 최대 하락 ${pct(s.mdd)}`);
    afterPaint(layoutRuler, true);
  }
  // 자 아래 눈금 이름표가 양 끝 이름표나 앞 이름표와 겹치면(좁은 화면) 숨긴다. 눈금 자체와 title·aria-label 은 남는다
  function layoutRuler() {
    const box = $('ruler');
    if (!box || !box.isConnected) return;
    const labels = [...box.querySelectorAll('.ruler-tick-label')];
    for (const it of labels) it.hidden = false;
    // 읽기를 전부 먼저(한 번의 레이아웃), 쓰기는 그 뒤에
    const fixed = [...box.querySelectorAll('.ruler-end')].map((it) => it.getBoundingClientRect());
    const ticks = labels.map((it) => ({ it, r: it.getBoundingClientRect() })).sort((p, q) => p.r.left - q.r.left);
    const btns = [...box.querySelectorAll('button.ruler-tick')].map((b) => ({ b, x: b.getBoundingClientRect().left })).sort((p, q) => p.x - q.x);
    let right = -Infinity;
    for (const { it, r } of ticks) {
      const clash = r.left < right + 6 || fixed.some((f) => r.left < f.right + 6 && r.right > f.left - 6);
      if (clash) { it.hidden = true; continue; }
      right = r.right;
    }
    // 3차 6단계 접근성: 히트 영역(28px)이 24px 안에서 겹치는 눈금은 단추에서 뺀다(눈금 선은 남고, 그 기준가는 아래 카드에서 누른다).
    // 폰에서 기준1(−15%)·기준2(−20%)가 17px 간격이라 Lighthouse target-size 가 "이웃에 가려짐"으로 봤다
    let lastX = -Infinity;
    for (const { b, x } of btns) {
      if (x - lastX < 24) {
        b.replaceWith(el('span', { class: `${b.className} passive`, style: { left: b.style.left }, 'aria-hidden': 'true' }));
        continue;
      }
      lastX = x;
    }
  }

  // 오늘의 결론 한 줄: 닿은 기준과, 시뮬레이터 카드의 계획(기준별 몫·투자금)대로면 지금까지 얼마를 샀을지.
  // 과거가 반복된다는 뜻이 아니라 "입력한 계획대로면"이라는 조건을 문장 앞에 둔다
  function renderVerdict(view, cur, thresholds, buy, atPeak) {
    const box = $('verdict-text'); // 3차 1단계-1: 결론은 큰 숫자·등락 한 쌍 바로 아래 15px 잉크색. 상태 칩은 같은 줄 끝(#hero-status)
    box.replaceChildren();
    ensureLadderBudget(cur);
    const check = MDD.checkLadder($('ladder-budget').value, [0, 1, 2, 3].map((i) => $(`ladder-s${i}`).value));
    const budget = check.budget;
    const shares = check.shares;
    const levels = [
      ...thresholds.map((t, i) => ({ name: t.name, level: t.level, share: shares[i] })),
      { name: '저점매수', level: buy ? buy.level / 100 : null, share: shares[3] },
    ];
    const p = MDD.todayPlan(view.summary.current_dd, levels, budget);
    foldSum('levels', p.reached.length ? `${fillNames(p.reached)} 도달` : p.next ? `${p.next.name}까지 ${pct(-p.gap)} 더` : '');
    // 3차 1단계-3: 상태별 한 문장, 폰 2줄(약 40자) 안. "더" 로 끝내지 않고 무엇이 더인지 말한다
    const nextText = p.next ? `${p.next.name}(${pct(p.next.level, 0)})까지 ${pct(-p.gap)} 더 빠져야 해요` : '';
    if (!p.reached.length) {
      box.append(atPeak ? '지금이 최고가예요' : '아직 매수 구간이 아니에요', nextText ? ` · ${nextText}` : '');
      return;
    }
    const names = fillNames(p.reached);
    const total = check.total / 100;
    const shareText = `${Number((p.share * 100).toFixed(1))}%`;
    if (total > 1 + 1e-9) {
      box.append(`${names} 도달 · 비중 합이 100%를 넘어 계획을 계산할 수 없어요`);
    } else if (p.amount != null && p.share > 0) {
      const all = p.remaining < 0.5;
      box.append(`계획대로면 ${names} 몫 ${shareText} · `, el('strong', { text: `${money(p.amount, cur)} ${all ? '전액 매수' : '매수'}` }), all ? '' : ` · 현금 ${money(p.remaining, cur)} 남아요`);
    } else if (p.share > 0) {
      box.append(`${names} 도달 · 계획대로면 ${shareText} 매수`);
    } else {
      box.append(`${names} 도달 · 계획에서 이 기준의 몫이 0%예요`);
    }
  }

  function renderKpis(s, cur) {
    const longest = s.longest;
    $('kpis').replaceChildren(
      kpi('현재가', money(s.last_close, cur), `${fmtDay(s.last_day)} 종가`, { id: 'price', cur, num: { value: s.last_close, fmt: (v) => money(v, cur) } }),
      kpi('최대 하락', pct(s.mdd), `${fmtDay(s.mdd_peak_day)} → ${fmtDay(s.mdd_day)}${s.mdd_recover_needed > 0 ? ` · 회복에 ${recoverText(s.mdd_recover_needed)}` : ''}`, { id: 'mdd', cur, num: { value: s.mdd, fmt: (v) => pct(v) } }),
      kpi('평균 하락률', pct(s.avg_dd), '매일의 고점 대비 하락률 평균', { id: 'avg', cur, num: { value: s.avg_dd, fmt: (v) => pct(v) } }),
      longest
        ? kpi('최장 하락 기간', spanNode(longest.calendar_days),
          `${fmtDay(longest.peak_day)} ~ ${longest.recovered ? fmtDay(longest.recovery_day) : '회복 중'}`)
        : kpi('최장 하락 기간', '–', '조회 기간 내내 최고가를 경신했어요'),
    );
  }

  // 기간 칩(2차 디자인 5단계): 기간 이름 + 그 기간 수익률(전체 자료 기준, 배당 반영이면 조정 종가). 자료가 창보다 짧은 기간은 만들지 않는다.
  // 연 단위 칩은 data-years(프리셋), 1개월~올해는 data-start(그 날짜를 직접 입력한 것과 같은 경로)
  function renderPeriods() {
    const raw = state.raw;
    const closeArr = $('adjusted').checked && raw.adj ? raw.adj : raw.close;
    const box = $('presets');
    for (const b of box.querySelectorAll('.period[data-years], .period[data-start]')) b.remove();
    const custom = $('custom-range');
    custom.hidden = false; // 칩과 함께 나타난다(3차 폰 성능: 홀로 보이다 칩이 앞에 끼면 멀리 밀려 CLS 가 커진다)
    const fmtRet = (v) => signedPct(v, Math.abs(v) >= 1 ? 0 : 1); // 100% 넘으면 소수 없이
    for (const p of MDD.periodStats(raw.d, closeArr)) {
      if (p.ret == null) continue;
      const name = p.key === 'all' ? '전체 기간' : p.key === 'ytd' ? '올해 들어' : `최근 ${p.label}`;
      const attrs = {
        type: 'button', class: 'period',
        // 접근 가능한 이름은 보이는 글(기간 + 수익률)과 같아야 한다(axe label-content-name-mismatch, 3차 6단계). 설명은 title 로
        title: `${name} ${fmtRet(p.ret)} · 그 기간 최대 하락 ${pct(p.mdd)} · 누르면 조회 기간이 바뀌어요`,
      };
      if (p.years != null) attrs['data-years'] = String(p.years);
      else attrs['data-start'] = MDD.dayToISO(p.startDay);
      box.insertBefore(el('button', attrs,
        el('span', { class: 'period-label', text: p.label }),
        el('span', { class: `period-ret${p.ret > 0.00005 ? ' gain' : p.ret < -0.00005 ? ' loss' : ''}`, text: fmtRet(p.ret) })), custom);
    }
    markPreset();
    afterPaint(scrollPresetIntoView);
  }

  // 좁은 화면: 눌린 칩이 가로 스크롤 밖에 있으면 보이게(세로 스크롤은 건드리지 않는다). offsetLeft 읽기는 그리기 뒤 한 프레임에 모아서
  function scrollPresetIntoView() {
    const box = $('presets');
    const on = box.querySelector('.period[aria-pressed="true"]');
    if (on && (on.offsetLeft < box.scrollLeft || on.offsetLeft + on.offsetWidth > box.scrollLeft + box.clientWidth)) box.scrollLeft = Math.max(0, on.offsetLeft - 8);
  }

  function fillLevel(row, view, cur, level, extra) {
    const s = view.summary;
    const { price, reached, progress } = MDD.levelStatus(s, level);
    row.querySelector('[data-role="price"]').textContent = money(price, cur);
    // 복사 버튼: 국내 주식은 호가 단위로 내린 지정가, 그 밖에는 기준가 그대로(원화는 정수, 달러는 센트)
    const { text: copyText, limit } = MDD.levelCopyText(price, cur, krxStock(cur));
    const copyBtn = row.querySelector('[data-role="copy"]');
    copyBtn.dataset.value = copyText;
    copyBtn.title = `${limit != null ? '호가 단위로 내린 지정가' : '기준가'} ${copyText} 복사`;
    row.querySelector('[data-role="fill"]').style.width = `${(progress * 100).toFixed(1)}%`;
    const sub = row.querySelector('[data-role="sub"]');
    sub.replaceChildren();
    if (extra) sub.append(extra, ' · ');
    if (reached) sub.append(el('span', { class: 'reached', text: '도달' }), ' · 현재가가 이 가격 이하예요');
    else sub.append(`현재가보다 ${pct(1 - price / s.last_close)} 아래`);
    if (level < 0) {
      const h = MDD.levelHits(view.series.days, view.series.dd, view.episodes, level);
      if (!h.count && h.last_day == null) sub.append(' · 과거에 닿은 적 없어요');
      else sub.append(` · 과거 ${h.count}번 도달 · ${h.last_day === s.last_day ? '지금 도달 중' : `마지막 ${fmtDay(h.last_day)}`}`);
      // 닿은 뒤 저점까지 더 빠진 폭: "지금 사도 되나"의 핵심 숫자. 회복이 끝난 하락장만
      const a = MDD.afterLevel(view.episodes, level);
      if (a) {
        const tail = a.floor === a.count ? '거기가 바닥이었어요' : `최악 ${pct(-a.worst)}${a.floor ? `, ${a.floor}번은 거기가 바닥이었어요` : ''}`;
        sub.append(` · 닿은 뒤 평균 ${pct(-a.avg)} 더 빠졌어요(${tail})`);
      }
    }
    if (limit != null && limit !== Math.round(price)) sub.append(` · 호가 ${money(limit, cur)}`);
  }

  /* ---------- 즐겨찾기와 순서 (내 기기에 저장) ---------- */

  const WATCH_KEY = 'mdd.watch';
  const watchPrefs = { pinned: [] };

  function loadWatchPrefs() {
    state.watchEdit = false;
    try {
      const v = JSON.parse(localStorage.getItem(WATCH_KEY) || 'null');
      if (v && Array.isArray(v.pinned)) watchPrefs.pinned = v.pinned.filter((c) => typeof c === 'string');
    } catch { /* 기본값 */ }
  }

  function saveWatchPrefs() {
    try { localStorage.setItem(WATCH_KEY, JSON.stringify(watchPrefs)); } catch { /* 저장 못 해도 괜찮아요 */ }
    savePrefetchHint(); // 핀이 바뀌면 다음 방문에 기본으로 열(미리 받을) 종목도 바뀐다
  }

  // 고정한 종목을 저장한 순서대로 앞에, 나머지는 목록 순서 그대로
  function sortByPins(list) {
    if (!watchPrefs.pinned.length) return list;
    const byCode = new Map(list.map((e) => [e.code, e]));
    const head = watchPrefs.pinned.map((c) => byCode.get(c)).filter(Boolean);
    const set = new Set(head.map((e) => e.code));
    return [...head, ...list.filter((e) => !set.has(e.code))];
  }

  function togglePin(code) {
    const i = watchPrefs.pinned.indexOf(code);
    if (i >= 0) watchPrefs.pinned.splice(i, 1);
    else watchPrefs.pinned.push(code);
    saveWatchPrefs();
  }

  function movePin(code, dir) {
    const p = watchPrefs.pinned;
    const i = p.indexOf(code);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= p.length) return;
    [p[i], p[j]] = [p[j], p[i]];
    saveWatchPrefs();
  }

  function setupWatchEdit() {
    loadWatchPrefs();
    const btn = $('watch-edit');
    btn.addEventListener('click', () => {
      state.watchEdit = !state.watchEdit;
      btn.setAttribute('aria-pressed', String(state.watchEdit));
      btn.textContent = state.watchEdit ? '완료' : '편집';
      $('watchlist').classList.toggle('editing', state.watchEdit);
      renderWatchlist();
    });
  }

  /* ---------- 종목별 기준1·2·3 (내 기기에 저장, 없으면 tickers.json → 사이트 기본값) ---------- */

  const DEFAULT_LEVELS = [-15, -20, -35];
  const LEVELS_KEY = 'mdd.levels.';

  function validLevels(v) {
    return Array.isArray(v) && v.length === 3 && v.every((x) => Number.isFinite(x)) ? v.map((x) => -Math.abs(x)) : null;
  }

  function levelsFor(raw) {
    let saved = null;
    try { saved = validLevels(JSON.parse(localStorage.getItem(LEVELS_KEY + raw.symbol) || 'null')); } catch { /* 없는 것으로 */ }
    const entry = findEntry(raw.code);
    return saved || validLevels(entry && entry.levels) || DEFAULT_LEVELS;
  }

  function applyLevels(raw) {
    // 계획 링크(?plan=)로 들어왔으면 그 기준을 한 번 쓰고 이 종목 값으로 저장한다
    const ls = state.planLevels || levelsFor(raw);
    ['t1', 't2', 't3'].forEach((id, i) => { $(id).value = ls[i]; });
    if (state.planLevels) { state.planLevels = null; saveLevels(); }
  }

  // ?plan= 의 기준·회복률·투자금·배분을 입력칸에 넣는다(기준은 종목을 연 뒤 applyLevels 가 넣는다)
  function applyPlan(plan) {
    state.planLevels = plan.levels;
    $('base').value = plan.base;
    state.baseTouched = true;
    $('ladder-budget').value = plan.budget > 0 ? plan.budget : '';
    ladderState.budgetTouched = plan.budget > 0;
    plan.shares.forEach((v, i) => { $(`ladder-s${i}`).value = v; });
    saveLadderInputs();
  }

  // 지금 입력된 계획을 담은 링크를 복사한다 — 평단가는 넣지 않는다
  async function copyPlanLink() {
    if (!state.code) return;
    const plan = {
      levels: ['t1', 't2', 't3'].map((id) => Number($(id).value) || 0),
      base: Number($('base').value) || 80,
      budget: Number($('ladder-budget').value) || 0,
      shares: [0, 1, 2, 3].map((i) => Number($(`ladder-s${i}`).value) || 0),
    };
    const dir = location.pathname.replace(/[^/]*$/, '');
    const url = `${location.origin}${dir}?q=${encodeURIComponent(state.code)}&plan=${MDD.formatPlan(plan)}`;
    const btn = $('plan-link');
    try {
      await navigator.clipboard.writeText(url);
      btn.textContent = '복사했어요';
      clearTimeout(copyPlanLink.timer);
      copyPlanLink.timer = setTimeout(() => { btn.textContent = '계획 링크 복사'; }, 2000);
    } catch {
      window.prompt('이 링크를 복사해 주세요', url);
    }
  }

  function saveLevels() {
    const vals = ['t1', 't2', 't3'].map((id) => Number($(id).value));
    try {
      if (vals.every((v) => Number.isFinite(v))) localStorage.setItem(LEVELS_KEY + state.raw.symbol, JSON.stringify(vals));
    } catch { /* 저장 못 해도 괜찮아요 */ }
  }

  /* ---------- 내 평단가 (내 기기에만 저장) ---------- */

  const COST_KEY = 'mdd.cost.';
  const costState = { symbol: null };

  // 종목이 바뀌면 그 종목의 평단가·수량을 저장소에서 꺼내 입력칸에 채운다
  function loadCost() {
    costState.symbol = state.raw.symbol;
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(COST_KEY + state.raw.symbol) || 'null'); } catch { /* 깨졌으면 없는 것으로 */ }
    $('cost').value = saved && saved.price > 0 ? saved.price : '';
    $('qty').value = saved && saved.qty > 0 ? saved.qty : '';
  }

  function saveCost() {
    const price = Number($('cost').value);
    const qty = Number($('qty').value);
    try {
      if (price > 0) localStorage.setItem(COST_KEY + state.raw.symbol, JSON.stringify({ price, qty: qty > 0 ? qty : 0 }));
      else localStorage.removeItem(COST_KEY + state.raw.symbol);
    } catch { /* 저장 못 해도 괜찮아요 */ }
  }

  // 입력한 평단(종목의 거래 통화)을 지금 보는 통화로 바꾼 값. 원화 보기에서는 마지막 날의 환율을 쓴다
  function costInfo(view) {
    const price = Number($('cost').value);
    if (!(price > 0) || !state.views || !state.views.native) return null;
    const nat = state.views.native.summary.last_close;
    const rate = view.currency === state.raw.currency || !(nat > 0) ? 1 : view.summary.last_close / nat;
    return { price: price * rate, qty: Number($('qty').value) || 0 };
  }

  function renderCost(view, cur) {
    const note = $('cost-note');
    $('cost-cur').textContent = state.raw.currency || '';
    const info = costInfo(view);
    const st = info && MDD.costStats(info.price, view.summary.last_close, view.summary.ath, info.qty);
    if (!st) { note.textContent = ''; return; }
    const parts = [`내 평단 대비 ${signedPct(st.ratio)}`];
    if (st.recover > 0) parts.push(`원금 회복까지 ${recoverText(st.recover)}`);
    if (st.vs_ath != null) parts.push(st.vs_ath < -0.0005 ? `평단이 최고가보다 ${pct(-st.vs_ath)} 아래예요` : '평단이 최고가 이상이에요');
    if (st.value != null) parts.push(`평가 ${money(st.value, cur)} (${st.pnl < 0 ? '−' : '+'}${money(Math.abs(st.pnl), cur)})`);
    note.textContent = parts.join(' · ');
  }

  // 원화 그대로 보는 국내 주식(.KS/.KQ)만 호가 단위를 쓴다. 지수·원화 환산한 미국 종목은 해당 없음
  function krxStock(cur) {
    const r = state.raw;
    return cur === 'KRW' && !!r && r.type === 'EQUITY' && /\.(KS|KQ)$/.test(r.symbol || '');
  }

  // 기준가 복사 버튼(이벤트 위임): 복사한 뒤 2초 동안 "복사했어요"
  async function copyLevelPrice(e) {
    const btn = e.target.closest('[data-role="copy"]');
    if (!btn || !btn.dataset.value) return;
    const v = btn.dataset.value;
    try {
      await navigator.clipboard.writeText(v);
      btn.textContent = '복사했어요';
      clearTimeout(btn.timer);
      btn.timer = setTimeout(() => { btn.textContent = '복사'; }, 2000);
    } catch {
      window.prompt('이 값을 복사해 주세요', v);
    }
  }

  function renderLevels(view, cur, thresholds, buy, base) {
    const s = view.summary;
    const rows = document.querySelectorAll('.levels .level');
    thresholds.forEach((t, i) => fillLevel(rows[i], view, cur, t.level));

    const buyRow = rows[3];
    buyRow.querySelector('[data-role="tag"]').textContent = buy ? pct(buy.level / 100, 0) : '';
    if (buy) fillLevel(buyRow, view, cur, buy.level / 100, `회복률 ${pct(buy.cum_pct)}`);

    const raw = state.raw;
    const typeName = TYPE_NAMES[raw.type] || raw.type || '이 종목';
    const preset = LOW_BASE_TYPES.has(raw.type) ? 80 : 90;
    const why = '회복률이 이 값을 처음 넘는 구간이에요.';
    $('base-hint').textContent = !state.baseTouched || Math.round(base * 100) === preset
      ? `${why} ${typeName} 기본값(ETF·지수 80%, 개별 종목 90%)이에요.`
      : `${why} ${typeName} 기본값은 ${preset}%예요.`;
  }

  /* ---------- 차트 ---------- */

  const overlaps = (a, b) => !(a.right < b.left - 4 || a.left > b.right + 4 || a.bottom < b.top || a.top > b.bottom);

  function labelBox(ctx, text, x, y, align) {
    const w = ctx.measureText(text).width;
    const left = align === 'right' ? x - w : align === 'center' ? x - w / 2 : x;
    return { left, right: left + w, top: y - 13, bottom: y + 2, text, x: left };
  }

  // 표 ↔ 차트 연결: 하락장 구간(일 번호) 하나를 차트에 띠로 강조하고, 차트 위 위치에 해당하는 표 행을 .linked 로 표시한다
  let hiRange = null;
  let tapped = null;
  function rangeAttrs(view, peakDay) {
    const e = view.episodes.find((v) => v.peak_day === peakDay);
    const to = e && e.recovered ? e.recovery_day : view.summary.last_day;
    return { 'data-from': peakDay, 'data-to': to };
  }
  function setHighlight(from, to) {
    const next = from == null ? null : { from, to };
    if ((next && hiRange && next.from === hiRange.from && next.to === hiRange.to) || (!next && !hiRange)) return;
    hiRange = next;
    if (chart) chart.draw();
  }
  let linkKey = null;
  function linkRows(day) {
    const rows = document.querySelectorAll('tr[data-from]');
    const key = day == null ? null : [...rows].map((r) => (day >= +r.dataset.from && day <= +r.dataset.to ? 1 : 0)).join('');
    if (key === linkKey) return;
    linkKey = key;
    for (const r of rows) r.classList.toggle('linked', day != null && day >= +r.dataset.from && day <= +r.dataset.to);
  }
  // 표 접기(3차 2단계-1): .panel[data-fold] 의 머리를 누르면 .panel-body 를 접고 편다. 폰(≤860px)만 기본 접힘, 데스크톱은 늘 펼침.
  // 접힌 본문은 hidden="until-found" 라 브라우저 찾기가 걸리면 beforematch 로 열린다
  const FOLD_MQ = window.matchMedia('(max-width: 860px)');
  const FOLD_KEYS = ['levels', 'ladder', 'dist', 'records'];
  const FOLD_STORE = 'mdd.fold'; // 2단계-2: 사용자가 열고 닫은 상태를 기억(폰에서만 뜻이 있다)
  function foldPrefs() { try { return JSON.parse(localStorage.getItem(FOLD_STORE) || '{}') || {}; } catch { return {}; } }
  function prefFolded(key) { const v = foldPrefs()[key]; return v == null ? true : !!v; }
  function foldSum(key, text) { const n = $(`${key}-sum`); if (n) n.textContent = text || ''; }
  function isFolded(key) { const p = document.querySelector(`.panel[data-fold="${key}"]`); return !!p && p.classList.contains('folded'); }
  function setFold(key, folded, remember) {
    const panel = document.querySelector(`.panel[data-fold="${key}"]`);
    if (!panel) return;
    const f = !!folded && FOLD_MQ.matches;
    panel.classList.toggle('folded', f);
    const body = $(`${key}-body`);
    if (f) body.setAttribute('hidden', 'until-found'); else body.removeAttribute('hidden');
    const btn = panel.querySelector('.fold');
    btn.setAttribute('aria-expanded', String(!f));
    btn.setAttribute('aria-label', f ? '펼치기' : '접기');
    if (remember) { try { const p = foldPrefs(); p[key] = !!folded; localStorage.setItem(FOLD_STORE, JSON.stringify(p)); } catch { /* 저장 불가면 그냥 지나간다 */ } }
    const all = $('fold-all');
    if (all) all.textContent = FOLD_KEYS.some(isFolded) ? '모두 펼치기' : '모두 접기';
  }
  // 접힌 패널 안으로 가야 할 때(하단 탭·낙폭 자 눈금) 먼저 연다
  function unfoldFor(target) {
    const p = target && target.closest ? target.closest('.panel[data-fold]') : null;
    if (p && p.classList.contains('folded')) setFold(p.dataset.fold, false, true);
  }
  function initFolds() {
    for (const key of FOLD_KEYS) {
      const panel = document.querySelector(`.panel[data-fold="${key}"]`);
      if (!panel) continue;
      panel.querySelector('.panel-head').addEventListener('click', (e) => {
        if (!FOLD_MQ.matches) return;
        if (e.target.closest('.info, .plan-link, a, input, label')) return; // ⓘ·계획 링크는 제 할 일을
        setFold(key, !isFolded(key), true);
      });
      $(`${key}-body`).addEventListener('beforematch', () => setFold(key, false));
      setFold(key, prefFolded(key));
    }
    FOLD_MQ.addEventListener('change', () => { for (const key of FOLD_KEYS) setFold(key, prefFolded(key)); });
    $('fold-all').addEventListener('click', () => {
      const open = FOLD_KEYS.some(isFolded); // 하나라도 접혀 있으면 모두 펼치고, 아니면 모두 접는다
      for (const key of FOLD_KEYS) setFold(key, !open, true);
    });
  }

  // 모바일 하단 탭: 누르면 해당 섹션으로 스크롤, 화면에 보이는 섹션의 탭을 진하게
  function initTabbar() {
    const tabs = [...document.querySelectorAll('#tabbar a')];
    const targets = tabs.map((a) => document.querySelector(a.getAttribute('href')));
    const visible = new Map();
    const mark = () => {
      let cur = null;
      for (const t of targets) if (visible.get(t)) { cur = t; break; }
      tabs.forEach((a, i) => { const on = targets[i] === cur; a.classList.toggle('on', on); if (on) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current'); });
    };
    // 화면 위쪽 1/3 띠에 걸린 첫 섹션이 현재 섹션
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) visible.set(e.target, e.isIntersecting);
      mark();
    }, { rootMargin: '-60px 0px -66% 0px' });
    targets.forEach((t) => t && io.observe(t));
    for (const a of tabs) {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        const t = document.querySelector(a.getAttribute('href'));
        if (!t) return;
        unfoldFor(t);
        t.scrollIntoView({ behavior: RM.matches ? 'auto' : 'smooth', block: 'start' });
      });
    }
  }

  // ⓘ 설명 팝오버: popover 속성이 있으면 그걸 쓰고(바깥 클릭·Esc 는 브라우저가 처리), 없으면 같은 요소를 직접 열고 닫는다
  function initHelp() {
    const native = typeof HTMLElement !== 'undefined' && 'popover' in HTMLElement.prototype;
    if (!native) document.documentElement.classList.add('no-popover');
    let openPop = null;
    let openBtn = null;
    const place = (pop, btn) => {
      const r = btn.getBoundingClientRect();
      const w = pop.offsetWidth;
      pop.style.left = `${Math.max(16, Math.min(r.left, innerWidth - w - 16))}px`;
      const h = pop.offsetHeight;
      const below = r.bottom + 6;
      // 아래 공간(하단 탭 포함 56px)이 모자라면 버튼 위로 띄운다
      pop.style.top = `${below + h > innerHeight - 56 && r.top - 6 - h >= 8 ? r.top - 6 - h : below}px`;
    };
    const setOpen = (pop, btn, open) => {
      if (native) { if (open) pop.showPopover(); else if (pop.matches(':popover-open')) pop.hidePopover(); }
      else pop.classList.toggle('open', open);
      if (open) { openPop = pop; openBtn = btn; place(pop, btn); pop.focus({ preventScroll: true }); }
      btn.setAttribute('aria-expanded', String(open));
      if (!open) { if (openPop === pop) { openPop = null; openBtn = null; } btn.focus({ preventScroll: true }); }
    };
    document.addEventListener('click', (e) => {
      const btn = e.target.closest ? e.target.closest('.info') : null;
      if (btn) {
        const pop = document.getElementById(btn.dataset.help);
        const was = pop === openPop;
        if (openPop && !was) setOpen(openPop, openBtn, false);
        setOpen(pop, btn, !was);
        return;
      }
      if (!native && openPop && !openPop.contains(e.target)) setOpen(openPop, openBtn, false);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !native && openPop) setOpen(openPop, openBtn, false);
    });
    if (native) {
      // Esc·바깥 클릭으로 닫혔을 때 버튼 상태와 포커스를 맞춘다
      document.addEventListener('toggle', (e) => {
        const pop = e.target;
        if (!pop.classList || !pop.classList.contains('help-pop') || e.newState !== 'closed') return;
        const btn = document.querySelector(`.info[data-help="${pop.id}"][aria-expanded="true"]`);
        if (!btn) return;
        btn.setAttribute('aria-expanded', 'false');
        if (openPop === pop) { openPop = null; openBtn = null; }
        btn.focus({ preventScroll: true });
      }, true);
    }
    addEventListener('resize', () => { if (openPop) setOpen(openPop, openBtn, false); });
  }

  function initLinks() {
    const rowOf = (e) => (e.target.closest ? e.target.closest('tr[data-from]') : null);
    document.addEventListener('pointerover', (e) => {
      if (e.pointerType !== 'mouse' || tapped) return;
      const r = rowOf(e);
      if (r) setHighlight(+r.dataset.from, +r.dataset.to);
    });
    document.addEventListener('pointerout', (e) => {
      if (e.pointerType !== 'mouse' || tapped) return;
      if (rowOf(e)) setHighlight(null);
    });
    document.addEventListener('click', (e) => {
      const simRow = e.target.closest ? e.target.closest('.table tbody tr[data-detail]') : null;
      if (simRow && window.matchMedia('(max-width: 860px)').matches) {
        const open = !simRow.classList.contains('open');
        simRow.classList.toggle('open', open);
        const tg = simRow.querySelector('.row-toggle');
        if (tg) { tg.setAttribute('aria-expanded', String(open)); tg.setAttribute('aria-label', open ? '자세히 접기' : '자세히 펼치기'); }
      }
      if (e.pointerType === 'mouse') return;
      const r = rowOf(e);
      if (r && r !== tapped) { tapped = r; setHighlight(+r.dataset.from, +r.dataset.to); return; }
      tapped = null;
      setHighlight(null);
    });
  }

  // 가장 가까운 점(x 오름차순 배열에서 이분 탐색)
  // 차트에 포커스를 두고 좌우 화살표로 날짜를 옮긴다(Shift 는 20칸). Home/End 는 처음/끝, Escape 는 지움. 포커스가 나가면 지운다
  function chartKey(e) {
    if (!chart || state.chartMode === 'overlay') return;
    const opts = chart.options.plugins.crosshair;
    const pts = opts && opts.pts;
    if (!pts || !pts.length) return;
    const cur = chart.$cross ? chart.$cross.i : pts.length;
    let i;
    if (e.key === 'ArrowLeft') i = cur - (e.shiftKey ? 20 : 1);
    else if (e.key === 'ArrowRight') i = cur + (e.shiftKey ? 20 : 1);
    else if (e.key === 'Home') i = 0;
    else if (e.key === 'End') i = pts.length - 1;
    else if (e.key === 'Escape') i = null;
    else return;
    e.preventDefault();
    chartCursor(i == null ? null : Math.max(0, Math.min(pts.length - 1, i)));
  }
  function chartCursor(i) {
    if (!chart) return;
    const opts = chart.options.plugins.crosshair;
    if (i == null) {
      if (!chart.$cross) return;
      chart.$cross = null;
      opts.onChange(null);
    } else {
      const j = opts.cmpPts ? nearestIndex(opts.cmpPts, opts.pts[i].x) : -1;
      chart.$cross = { i, j };
      opts.onChange(opts.pts[i], j >= 0 ? opts.cmpPts[j] : null);
    }
    chart.draw();
  }

  function nearestIndex(pts, xv) {
    let lo = 0, hi = pts.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (pts[mid].x < xv) lo = mid; else hi = mid;
    }
    return Math.abs(pts[lo].x - xv) <= Math.abs(pts[hi].x - xv) ? lo : hi;
  }

  // 크로스헤어: 세로 점선 + 날짜 칩(x축) + 값 칩(y축) + 점. 마우스·터치 모두 즉시 반응, 애니메이션 없음.
  // 한 줄 안내는 opts.onChange 로 HTML 요소에 쓴다(내장 툴팁은 끈다). 손가락을 떼면 즉시 지운다.
  // 터치(2차 디자인 6단계-2): 바로 십자선을 띄우지 않고 250ms 길게 누르면(또는 그 뒤 움직이면) 띄운다.
  // 짧게 긋는 건 세로 스크롤(canvas 는 touch-action: pan-y)이라 십자선이 스크롤을 가로채지 않는다
  const HOLD_MS = 250;
  const hold = { active: false, timer: 0, x: 0, y: 0, lastTouch: 0 };
  const crosshairPlugin = {
    id: 'crosshair',
    afterEvent(ch, args, opts) {
      if (opts.off) return;
      const e = args.event;
      const clear = () => {
        if (!ch.$cross) return;
        ch.$cross = null;
        opts.onChange(null);
        args.changed = true;
      };
      // 좌표 → 가장 가까운 점. 바뀌었으면 true
      const setAt = (x, y) => {
        const a = ch.chartArea;
        if (x == null || x < a.left || x > a.right || y < a.top || y > a.bottom) { clear(); return false; }
        const xv = ch.scales.x.getValueForPixel(x);
        const i = nearestIndex(opts.pts, xv);
        const j = opts.cmpPts ? nearestIndex(opts.cmpPts, xv) : -1;
        if (ch.$cross && ch.$cross.i === i && ch.$cross.j === j) return false;
        ch.$cross = { i, j };
        opts.onChange(opts.pts[i], j >= 0 ? opts.cmpPts[j] : null);
        return true;
      };
      if (brush.active) { if (ch.$cross) { ch.$cross = null; args.changed = true; } return; }
      // Chart.js 는 touchstart/move/end 를 mousedown/mousemove/mouseup 으로 바꿔 넘기므로, 원래 DOM 이벤트 종류(native.type)로 터치를 가른다
      const nt = (e.native && e.native.type) || e.type;
      if (nt.startsWith('touch')) {
        hold.lastTouch = Date.now();
        if (nt === 'touchend' || nt === 'touchcancel') { clearTimeout(hold.timer); hold.active = false; clear(); return; }
        if (nt === 'touchstart') {
          hold.active = false; hold.x = e.x; hold.y = e.y;
          clearTimeout(hold.timer);
          hold.timer = setTimeout(() => { hold.active = true; if (setAt(hold.x, hold.y)) ch.draw(); }, HOLD_MS);
          return;
        }
        // touchmove: 길게 누르기 전에 8px 넘게 움직이면 스크롤이므로 취소, 누른 뒤에는 손가락을 따라간다
        if (!hold.active) { if (Math.hypot(e.x - hold.x, e.y - hold.y) > 8) clearTimeout(hold.timer); return; }
        if (setAt(e.x, e.y)) args.changed = true;
        return;
      }
      // 터치 뒤에 브라우저가 흉내 내는 마우스 이벤트(호환 이벤트)는 무시한다 — 아니면 탭만 해도 십자선이 뜬다
      if (Date.now() - hold.lastTouch < 700 || (e.native && e.native.sourceCapabilities && e.native.sourceCapabilities.firesTouchEvents)) return;
      if (e.type === 'mouseout') { clear(); return; }
      if (e.type !== 'mousemove') return;
      if (setAt(e.x, e.y)) args.changed = true;
    },
    afterDatasetsDraw(ch, _args, opts) {
      const cr = ch.$cross;
      if (!cr) return;
      const { ctx, chartArea: a, scales: { x, y } } = ch;
      const c = opts.colors;
      const p = opts.pts[cr.i];
      const q = cr.j >= 0 ? opts.cmpPts[cr.j] : null;
      const px = x.getPixelForValue(p.x);
      ctx.save();
      ctx.lineWidth = 1;
      ctx.strokeStyle = c.control;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(Math.round(px) + 0.5, a.top);
      ctx.lineTo(Math.round(px) + 0.5, a.bottom);
      ctx.stroke();
      ctx.setLineDash([]);

      const dot = (pt, color) => {
        ctx.beginPath();
        ctx.arc(x.getPixelForValue(pt.x), y.getPixelForValue(pt.y), 4, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = c.surface;
        ctx.stroke();
      };
      if (q) dot(q, c.chart2);
      dot(p, c.hue);

      // 칩: surface 바탕 + 1px 테두리 + 11px 글자
      ctx.font = `400 11px ${c.font}`;
      ctx.textBaseline = 'middle';
      const chip = (text, left, top, dotColor) => {
        const w = Math.ceil(ctx.measureText(text).width) + 12 + (dotColor ? 10 : 0);
        left = clamp(left(w), 0, ch.width - w);
        ctx.fillStyle = c.surface;
        ctx.fillRect(left, top, w, 18);
        ctx.strokeStyle = c.border;
        ctx.strokeRect(left + 0.5, top + 0.5, w - 1, 17);
        let tx = left + 6;
        if (dotColor) {
          ctx.beginPath();
          ctx.arc(tx + 3, top + 9, 3, 0, Math.PI * 2);
          ctx.fillStyle = dotColor;
          ctx.fill();
          tx += 10;
        }
        ctx.fillStyle = c.text;
        ctx.textAlign = 'left';
        ctx.fillText(text, tx, top + 9.5);
      };
      // x축: 날짜 칩 (눈금 글자를 덮는다)
      chip(fmtDay(Math.round(p.x / 864e5)), (w) => px - w / 2, a.bottom + 4);
      // y축 왼쪽: 값 칩 (두 개가 겹치면 아래쪽을 비킨다)
      const yp = clamp(y.getPixelForValue(p.y) - 9, a.top - 9, a.bottom - 9);
      chip(opts.fmtY(p), (w) => a.left - 6 - w, yp, q ? c.hue : null);
      if (q) {
        let yq = clamp(y.getPixelForValue(q.y) - 9, a.top - 9, a.bottom - 9);
        if (Math.abs(yq - yp) < 19) yq = yq >= yp ? yp + 19 : yp - 19;
        chip(opts.fmtYc(q), (w) => a.left - 6 - w, yq, c.chart2);
      }
      ctx.restore();
    },
  };

  const overlayPlugin = {
    id: 'overlay',
    beforeDatasetsDraw(ch, _args, opts) {
      if (!hiRange || opts.off) return;
      const { ctx, chartArea: a, scales: { x } } = ch;
      const l = Math.max(a.left, x.getPixelForValue(hiRange.from * 864e5));
      const r = Math.min(a.right, x.getPixelForValue(hiRange.to * 864e5));
      if (r <= l) return;
      ctx.save();
      ctx.fillStyle = opts.colors.band;
      ctx.fillRect(l, a.top, r - l, a.bottom - a.top);
      ctx.restore();
    },
    afterDatasetsDraw(ch, _args, opts) {
      const { ctx, chartArea: a, scales: { x, y } } = ch;
      const c = opts.colors;
      ctx.save();
      ctx.textBaseline = 'alphabetic';

      // 기준선: 1px 점선(--control), 이름은 오른쪽 끝에 한 번만.
      // 가까워서 겹치면 선 위 → 선 아래 → 더 위 → 더 아래 순으로 비켜 놓고, 그래도 안 되면 생략(매수 기준가 카드에 모두 있다)
      const placed = [];
      ctx.font = `400 12px ${c.font}`;
      for (const line of opts.lines) {
        const py = Math.round(y.getPixelForValue(line.value)) + 0.5;
        if (py < a.top || py > a.bottom) continue;
        ctx.strokeStyle = line.color;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(a.left, py);
        ctx.lineTo(a.right, py);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      for (const line of opts.lines) {
        const py = Math.round(y.getPixelForValue(line.value)) + 0.5;
        if (py < a.top || py > a.bottom) continue;
        ctx.font = `${line.bold ? 500 : 400} 12px ${c.font}`;
        let box = null;
        let baseY = 0;
        for (const dy of [-5, 13, -19, 27]) {
          const b = labelBox(ctx, line.label, a.right - 2, py + dy, 'right');
          if (b.top < a.top || b.bottom > a.bottom + 14 || placed.some((p) => overlaps(p, b))) continue;
          box = b; baseY = py + dy;
          break;
        }
        if (!box) continue;
        placed.push(box);
        ctx.fillStyle = c.surfaceAlpha;
        ctx.fillRect(box.left - 3, box.top - 1, box.right - box.left + 6, box.bottom - box.top + 2);
        ctx.fillStyle = line.bold ? c.text : c.faint;
        ctx.fillText(line.label, box.left, baseY);
      }

      // 주석: 위쪽 줄에 이름, 점까지 1px 지시선 (현재, 최대 하락)
      const notes = [];
      for (const n of opts.notes) {
        const px = x.getPixelForValue(n.x);
        const py = y.getPixelForValue(n.y);
        ctx.font = `500 12px ${c.font}`;
        const w = ctx.measureText(n.label).width;
        let left = px - w / 2;
        left = clamp(left, a.left, a.right - w);
        const box = { left, right: left + w, top: a.top - 22, bottom: a.top - 8 };
        if (notes.some((p) => overlaps(p, box))) continue;
        notes.push(box);
        const ink = n.muted ? c.muted : c.text; // 과거 주석은 회색
        ctx.strokeStyle = ink;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(Math.round(px) + 0.5, a.top - 6);
        ctx.lineTo(Math.round(px) + 0.5, py - 5);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(px, py, 4, 0, Math.PI * 2);
        ctx.fillStyle = ink;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = c.surface;
        ctx.stroke();
        ctx.fillStyle = ink;
        ctx.fillText(n.label, left, a.top - 11);
      }

      // 끝값 칩: 선이 끝나는 오른쪽 여백에 지금 값을 색 바탕 칩으로. 위에서부터 놓고 겹치면 아래로 비킨다
      const chips = (opts.endChips || []).map((ch) => ({ ...ch, py: y.getPixelForValue(ch.y) })).sort((p, q) => p.py - q.py);
      let lastBottom = -Infinity;
      ctx.font = `600 11px ${c.font}`;
      ctx.textBaseline = 'middle';
      for (const chip of chips) {
        const w = Math.ceil(ctx.measureText(chip.label).width) + 12;
        const h = 18;
        let top = clamp(Math.round(chip.py - h / 2), a.top, a.bottom - h);
        if (top < lastBottom + 2) top = Math.min(lastBottom + 2, a.bottom - h);
        lastBottom = top + h;
        const left = Math.round(a.right) + 6;
        ctx.fillStyle = chip.color;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(left, top, w, h, 4); else ctx.rect(left, top, w, h);
        ctx.fill();
        ctx.fillStyle = inkOn(chip.color, c);
        ctx.fillText(chip.label, left + 6, top + h / 2 + 0.5);
      }

      // 선 끝 이름표(겹쳐 보기): 끝점 오른쪽에 이름. 위에서부터 놓고 겹치면 아래로 비킨다
      const tags = (opts.endLabels || []).map((l) => ({ ...l, px: x.getPixelForValue(l.x), py: y.getPixelForValue(l.y) })).sort((p, q) => p.py - q.py);
      let prevBottom = -Infinity;
      for (const l of tags) {
        ctx.font = `${l.bold ? 600 : 500} 11px ${c.font}`;
        let top = clamp(Math.round(l.py - 7), a.top, a.bottom - 14);
        if (top < prevBottom + 2) top = Math.min(prevBottom + 2, a.bottom - 14);
        prevBottom = top + 14;
        const left = Math.min(Math.round(l.px) + 6, Math.round(a.right) + 6);
        const w = ctx.measureText(l.label).width;
        ctx.fillStyle = c.surfaceAlpha;
        ctx.fillRect(left - 2, top, w + 4, 14);
        ctx.fillStyle = l.color;
        ctx.fillText(l.label, left, top + 7.5);
      }
      ctx.restore();
    },
  };

  function hexToRgba(hex, alpha) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex);
    if (!m) return hex;
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
  }
  // 상대 밝기(WCAG). #rrggbb 가 아니면 null
  function relLum(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex);
    if (!m) return null;
    const n = parseInt(m[1], 16);
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f((n >> 16) & 255) + 0.7152 * f((n >> 8) & 255) + 0.0722 * f(n & 255);
  }
  // 색 바탕(청록·주황 칩) 위 글자색: 면색과 잉크색 중 대비가 큰 쪽. 다크는 면색(어두움), 라이트는 잉크색(어두움)이 뽑힌다 — 라이트의 흰 글자는 3.4:1 이라 미달
  function inkOn(bg, c) {
    const lb = relLum(bg), ls = relLum(c.surface), lt = relLum(c.text);
    if (lb == null || ls == null || lt == null) return c.surface;
    const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    return ratio(lb, lt) > ratio(lb, ls) ? c.text : c.surface;
  }

  // 소수 없는 금액(차트 눈금·기준가 이름용)
  function moneyInt(v, cur) {
    if (!cur) return Math.round(v).toLocaleString('ko-KR');
    try {
      return new Intl.NumberFormat('ko-KR', { style: 'currency', currency: cur, currencyDisplay: 'narrowSymbol', maximumFractionDigits: 0 }).format(v);
    } catch {
      return `${Math.round(v).toLocaleString('ko-KR')} ${cur}`;
    }
  }

  // 그려짐: load() 경로에서만 drawing=true 로 render() 를 부른다. 각 요소는 일시정지된 애니메이션을 등록해 두고
  // (숨김 상태로 대기), 크로스페이드가 끝난 뒤 playDraw() 가 한꺼번에 재생한다. 범위·통화·테마 변경은 해당 없음.
  const DRAW_MS = 500;
  const DRAW_EASE = 'cubic-bezier(0.2, 0, 0, 1)';
  let drawing = false;
  let drawAnims = [];
  function queueDraw(node, frames, opts) {
    const a = node.animate(frames, { fill: 'both', easing: DRAW_EASE, ...opts });
    a.pause();
    drawAnims.push(a);
    return a;
  }
  function playDraw() { const list = drawAnims; for (const a of list) if (a.playState === 'paused') a.play(); }
  function cancelDraw() { for (const a of drawAnims) a.cancel(); drawAnims = []; }

  // 차트: surface 색 덮개가 오른쪽으로 접히며 선이 왼쪽부터 드러난다 (캔버스는 다시 그리지 않음)
  function revealChart(box) {
    if (RM.matches) return;
    box.querySelectorAll('.chart-reveal').forEach((c) => c.remove());
    const cover = el('div', { class: 'chart-reveal' });
    box.append(cover);
    const a = queueDraw(cover, [{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], { duration: DRAW_MS });
    const done = () => { cover.remove(); placePulse(chart); };
    a.onfinish = done;
    a.oncancel = done;
  }

  // 히어로 스파크라인: 선 0→500ms 그려짐, 면은 350ms 부터 200ms 페이드, 끝점은 500ms 에 150ms 팝
  function drawHeroSpark(lineEl, areaEl, dotEl) {
    if (RM.matches) return null;
    queueDraw(lineEl, [{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: DRAW_MS });
    queueDraw(areaEl, [{ opacity: 0 }, { opacity: 1 }], { duration: 200, delay: DRAW_MS - 150, easing: 'linear' });
    return queueDraw(dotEl, [{ opacity: 0, transform: 'scale(0.6)' }, { opacity: 1, transform: 'scale(1)' }], { duration: 150, delay: DRAW_MS, easing: 'ease-out' });
  }

  // 차트 "현재" 점 맥박: 캔버스를 다시 그리지 않도록 DOM 고리(div.pulse)를 마지막 점 위에 얹는다.
  // 위치는 레이아웃이 끝날 때마다(update·resize) 갱신하고, 덮개가 접히는 동안·RM·최신이 아닌 구간 끝이면 숨긴다.
  let pulseInfo = null; // { x, y } 최신 점의 데이터 좌표. 숨길 때는 null
  function placePulse(ch) {
    const box = ch && ch.canvas && ch.canvas.parentElement;
    if (!box) return;
    let el_ = box.querySelector('.pulse');
    const a = ch.chartArea;
    const px = pulseInfo && a ? ch.scales.x.getPixelForValue(pulseInfo.x) : NaN;
    const py = pulseInfo && a ? ch.scales.y.getPixelForValue(pulseInfo.y) : NaN;
    const ok = !RM.matches && !morphing && pulseInfo && !box.querySelector('.chart-reveal')
      && px >= a.left - 1 && px <= a.right + 1 && py >= a.top - 1 && py <= a.bottom + 1;
    if (!ok) { if (el_) el_.hidden = true; return; }
    if (!el_) { el_ = el('div', { class: 'pulse', 'aria-hidden': 'true' }); box.append(el_); }
    el_.style.left = `${px}px`;
    el_.style.top = `${py}px`;
    el_.hidden = false;
  }
  // 범위 전환 모핑: 세그먼트·날짜 입력 핸들러가 rangeChanged 를 세우고 render() 를 부르면 renderChart 가 한 번 쓰고 내린다.
  // 동작 줄이기이거나 데시메이션 뒤 점 수(추정)가 상한을 넘으면 모핑 없이 즉시 바꾼다.
  const MORPH_MS = 300;
  const MORPH_MAX_POINTS = 2500;
  let rangeChanged = false;
  let morphing = false;
  function morphOk(ch, cfg) {
    const want = rangeChanged;
    rangeChanged = false;
    if (!want || RM.matches || drawing || !ch.chartArea) return false;
    const w = ch.chartArea.right - ch.chartArea.left;
    let pts = 0;
    for (const d of cfg.data.datasets) { const n = d.data.length; pts = Math.max(pts, n >= 4 * w ? 4 * w : n); }
    const old = ch.getDatasetMeta(0).data.length;
    return Math.max(pts, old) <= MORPH_MAX_POINTS;
  }

  // 드래그 구간 선택: 마우스·펜만(터치는 스크롤·십자선 몫). 8px 넘게 가로로 움직이면 띠(.brush)가 따라오고,
  // 놓으면 양 끝 픽셀 → x 값(일수×864e5) → 날짜로 바꿔 #start/#end 에 넣고 날짜 입력 change 와 같은 경로(onDateChange)를 탄다.
  const brush = { active: false, down: false, x0: 0, x1: 0, id: null, moved: false, el: null, sub: '' };
  function brushRange() {
    const ch = chart;
    const pts = ch.options.plugins.crosshair.pts;
    const a = ch.chartArea;
    const lo = clamp(Math.min(brush.x0, brush.x1), a.left, a.right);
    const hi = clamp(Math.max(brush.x0, brush.x1), a.left, a.right);
    const first = pts[0].x, last = pts[pts.length - 1].x;
    const d0 = Math.round(clamp(ch.scales.x.getValueForPixel(lo), first, last) / 864e5);
    const d1 = Math.round(clamp(ch.scales.x.getValueForPixel(hi), first, last) / 864e5);
    let n = 0;
    for (const p of pts) { if (p.x >= d0 * 864e5 && p.x <= d1 * 864e5) n++; }
    return { lo, hi, d0, d1, n };
  }
  function brushEnd(apply) {
    if (!brush.active && !brush.down) return;
    const wasActive = brush.active;
    let r = null;
    if (wasActive && chart) r = brushRange();
    brush.active = false; brush.down = false;
    const cv = $('chart');
    try { if (brush.id != null) cv.releasePointerCapture(brush.id); } catch (_) {}
    brush.id = null;
    if (brush.el) brush.el.hidden = true;
    cv.style.cursor = '';
    $('chart-sub').classList.remove('live');
    if (wasActive) {
      brush.moved = true; // 곧 따라오는 click 은 십자선·다른 동작으로 보내지 않는다
      setTimeout(() => { brush.moved = false; }, 0);
      $('chart-sub').textContent = brush.sub;
    }
    if (apply && r && r.d1 - r.d0 >= 7 && r.n >= 5) applyRange(r.d0, r.d1);
  }
  // 날짜 범위(일 번호)를 시작·끝 필터에 넣고 다시 계산한다 — 브러시·하락 달력·하락장 행이 같이 쓴다
  function applyRange(d0, d1) {
    $('start').value = MDD.dayToISO(d0);
    $('end').value = MDD.dayToISO(d1);
    $('end').dispatchEvent(new Event('change'));
  }
  function setupBrush() {
    const cv = $('chart');
    const box = $('chart-box');
    cv.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch' || e.button !== 0 || !chart || state.chartMode === 'overlay') return;
      const a = chart.chartArea;
      const x = e.clientX - cv.getBoundingClientRect().left;
      if (!a || x < a.left || x > a.right) return;
      brush.down = true; brush.active = false; brush.x0 = brush.x1 = x; brush.id = e.pointerId;
    });
    cv.addEventListener('pointermove', (e) => {
      if (!brush.down || !chart) return;
      const x = e.clientX - cv.getBoundingClientRect().left;
      if (!brush.active) {
        if (Math.abs(x - brush.x0) < 8) return;
        brush.active = true;
        brush.sub = $('chart-sub').classList.contains('live') ? '' : $('chart-sub').textContent;
        if (!brush.sub) brush.sub = chart.options.plugins.crosshair.subText || '';
        try { cv.setPointerCapture(brush.id); } catch (_) {}
        cv.style.cursor = 'col-resize';
        chart.$cross = null;
        chart.options.plugins.crosshair.onChange(null);
        if (!brush.el) { brush.el = el('div', { class: 'brush', 'aria-hidden': 'true' }); box.append(brush.el); }
        $('chart-sub').classList.add('live');
      }
      brush.x1 = x;
      const r = brushRange(), a = chart.chartArea;
      brush.el.hidden = false;
      brush.el.style.left = `${r.lo}px`;
      brush.el.style.width = `${Math.max(0, r.hi - r.lo)}px`;
      brush.el.style.top = `${a.top}px`;
      brush.el.style.height = `${a.bottom - a.top}px`;
      $('chart-sub').textContent = `${fmtDay(r.d0)} ~ ${fmtDay(r.d1)} · ${r.n.toLocaleString('ko-KR')}거래일`;
    });
    cv.addEventListener('pointerup', () => brushEnd(true));
    cv.addEventListener('pointercancel', () => brushEnd(false));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') brushEnd(false); });
    $('chart').addEventListener('keydown', chartKey);
    $('chart').addEventListener('blur', () => chartCursor(null));
    cv.addEventListener('click', (e) => { if (brush.moved) { e.stopImmediatePropagation(); e.preventDefault(); } }, true);
    cv.addEventListener('dblclick', () => {
      const b = $('presets').querySelector('button[data-years="0"]');
      if (b) b.click();
    });
  }
  const pulsePlugin = { id: 'pulse', afterLayout(ch) { placePulse(ch); } };

  // 고점 기준 겹쳐 보기: 기본 설정(cfg)을 받아 데이터셋·축·플러그인만 갈아 끼운다. 과거는 회색, 중앙값은 점선, 현재는 청록.
  // x 는 고점 이후 달력일. 창은 1년 또는 현재 하락 길이의 3배 중 긴 쪽(가장 긴 과거 하락장보다 길지 않게)
  function applyOverlayCfg(cfg, view, c) {
    const eps = view.episodes.filter((e) => e.depth <= EPISODE_MIN_DEPTH + 1e-12);
    const cur = eps.length && !eps[eps.length - 1].recovered ? eps[eps.length - 1] : null;
    const longest = Math.max(0, ...eps.map((e) => e.calendar_days));
    const maxDays = Math.max(30, Math.min(longest || 365, Math.max(365, cur ? cur.calendar_days * 3 : 0)));
    const ov = MDD.overlayPaths(view.series, view.episodes, { minDepth: EPISODE_MIN_DEPTH, maxDays });
    const toPts = (pts) => pts.map((p) => ({ x: p.x, y: p.y * 100 }));
    const base = { pointRadius: 0, pointHitRadius: 0, fill: false, parsing: false, tension: 0, spanGaps: false };
    const ds = [];
    if (ov.current) ds.push({ ...base, label: '현재', data: toPts(ov.current.pts), borderColor: c.hue, borderWidth: 2.5, order: 0 });
    if (ov.median.length) ds.push({ ...base, label: '과거 중앙값', data: toPts(ov.median), borderColor: c.text, borderDash: [6, 4], borderWidth: 1.5, order: 1 });
    // 과거 선: 깊을수록 조금 진한 회색(0.3~0.6). 호버한 선은 완전한 회색 2px
    const deepestPast = Math.min(-0.01, ...ov.past.map((p) => p.depth));
    const greyOf = (p, hot) => hexToRgba(c.muted, hot ? 1 : 0.3 + 0.3 * (p.depth / deepestPast));
    for (const p of ov.past) ds.push({ ...base, label: fmtDay(p.peak_day), data: toPts(p.pts), borderColor: greyOf(p, false), borderWidth: 1, order: 2, episode: p });
    // 선 끝 이름표: 지금 · 중앙값 · 가장 깊었던 과거 3개(고점 연도). 나머지는 호버하면 부제에 나온다
    const endOf = (pts) => pts[pts.length - 1];
    const endLabels = [];
    if (ov.current) { const e = endOf(ov.current.pts); endLabels.push({ x: e.x, y: e.y * 100, label: '지금', color: c.hue, bold: true }); }
    if (ov.median.length) { const e = endOf(ov.median); endLabels.push({ x: e.x, y: e.y * 100, label: '중앙값', color: c.text }); }
    for (const p of ov.past.slice().sort((p, q) => p.depth - q.depth).slice(0, 3)) {
      const e = endOf(p.pts);
      endLabels.push({ x: e.x, y: e.y * 100, label: fmtDay(p.peak_day).slice(0, 4), color: c.muted });
    }
    let deepest = 0;
    for (const d of ds) for (const p of d.data) if (p.y < deepest) deepest = p.y;
    const step = deepest < -50 ? 25 : deepest < -30 ? 20 : deepest < -15 ? 10 : 5; // 가로 격자 3~5개
    const ymin = Math.max(-100, Math.floor((deepest - step * 0.25) / step) * step);
    cfg.data.datasets = ds;
    const o = cfg.options;
    o.scales.x = { type: 'linear', min: 0, max: maxDays, grid: { display: false }, border: { display: false }, ticks: { color: c.faint, maxRotation: 0, maxTicksLimit: 8, callback: dayTick } };
    o.scales.y.min = ymin;
    o.scales.y.ticks.stepSize = step;
    o.plugins.overlay = { lines: [], notes: [], endChips: [], endLabels, colors: c, off: true };
    o.plugins.crosshair = { ...o.plugins.crosshair, off: true };
    o.plugins.legend = { display: false };
    o.layout.padding.right = 44; // 이름표('중앙값') 자리
    if (o.plugins.decimation) o.plugins.decimation.enabled = false;
    const parts = [`고점 이후 ${span(maxDays)}까지`, `과거 ${ov.count}번(회색)`, '중앙값(점선)', ov.current ? '현재(청록)' : '지금은 고점이라 현재 선이 없어요', '선에 올리면 그 하락장'];
    const sub = parts.join(' · ');
    $('chart-sub').textContent = sub;
    // 호버: 가장 가까운 점(24px 안)의 선만 밝히고, 그 하락장의 고점·깊이·회복 기간을 부제에
    o.interaction = { mode: 'nearest', axis: 'xy', intersect: false };
    o.onHover = (e, items, ch) => {
      let idx = -1;
      if (items.length && e && e.x != null) {
        const el_ = items[0].element;
        if (Math.hypot(el_.x - e.x, el_.y - e.y) <= 24) idx = items[0].datasetIndex;
      }
      if (ch.$hover === idx) return;
      ch.$hover = idx;
      let hot = null;
      ch.data.datasets.forEach((d, i) => {
        if (!d.episode) return;
        d.borderColor = greyOf(d.episode, i === idx);
        d.borderWidth = i === idx ? 2 : 1;
        if (i === idx) hot = d.episode;
      });
      $('chart-sub').textContent = hot
        ? `${fmtDay(hot.peak_day)} 고점 · 최대 ${pct(hot.depth)} · ${hot.recovered ? `${span(hot.total_days)} 만에 회복` : '아직 회복 전'}`
        : sub;
      ch.update('none');
    };
  }

  // 겹쳐 보기 x축 눈금: 고점 이후 일수를 읽기 좋은 단위로
  function dayTick(v) {
    if (v === 0) return '고점';
    if (v < 90) return `${v}일`;
    if (v < 730) return `${Math.round(v / 30.44)}개월`;
    return `${Number((v / 365.25).toFixed(1))}년`;
  }

  function renderChart(view, cur, thresholds, buy) {
    const cmpData = state.chartMode === 'dd' ? getCompareData(view) : null;
    const main = cmpData ? cmpData.main : view; // 비교 중에는 두 종목이 함께 있는 기간으로 다시 분석한 값
    const s = main.summary;
    const subText = `${fmtDay(s.first_day)} ~ ${fmtDay(s.last_day)} · 일별 종가`;
    $('chart-sub').textContent = subText;

    const box = $('chart-box');
    const canvas = $('chart');
    let notice = box.querySelector('.chart-missing');
    if (typeof Chart === 'undefined') {
      if (chart) { chart.destroy(); chart = null; }
      canvas.hidden = true;
      if (chartLoad !== 'failed') { // 아직 불러오는 중: 도착하면 이 그리기를 다시 한다. 그 사이 상자는 스켈레톤
        box.classList.add('pending');
        const wasDrawing = drawing; // 첫 로드의 선 그려짐 애니메이션은 Chart.js 가 도착한 뒤에
        chartPending = () => { drawing = wasDrawing; try { renderChart(view, cur, thresholds, buy); } finally { drawing = false; } playDraw(); };
        ensureChartJs();
        return;
      }
      box.classList.remove('pending');
      if (!notice) box.append(el('p', { class: 'meta chart-missing', text: '차트를 불러오지 못했어요. 인터넷 연결을 확인해 주세요.' }));
      return;
    }
    if (notice) notice.remove();
    box.classList.remove('pending');
    canvas.hidden = false;
    const priceMode = state.chartMode === 'price';
    const overlayMode = state.chartMode === 'overlay';
    $('chart-title').textContent = priceMode ? '가격 (로그)' : overlayMode ? '고점 기준 겹쳐 보기' : '고점 대비 하락률';
    $('chart-sub').classList.toggle('no-brush', overlayMode);
    const period = `${fmtDay(s.first_day)}~${fmtDay(s.last_day)}`;
    canvas.setAttribute('aria-label', priceMode
      ? `종가를 로그 눈금으로 그린 가격 차트, ${period}. 현재 ${money(s.last_close, cur)}, 최고가 ${money(s.ath, cur)}. 기준가는 점선으로 표시해요. 수치는 하락 사다리와 연도별 요약 표에서 볼 수 있어요.`
      : overlayMode
        ? `과거 하락장들과 지금의 하락(고점 대비 ${pct(s.current_dd)})을 고점일을 0일로 맞춰 겹쳐 그린 차트. 수치는 하락장 기록 표에서 볼 수 있어요.`
        : `고점 대비 하락률 추이 차트, ${period}. 지금 ${pct(s.current_dd)}, 가장 깊었던 때 ${pct(s.mdd)}. 수치는 하락 사다리와 연도별 요약 표에서 볼 수 있어요.`);
    const sr = main.series;
    const n = sr.days.length;
    const pts = new Array(n);
    for (let i = 0; i < n; i++) pts[i] = { x: sr.days[i] * 864e5, y: priceMode ? sr.close[i] : sr.dd[i] * 100, c: sr.close[i], d: sr.dd[i] * 100 };

    // 2차 디자인 2단계: 지금 하락장의 시작 = 보이는 구간의 최고가 날. 그 앞은 과거(회색), 그 뒤는 지금(청록). 고점 한 점을 함께 가져 이어진다
    const athI = Math.max(0, sr.days.indexOf(s.ath_day));
    const pastPts = pts.slice(0, athI + 1);
    const curPts = pts.slice(athI);

    const cmpPts = cmpData ? cmpData.cmp.series.days.map((d, i) => ({
      x: d * 864e5, y: cmpData.cmp.series.dd[i] * 100, c: cmpData.cmp.series.close[i], d: cmpData.cmp.series.dd[i] * 100,
    })) : null;
    // 비교 종목도 같은 규칙으로 자기 최근 고점에서 나눈다
    const cmpAthI = cmpPts ? Math.max(0, cmpData.cmp.series.days.indexOf(cmpData.cmp.summary.ath_day)) : 0;
    const cmpPast = cmpPts ? cmpPts.slice(0, cmpAthI + 1) : null;
    const cmpCur = cmpPts ? cmpPts.slice(cmpAthI) : null;

    const c = {
      font: css('--font'), hue: css('--chart-1'), hueFill: css('--chart-1-fill'), fillTop: css('--chart-fill-top'), fillBottom: css('--chart-fill-bottom'), chart2: css('--chart-2'), text: css('--text'),
      muted: css('--muted'), faint: css('--faint'), grid: css('--grid'), control: css('--control'),
      surface: css('--surface'), border: css('--border'),
    };
    c.surfaceAlpha = hexToRgba(c.surface, 0.9);
    c.band = hexToRgba(c.text, 0.06);
    c.past = hexToRgba(c.muted, 0.55);     // 과거 조각 선(회색)
    c.pastFill = hexToRgba(c.muted, 0.07); // 과거 조각 면(아주 옅게, 깊이가 읽히는 정도만)
    c.cmpPast = hexToRgba(c.chart2, 0.4);  // 비교 종목의 과거 조각
    hiRange = null; tapped = null; linkKey = null;
    // 맥박: 보이는 범위의 끝이 실제 최신 날짜일 때만(주 종목만)
    pulseInfo = sr.days[n - 1] === state.raw.d[state.raw.d.length - 1] ? { x: pts[n - 1].x, y: pts[n - 1].y } : null;
    if (overlayMode) pulseInfo = null;

    // y 눈금: 둥근 간격 4~7개, 맨 아래 눈금은 가장 깊은 값(최대 하락·기준선)보다 아래
    const deepest = Math.min(s.mdd * 100, cmpData ? cmpData.cmp.summary.mdd * 100 : 0, ...thresholds.map((t) => t.level * 100), buy ? buy.level : 0);
    const step = deepest < -50 ? 25 : deepest < -30 ? 20 : deepest < -15 ? 10 : 5; // 가로 격자 3~5개
    const ymin = Math.max(-100, Math.floor((deepest - step * 0.25) / step) * step);

    const lines = [];
    const priceAt = (level) => s.ath * (1 + level);
    if (priceMode) {
      lines.push({ value: s.ath, label: `최고가 ${moneyInt(s.ath, cur)}`, color: c.control, faint: true });
      if (buy) lines.push({ value: priceAt(buy.level / 100), label: `저점매수 ${moneyInt(priceAt(buy.level / 100), cur)}`, color: c.control, bold: true });
      for (const t of thresholds) lines.push({ value: priceAt(t.level), label: `${t.name} ${moneyInt(priceAt(t.level), cur)}`, color: c.control, faint: true });
    } else {
      if (buy) lines.push({ value: buy.level, label: `저점매수 ${pct(buy.level / 100, 0)}`, color: c.control, bold: true });
      for (const t of thresholds) lines.push({ value: t.level * 100, label: `${t.name} ${pct(t.level, 0)}`, color: c.control, faint: true });
    }
    // 내 평단가: 가격 보기에는 그 가격에, 하락률 보기에는 최고가 대비 위치에(최고가보다 높으면 그릴 자리가 없다)
    const cost = costInfo(main);
    if (cost) {
      if (priceMode) lines.push({ value: cost.price, label: `내 평단 ${moneyInt(cost.price, cur)}`, color: c.muted, bold: true });
      else if (cost.price < s.ath) lines.push({ value: (cost.price / s.ath - 1) * 100, label: `내 평단 ${pct(cost.price / s.ath - 1, 0)}`, color: c.muted, bold: true });
    }

    // 주석: 현재 위치, 최대 하락 지점
    const mddI = sr.days.indexOf(s.mdd_day);
    // 2차 디자인 2단계-2: '현재' 값은 선이 끝나는 오른쪽 여백의 끝값 칩이 말하고, 과거 주석(최대 하락·고점)은 회색
    const notes = [];
    if (mddI >= 0 && mddI !== n - 1) notes.push({ x: pts[mddI].x, y: pts[mddI].y, label: `최대 하락 ${pct(s.mdd)} · ${fmtDay(s.mdd_day).slice(0, 7)}`, muted: true });
    if (priceMode) {
      const peakI = sr.days.indexOf(s.mdd_peak_day);
      if (peakI >= 0 && peakI !== mddI) notes.push({ x: pts[peakI].x, y: pts[peakI].y, label: `고점 ${fmtDay(s.mdd_peak_day).slice(0, 7)}`, muted: true });
    }
    // 끝값 칩: 주 종목(청록)과 비교 종목(주황). 칩이 들어갈 만큼 오른쪽 여백을 글자 폭으로 잡는다
    const last = pts[n - 1];
    const endChips = [{ y: last.y, label: priceMode ? money(last.c, cur) : pct(last.d / 100), color: c.hue }];
    if (cmpPts && cmpPts.length) { const q = cmpPts[cmpPts.length - 1]; endChips.push({ y: q.y, label: pct(q.d / 100), color: c.chart2 }); }
    const mctx = canvas.getContext('2d');
    mctx.font = `600 11px ${c.font}`;
    const padRight = Math.ceil(Math.max(...endChips.map((ch) => mctx.measureText(ch.label).width))) + 12 + 8;
    // 가격 모드의 y 범위: 종가와 기준가가 모두 들어가게 약간 여유를 둔다
    let pmin = Infinity;
    if (priceMode) {
      for (const p of pts) if (p.y < pmin) pmin = p.y;
      for (const l of lines) if (l.value < pmin) pmin = l.value;
    }

    let tickMode = 'year';
    Chart.defaults.font.family = c.font;
    Chart.defaults.font.size = 12;

    const cfg = {
      type: 'line',
      data: {
        datasets: [{
          // 0번: 과거 조각(처음 ~ 최근 고점). 회색 가는 선 + 아주 옅은 면. 범례에서는 숨긴다(1번과 같은 종목)
          label: state.raw.label || state.raw.name,
          hideInLegend: true,
          data: pastPts,
          borderColor: c.past,
          borderWidth: 1.5,
          borderJoinStyle: 'round',
          backgroundColor: c.pastFill,
          fill: priceMode ? false : 'origin',
          pointRadius: 0,
          pointHitRadius: 0,
          pointHoverRadius: 0,
          tension: 0,
        }, {
          // 1번: 지금 하락장(최근 고점 ~ 오늘). 이 조각에만 청록
          label: state.raw.label || state.raw.name,
          data: curPts,
          borderColor: c.hue,
          borderWidth: 2,
          borderJoinStyle: 'round',
          // 면: 위(0선)에서 아래로 옅어지는 세로 그라데이션. 라이트는 위·아래 값이 같아 평면이 된다
          backgroundColor: (ctx) => {
            const a = ctx.chart.chartArea;
            if (!a) return c.hueFill;
            const g = ctx.chart.ctx.createLinearGradient(0, a.top, 0, a.bottom);
            g.addColorStop(0, c.fillTop); g.addColorStop(1, c.fillBottom);
            return g;
          },
          fill: priceMode ? false : 'origin',
          pointRadius: 0,
          pointHitRadius: 0,
          pointHoverRadius: 0,
          tension: 0,
        }, ...(cmpPts ? [{
          // 비교 종목: 과거는 옅은 주황 가는 선, 지금 하락장만 진한 주황
          label: cmpData.name,
          hideInLegend: true,
          data: cmpPast,
          borderColor: c.cmpPast,
          borderWidth: 1.5,
          borderJoinStyle: 'round',
          fill: false,
          pointRadius: 0,
          pointHitRadius: 0,
          pointHoverRadius: 0,
          tension: 0,
        }, {
          label: cmpData.name,
          data: cmpCur,
          borderColor: c.chart2,
          borderWidth: 2,
          borderJoinStyle: 'round',
          fill: false,
          pointRadius: 0,
          pointHitRadius: 0,
          pointHoverRadius: 0,
          tension: 0,
        }] : [])],
      },
      options: {
        animation: false,
        maintainAspectRatio: false,
        parsing: false,
        normalized: true,
        interaction: { mode: 'nearest', axis: 'x', intersect: false },
        events: ['mousemove', 'mouseout', 'click', 'touchstart', 'touchmove', 'touchend', 'touchcancel'],
        layout: { padding: { top: 26, right: padRight } },
        plugins: {
          legend: {
            display: !!cmpPts,
            position: 'bottom',
            align: 'start',
            labels: { color: c.muted, boxWidth: 14, boxHeight: 2, padding: 16, font: { size: 12 }, usePointStyle: false, filter: (item, data) => !data.datasets[item.datasetIndex].hideInLegend },
          },
          decimation: { enabled: true, algorithm: 'min-max' },
          overlay: { lines, notes, endChips, colors: c },
          crosshair: {
            pts, cmpPts, colors: c, subText,
            fmtY: (p) => (priceMode ? money(p.c, cur) : pct(p.d / 100)),
            fmtYc: (p) => pct(p.d / 100),
            onChange: (p, q) => {
              linkRows(p ? p.x / 864e5 : null);
              $('chart-sub').classList.toggle('live', !!p);
              $('chart-sub').textContent = p
                ? `${fmtDay(Math.round(p.x / 864e5))} · ${pct(p.d / 100)} · ${money(p.c, cur)}${q ? ` · ${state.cmp.raw.symbol} ${pct(q.d / 100)}` : ''}`
                : subText;
            },
          },
          tooltip: {
            enabled: false,
            displayColors: false,
            backgroundColor: c.surface,
            borderColor: c.border,
            borderWidth: 1,
            titleColor: c.muted,
            titleFont: { weight: '400', size: 12 },
            bodyColor: c.text,
            bodyFont: { weight: '500', size: 13 },
            padding: 8,
            cornerRadius: 6,
            caretSize: 0,
            callbacks: {
              title: (items) => fmtDay(Math.round(items[0].raw.x / 864e5)),
              label: (item) => [`${cmpPts ? `${item.dataset.label} ` : ''}고점 대비 ${pct(item.raw.d / 100)}`, `종가 ${money(item.raw.c, cur)}`],
            },
          },
        },
        scales: {
          x: {
            type: 'linear',
            min: pts[0].x,
            max: pts[n - 1].x,
            grid: { display: false },
            border: { display: false },
            afterBuildTicks: (axis) => {
              const res = timeTicks(axis.min, axis.max, axis.width || 700);
              tickMode = res.mode;
              axis.ticks = res.ticks;
            },
            ticks: {
              color: c.faint,
              maxRotation: 0,
              autoSkip: false,
              callback: (v) => {
                const d = new Date(v);
                if (tickMode === 'year') return String(d.getUTCFullYear());
                return `${String(d.getUTCFullYear()).slice(2)}.${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
              },
            },
          },
          y: priceMode ? {
            type: 'logarithmic',
            min: pmin / 1.08,
            max: s.ath * 1.08,
            grid: {
              // 로그 눈금은 촘촘하므로 이름이 붙는 1·2·5 계열 줄만 긋는다
              color: (ctx) => {
                const v = ctx.tick && ctx.tick.value;
                if (!v) return 'transparent';
                const lead = Number((v / 10 ** Math.floor(Math.log10(v))).toPrecision(3));
                return lead === 1 || lead === 2 || lead === 5 ? c.grid : 'transparent';
              },
              lineWidth: 1,
              drawTicks: false,
            },
            border: { display: false },
            ticks: {
              color: c.faint,
              padding: 8,
              callback: (v) => {
                // 1·2·5 계열 눈금만 이름을 붙인다
                const lead = Number((v / 10 ** Math.floor(Math.log10(v))).toPrecision(3));
                return lead === 1 || lead === 2 || lead === 5 ? moneyInt(v, cur) : '';
              },
            },
          } : {
            min: ymin,
            max: 0,
            grid: {
              color: c.grid,
              lineWidth: 1,
              drawTicks: false,
            },
            border: { display: false },
            ticks: {
              color: c.faint,
              padding: 8,
              stepSize: step,
              callback: (v) => pct(v / 100, 0),
            },
          },
        },
      },
      plugins: [overlayPlugin, crosshairPlugin, pulsePlugin],
    };
    if (overlayMode) applyOverlayCfg(cfg, view, c);
    // 인스턴스를 유지하고 data·options 만 바꿔 한 프레임도 비지 않게 갱신한다(없을 때만 새로 만든다)
    if (chart) {
      chart.$cross = null;
      chart.data = cfg.data;
      // 범위 전환 모핑: 이 호출에만 애니메이션을 켠다(옵션은 매번 새로 만들어지므로 다음 render 에는 남지 않는다).
      // 끝나면 고리를 다시 배치한다.
      const morph = morphOk(chart, cfg) && !overlayMode;
      if (morph) {
        const fin = () => { morphing = false; placePulse(chart); };
        cfg.options.animation = { duration: MORPH_MS, easing: 'easeOutQuart', onComplete: fin };
      }
      chart.options = cfg.options;
      if (morph) {
        morphing = true;
        chart.update();
      } else {
        morphing = false;
        chart.update('none');
      }
    } else {
      chart = new Chart($('chart'), cfg);
    }
    if (drawing) revealChart(box);
    placePulse(chart);
  }

  /* ---------- 표 ---------- */

  function pill(text, ink) {
    return el('span', { class: ink ? 'pill ink' : 'pill', text });
  }

  // 하락 사다리: 5% 구간마다 가격·회복률·머문 날. 최대 하락보다 깊은 구간은 한 줄로 줄인다.
  // 표 아래 "전체 보기 (N개)" / "접기" 버튼 — 네 표가 같은 문구·스타일을 쓴다
  function setMore(id, total, cap, open) {
    const more = $(id);
    more.hidden = total <= cap;
    more.textContent = open ? '접기' : `전체 보기 (${total}개)`;
  }

  function renderLadder(view, cur, base, buy) {
    const rows = view.distribution;
    const s = view.summary;
    const current = rows.find((r) => s.current_dd >= r.level / 100 - MDD.EPS);
    const firstFull = rows.findIndex((r) => r.cum_pct >= 1 - 1e-12);
    const cmpData = getCompareData(view);
    const cmpRows = cmpData ? cmpData.cmp.distribution : null;
    const cmpBuy = cmpRows ? MDD.buyLine(cmpRows, base) : null;
    const cmpFull = cmpRows ? cmpRows.findIndex((r) => r.cum_pct >= 1 - 1e-12) : -1;
    const lastIdx = Math.max(firstFull >= 0 ? firstFull : rows.length - 1, cmpFull >= 0 ? cmpFull : (cmpRows ? rows.length - 1 : 0));
    const all = rows.slice(0, lastIdx + 1);
    // 미리보기는 앞 7행 + 그 밖에 있는 "현재" 행과 "저점매수" 행(띄엄띄엄 이어질 수 있다)
    const isKey = (r) => (current && r.level === current.level) || (buy && r.level === buy.level);
    const preview = all.filter((r, i) => i < LADDER_PREVIEW_ROWS || isKey(r));
    const shown = state.showAllLadder ? all : preview;
    const cap = preview.length;
    setMore('ladder-more', all.length, cap, state.showAllLadder);
    foldSum('dist', current ? `지금 ${pct(s.current_dd)} · 이 구간 회복률 ${pct(current.cum_pct, 0)}` : `${all.length}개 구간`);

    const head = el('thead', {}, el('tr', {},
      el('th', { text: '고점 대비' }),
      el('th', { text: '가격' }),
      el('th', { text: '회복률' }),
      cmpRows ? el('th', { text: '비교', title: `${cmpData.name} · 두 종목이 함께 있는 기간 기준` }) : null,
      el('th', { text: '머문 날', title: '그 구간보다 깊이 빠져 있던 거래일 수' }),
      el('th', { text: '구간 일수' }),
      el('th', { text: '비중' })));

    const body = el('tbody', {}, shown.flatMap((r) => {
      const isBuy = buy && r.level === buy.level;
      const isCurrent = current && r.level === current.level;
      const cls = [isBuy ? 'buy' : '', isCurrent ? 'current' : ''].filter(Boolean).join(' ');
      const cmpVal = cmpRows ? pct((cmpRows.find((x) => x.level === r.level) || {}).cum_pct) : null;
      const main = el('tr', { class: cls || null, 'data-detail': '' },
        el('td', {}, rowToggle(), r.level === 0 ? '0% 최고가' : pct(r.level / 100, 0),
          isCurrent ? pill(`현재 ${pct(s.current_dd)}`) : null,
          isBuy ? pill('저점매수', true) : null),
        el('td', { text: money(s.ath * (1 + r.level / 100), cur) }),
        el('td', {},
          el('span', { class: 'meter', 'aria-hidden': 'true' },
            el('span', { style: { width: `${r.cum_pct * 100}%` } }),
            el('i', { style: { left: `${base * 100}%` } })),
          pct(r.cum_pct)),
        cmpRows ? el('td', { title: cmpBuy && r.level === cmpBuy.level ? `${cmpData.name} 저점매수 기준` : null },
          cmpBuy && r.level === cmpBuy.level ? el('strong', { text: pct((cmpRows.find((x) => x.level === r.level) || {}).cum_pct) }) : pct((cmpRows.find((x) => x.level === r.level) || {}).cum_pct)) : null,
        el('td', { text: int(r.days) }),
        el('td', { class: r.bucket_days ? null : 'quiet', text: int(r.bucket_days) }),
        el('td', { class: r.bucket_days ? null : 'quiet', text: pct(r.bucket_pct) }));
      // 모바일에서는 핵심 열(고점 대비·가격·회복률)만 보이고, 행을 누르면 나머지가 아래에 펼쳐진다(.sim-detail, 시뮬 표와 같은 방식)
      const detail = el('tr', { class: 'sim-detail' }, el('td', { colspan: cmpRows ? '7' : '6' },
        el('div', { class: 'sim-detail-body' }, el('dl', {},
          cmpRows ? detailItem(`비교 ${cmpData.name}`, cmpVal) : null,
          detailItem('머문 날', int(r.days)),
          detailItem('구간 일수', int(r.bucket_days)),
          detailItem('비중', pct(r.bucket_pct))))));
      return [main, detail];
    }));

    $('dist').classList.toggle('cmp', !!cmpRows);
    $('dist').replaceChildren(head, body);
    const last = shown[shown.length - 1];
    $('dist-note').textContent = last && last.level > -100
      ? `${pct(last.level / 100, 0)}보다 깊이 빠진 날은 없었어요. 최대 하락은 ${pct(s.mdd)}예요.`
      : '';
    return shown.length;
  }

  // 표 위 한 줄 안내: 지금 하락이 과거 하락장 중 몇 번째인지
  function renderEpisodesNow(episodes) {
    const minPct = pct(-EPISODE_MIN_DEPTH, 0).replace('%', '');
    const r = MDD.currentRank(episodes, EPISODE_MIN_DEPTH);
    const pastDeep = episodes.filter((e) => e.recovered && e.depth <= EPISODE_MIN_DEPTH + 1e-12).length;
    let text;
    if (r && r.depth_rank != null) {
      text = `지금 하락(저점 ${pct(r.current.depth)} · ${span(r.current.calendar_days)}째)은 ${minPct}% 넘게 빠진 과거 ${r.count}번 중 깊이 ${r.depth_rank}번째, 기간 ${r.length_rank}번째예요.`;
      // 지금만큼 빠졌던 과거 하락장이 고점 회복까지 걸린 기간 — "얼마나 더 기다리나"의 참고값. 예측이 아니라 기록
      const sim = MDD.similarEpisodes(episodes, r.current.depth);
      text += sim.count
        ? ` 지금만큼 빠졌던 과거 ${sim.count}번은 고점 회복까지 중앙값 ${span(sim.median_days)}, 최장 ${span(sim.max_days)} 걸렸어요.`
        : ' 지금만큼 빠졌다가 회복한 하락장은 아직 없어요.';
    } else if (r) {
      text = `지금은 ${pct(r.current.depth)} 빠진 상태예요. ${minPct}% 넘게 빠진 하락장은 ${r.count ? `과거 ${r.count}번 있었어요.` : '아직 없었어요.'}`;
    } else if (pastDeep) {
      text = `지금은 최고가예요. ${minPct}% 넘게 빠진 하락장은 과거 ${pastDeep}번 있었어요.`;
    } else {
      text = `${minPct}% 넘게 빠진 적이 없어요.`;
    }
    $('episodes-now').textContent = text;
    foldSum('records', r && r.depth_rank != null ? `${r.count}번 · 지금 깊이 ${r.depth_rank}번째`
      : r ? `과거 ${r.count}번 · 지금 ${pct(r.current.depth)}` : pastDeep ? `과거 ${pastDeep}번 · 지금 최고가` : `${minPct}% 넘게 빠진 적이 없어요`);
  }

  // 안내 문장 아래 통계 줄: 횟수 · 평균 깊이 · 평균 하락 기간 · 평균 회복 기간
  function renderEpisodesStats(episodes) {
    const box = $('episodes-stats');
    const st = MDD.episodeStats(episodes, EPISODE_MIN_DEPTH);
    box.hidden = !st;
    if (!st) { box.replaceChildren(); return; }
    const item = (label, value) => el('div', {}, el('span', { class: 'mini-label', text: label }), el('span', { class: 'mini-value', text: value }));
    const days = (d) => (d == null ? '–' : span(Math.round(d)));
    box.replaceChildren(
      item('횟수', `${st.count}번`),
      item('평균 깊이', pct(st.avg_depth)),
      item('고점→저점 평균', days(st.avg_decline_days)),
      item('저점→회복 평균', days(st.avg_recovery_days)));
  }

  /* ---------- 하락 달력 (연도 × 월) ---------- */

  const CAL_KEY = 'mdd.calendar';
  let calCache = { key: null, grid: null };
  let calLayout = null;

  // 달력은 기간 필터와 무관하게 전체 기간을 보여 준다 — 칸을 눌러 기간을 좁혀도 달력은 그대로. 통화·배당 반영은 화면과 같게
  function calendarGridFor() {
    const raw = state.raw;
    const adjusted = $('adjusted').checked && !!raw.adj;
    const krw = state.view === 'krw' && !!state.fx && raw.currency !== 'KRW';
    const key = [raw.symbol, adjusted, krw, state.fx ? state.fx.symbol : ''].join('|');
    if (key === calCache.key) return calCache.grid;
    const values = adjusted ? raw.adj : raw.close;
    let days = raw.d;
    let close = values;
    if (krw) {
      const k = MDD.toKrw(raw.d, values, state.fx.d, state.fx.close);
      days = k.days;
      close = k.values;
    }
    const clean = MDD.cleanSeries(days, close);
    calCache = { key, grid: MDD.calendarGrid(clean.days, MDD.drawdown(clean.close)) };
    return calCache.grid;
  }

  function renderCalendar() {
    const det = $('calendar');
    const grid = calendarGridFor();
    const ok = grid.years.length >= 2;
    det.hidden = !ok;
    if (!ok) return;
    let deepest = { v: 0, y: null, m: null };
    grid.rows.forEach((row, r) => row.forEach((v, m) => { if (v != null && v < deepest.v) deepest = { v, y: grid.years[r], m }; }));
    const span = `${grid.years[0]}~${grid.years[grid.years.length - 1]}`;
    $('calendar-meta').textContent = `${span} · 칸은 그 달의 최저 하락률`;
    $('calendar-canvas').setAttribute('aria-label', `${span} 연도별·월별 최저 하락률 달력${deepest.y ? `. 가장 깊은 달은 ${deepest.y}년 ${deepest.m + 1}월 ${pct(deepest.v)}` : ''}`);
    if (det.open) afterPaint(drawCalendar); // 캔버스 폭 읽기(clientWidth)는 그리기 뒤 한 프레임에(3차 6단계)
  }

  // 캔버스 하나에 직접 그린다. 진할수록 깊게 빠진 달(-50% 이상이면 가장 진함). 지금 보는 기간은 테두리로 표시
  function drawCalendar() {
    const cv = $('calendar-canvas');
    const grid = calCache.grid;
    if (!grid || $('calendar').hidden) return;
    const { years, rows } = grid;
    const W = Math.max(240, Math.floor(cv.parentElement.clientWidth));
    const labelW = 40;
    const top = 18;
    const rowH = 12;
    const gap = 1;
    const cellW = (W - labelW) / 12;
    const H = top + years.length * rowH;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
    cv.style.height = `${H}px`;
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const accent = css('--accent-color');
    const faint = css('--faint');
    const raised = css('--raised');
    const text = css('--text');
    ctx.font = `10px ${css('--font')}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.fillStyle = faint;
    for (let m = 0; m < 12; m++) ctx.fillText(String(m + 1), labelW + cellW * (m + 0.5), top / 2);
    const s = $('start').value ? MDD.isoToDay($('start').value) : null;
    const e = $('end').value ? MDD.isoToDay($('end').value) : null;
    years.forEach((y, r) => {
      const yy = top + r * rowH;
      ctx.textAlign = 'right';
      ctx.fillStyle = faint;
      if (y % 5 === 0 || r === years.length - 1) ctx.fillText(String(y), labelW - 6, yy + rowH / 2);
      rows[r].forEach((v, m) => {
        if (v == null) return;
        const x = labelW + m * cellW;
        ctx.fillStyle = raised;
        ctx.fillRect(x, yy, cellW - gap, rowH - gap);
        const a = Math.min(1, -v / 0.5);
        if (a > 0.02) {
          ctx.globalAlpha = 0.12 + 0.88 * a;
          ctx.fillStyle = accent;
          ctx.fillRect(x, yy, cellW - gap, rowH - gap);
          ctx.globalAlpha = 1;
        }
        if (s != null || e != null) {
          const m0 = Date.UTC(y, m, 1) / 864e5;
          const m1 = Date.UTC(y, m + 1, 0) / 864e5;
          if ((s == null || m1 >= s) && (e == null || m0 <= e)) {
            ctx.strokeStyle = text;
            ctx.lineWidth = 1;
            ctx.strokeRect(x + 0.5, yy + 0.5, cellW - gap - 1, rowH - gap - 1);
          }
        }
      });
    });
    calLayout = { labelW, top, rowH, cellW };
  }

  // 포인터 위치 → 칸(연도·월·최저·거래일 수). 격자 밖이거나 빈 칸이면 null
  function calendarCell(e) {
    const grid = calCache.grid;
    if (!grid || !calLayout) return null;
    const rect = $('calendar-canvas').getBoundingClientRect();
    const m = Math.floor((e.clientX - rect.left - calLayout.labelW) / calLayout.cellW);
    const r = Math.floor((e.clientY - rect.top - calLayout.top) / calLayout.rowH);
    if (m < 0 || m > 11 || r < 0 || r >= grid.years.length || grid.rows[r][m] == null) return null;
    return { y: grid.years[r], m, v: grid.rows[r][m], n: grid.counts[r][m] };
  }

  // 하락장 기록의 행을 누르면(Enter·Space 도) 그 고점~회복 구간으로 기간을 좁힌다
  function setupEpisodeRows() {
    const rowOf = (e) => (e.target.closest ? e.target.closest('#episodes tbody tr[data-from]') : null);
    const go = (tr) => applyRange(+tr.dataset.from, +tr.dataset.to);
    // 낙폭 자 눈금 → 매수 기준가 카드로 스크롤하고 그 행을 잠깐 밝힌다
    $('ruler').addEventListener('click', (e) => {
      const b = e.target.closest('.ruler-tick');
      if (!b) return;
      const rows = document.querySelectorAll('#levels-panel .level');
      const row = rows[Number(b.dataset.row)] || null;
      unfoldFor($('levels-panel'));
      $('levels-panel').scrollIntoView({ behavior: RM.matches ? 'auto' : 'smooth', block: 'start' });
      if (row) { row.classList.remove('is-flash'); void row.offsetWidth; row.classList.add('is-flash'); }
    });
    window.addEventListener('resize', () => requestAnimationFrame(layoutRuler));
    // 미니 히어로: 히어로의 아래 끝이 상단 바(52px) 위로 올라가면 켠다. 폰에서만 보이는 바라 데스크톱에서는 효과 없음
    if ('IntersectionObserver' in window) {
      const bar = document.querySelector('.phonebar');
      new IntersectionObserver(([en]) => {
        bar.classList.toggle('mini', !en.isIntersecting && en.boundingClientRect.bottom < 60 && !$('result').hidden);
      }, { rootMargin: '-52px 0px 0px 0px', threshold: 0 }).observe($('hero'));
      $('phonebar-mini').addEventListener('click', () => window.scrollTo({ top: 0, behavior: RM.matches ? 'auto' : 'smooth' }));
    }
    $('episodes').addEventListener('click', (e) => { const tr = rowOf(e); if (tr) go(tr); });
    $('episodes').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const tr = rowOf(e);
      if (tr) { e.preventDefault(); go(tr); }
    });
  }

  function setupCalendar() {
    const det = $('calendar');
    const cv = $('calendar-canvas');
    const tip = $('calendar-tip');
    const hint = tip.textContent;
    try { det.open = localStorage.getItem(CAL_KEY) === '1'; } catch { /* 기본은 접힘 */ }
    det.addEventListener('toggle', () => {
      try { localStorage.setItem(CAL_KEY, det.open ? '1' : '0'); } catch { /* 저장 못 해도 괜찮아요 */ }
      if (det.open) drawCalendar();
    });
    const label = (c) => `${c.y}.${String(c.m + 1).padStart(2, '0')} · 최저 ${pct(c.v)}`;
    cv.addEventListener('pointermove', (e) => {
      const c = calendarCell(e);
      tip.textContent = c ? `${label(c)}${c.n >= 5 ? ' · 누르면 이 달로 기간을 좁혀요' : ` · 거래일 ${c.n}일뿐이라 기간으로 쓸 수 없어요`}` : hint;
    });
    cv.addEventListener('pointerleave', () => { tip.textContent = hint; });
    cv.addEventListener('click', (e) => {
      const c = calendarCell(e);
      if (!c || c.n < 5) return;
      applyRange(Date.UTC(c.y, c.m, 1) / 864e5, Date.UTC(c.y, c.m + 1, 0) / 864e5);
    });
    let timer = null;
    window.addEventListener('resize', () => {
      clearTimeout(timer);
      timer = setTimeout(() => { if (det.open && !det.hidden) drawCalendar(); }, 120);
    });
  }

  /* ---------- 분할매수 시뮬레이션 ---------- */

  const LADDER_KEY = 'mdd.ladder';
  const ladderState = { budgetTouched: false, defaultCur: null };

  function loadLadderInputs() {
    try {
      const saved = JSON.parse(localStorage.getItem(LADDER_KEY) || 'null');
      if (!saved) return;
      if (Number.isFinite(saved.budget) && saved.budget > 0) { $('ladder-budget').value = saved.budget; ladderState.budgetTouched = true; }
      (saved.shares || []).slice(0, 4).forEach((v, i) => { if (Number.isFinite(v)) $(`ladder-s${i}`).value = v; });
    } catch { /* 저장된 값이 깨졌으면 기본값을 써요 */ }
  }

  function saveLadderInputs() {
    try {
      const budget = Number($('ladder-budget').value);
      localStorage.setItem(LADDER_KEY, JSON.stringify({
        budget: ladderState.budgetTouched && budget > 0 ? budget : null,
        shares: [0, 1, 2, 3].map((i) => Number($(`ladder-s${i}`).value) || 0),
      }));
    } catch { /* 저장 못 해도 괜찮아요 */ }
  }

  function fillNames(fills) {
    const nums = fills.filter((f) => f.name.startsWith('기준')).map((f) => f.name.slice(2));
    const out = nums.length ? [`기준${nums.join('·')}`] : [];
    if (fills.some((f) => f.name === '저점매수')) out.push('저점매수');
    return out.join('·') || '–';
  }

  function retCell(v) {
    if (v == null) return el('td', { class: 'quiet', text: '–' });
    return el('td', { class: v > 0.00049 ? 'gain' : v < -0.00049 ? 'loss' : null, text: signedPct(v) });
  }

  function retSpan(v) {
    return el('span', { class: v > 0.00049 ? 'gain' : v < -0.00049 ? 'loss' : null, text: signedPct(v) });
  }

  // 투자금을 직접 넣지 않았으면 통화에 맞는 기본값(1,000만 원 · 1만 달러)을 채운다. 히어로의 결론 한 줄도 같은 값을 읽는다
  function ensureLadderBudget(cur) {
    if (ladderState.budgetTouched || ladderState.defaultCur === cur) return;
    $('ladder-budget').value = cur === 'KRW' ? 10000000 : 10000;
    ladderState.defaultCur = cur;
  }

  function renderSimulation(view, cur, thresholds, buy) {
    const msg = $('ladder-msg');
    const stats = $('ladder-stats');
    const table = $('ladder-table');
    const now = $('ladder-now');
    ensureLadderBudget(cur);
    $('ladder-cur').textContent = cur || '';

    const levels = [
      ...thresholds.map((t) => ({ name: t.name, level: t.level })),
      { name: '저점매수', level: buy ? buy.level / 100 : null },
    ];
    levels.forEach((l, i) => { $(`ladder-l${i}`).textContent = l.level == null ? l.name : `${l.name} ${pct(l.level, 0)}`; });

    const reset = (text, error) => {
      msg.textContent = text;
      msg.classList.toggle('error', !!error);
      foldSum('ladder', '');
      stats.hidden = true;
      stats.replaceChildren();
      table.replaceChildren();
      $('sim-more').hidden = true;
      now.textContent = '';
    };

    const check = MDD.checkLadder($('ladder-budget').value, [0, 1, 2, 3].map((i) => $(`ladder-s${i}`).value));
    if (check.error) return reset(check.error, true);
    const budget = check.budget;
    const shares = check.shares.map((v) => v * 100);
    const total = check.total;

    const plan = {
      budget,
      levels: levels
        .map((l, i) => ({ name: l.name, level: l.level, share: shares[i] / 100 }))
        .filter((l) => l.level != null && l.share > 0),
    };
    const sim = MDD.simulateLadder(view.series, view.episodes, plan, { minDepth: EPISODE_MIN_DEPTH, dcaMonths: 12 });
    if (!sim.rows.length) return reset('하락장 기록이 없어요.');

    msg.classList.remove('error');
    msg.textContent = total < 100 - 1e-9 ? `남는 ${Number((100 - total).toFixed(2))}%는 현금으로 둔 것으로 계산해요.` : '';

    const sm = sim.summary;
    const minPct = pct(-EPISODE_MIN_DEPTH, 0).replace('%', '');
    const item = (label, value) => el('div', {}, el('span', { class: 'mini-label', text: label }),
      el('span', { class: 'mini-value' }, value));
    stats.hidden = false;
    foldSum('ladder', sm.filled ? `${sm.count}번 중 ${sm.filled}번 매수 · 분할 ${signedPct(sm.avg_ladder)}` : `${sm.count}번 · 기준에 닿은 하락장 없음`);
    if (!sm.filled) {
      stats.replaceChildren(item(`${minPct}% 넘게 빠진 하락장`, `${sm.count}번`), item('매수', '기준에 닿은 하락장이 없어요'));
    } else {
      stats.replaceChildren(
        item(`${minPct}% 넘게 빠진 하락장`, `${sm.count}번 중 ${sm.filled}번 매수`),
        item('평균 수익률', ['분할 ', retSpan(sm.avg_ladder), ' · 일시매수 ', retSpan(sm.avg_lump), ' · 월적립 ', retSpan(sm.avg_dca)]),
        item('분할이 이긴 횟수', `일시매수에 ${sm.filled}번 중 ${sm.ladder_beats_lump}번 · 월적립에 ${sm.filled}번 중 ${sm.ladder_beats_dca}번`));
    }

    const head = el('thead', {}, el('tr', {},
      ['고점일', '깊이', '매수', '평단', '투입액', '평가일', '분할매수', '일시매수', '월적립(12개월)'].map((h) => el('th', { text: h }))));
    // 모바일에서는 핵심 열(고점일·깊이·체결·분할매수)만 보이고, 행을 누르면 나머지가 아래에 펼쳐진다(.sim-detail)
    const simAll = [...sim.rows].reverse();
    const simList = state.showAllSim ? simAll : simAll.slice(0, PREVIEW_ROWS);
    setMore('sim-more', simAll.length, PREVIEW_ROWS, state.showAllSim);
    const body = el('tbody', {}, simList.flatMap((r) => {
      const filled = r.fills.length > 0;
      const main = el('tr', { ...rangeAttrs(view, r.peak_day), class: r.recovered ? null : 'current', 'data-detail': '' },
        el('td', {}, rowToggle(), fmtDay(r.peak_day)),
        el('td', { text: pct(r.depth) }),
        el('td', { text: fillNames(r.fills) }),
        el('td', { class: filled ? null : 'quiet', text: filled ? money(r.avg_price, cur) : '–' }),
        el('td', { class: filled ? null : 'quiet', text: filled ? money(r.invested, cur) : '–' }),
        el('td', { text: r.recovered ? fmtDay(r.eval_day) : `진행 중(${fmtDay(r.eval_day)})` }),
        retCell(r.ladder_return), retCell(r.lump_return), retCell(r.dca_return));
      const detail = el('tr', { class: 'sim-detail' }, el('td', { colspan: '9' },
        el('div', { class: 'sim-detail-body' }, el('dl', {},
          detailItem('평단', filled ? money(r.avg_price, cur) : '–'),
          detailItem('투입액', filled ? money(r.invested, cur) : '–'),
          detailItem('평가일', r.recovered ? fmtDay(r.eval_day) : `진행 중(${fmtDay(r.eval_day)})`),
          detailItem('일시매수', r.lump_return == null ? '–' : retSpan(r.lump_return)),
          detailItem('월적립(12개월)', r.dca_return == null ? '–' : retSpan(r.dca_return))))));
      return [main, detail];
    }));
    table.replaceChildren(head, body);

    const ongoing = sim.rows.find((r) => !r.recovered && r.fills.length);
    now.textContent = ongoing
      ? `지금 진행 중인 하락에서는 ${fillNames(ongoing.fills)}에서 사서 평단 ${money(ongoing.avg_price, cur)}, 현재 수익률 ${signedPct(ongoing.ladder_return)}예요.`
      : '';
  }

  // 폰에서 행을 펼치는 단추(3차 6단계 접근성): tr 에는 aria-expanded 를 둘 수 없어 안의 단추가 상태를 가진다. 데스크톱(모든 열이 보임)에서는 숨긴다
  function rowToggle() {
    return el('button', { type: 'button', class: 'row-toggle', 'aria-expanded': 'false', 'aria-label': '자세히 펼치기' });
  }

  // 모바일 펼침 행(.sim-detail)의 항목 하나: 이름(dt)과 값(dd)
  function detailItem(label, value) {
    return el('div', {}, el('dt', { text: label }), el('dd', {}, value));
  }

  function renderEpisodes(view) {
    const all = view.episodes.filter((e) => e.depth <= EPISODE_MIN_DEPTH + 1e-12).reverse();
    const mdd = view.summary.mdd;
    const cap = PREVIEW_ROWS;
    const list = state.showAllEpisodes ? all : all.slice(0, cap);

    const head = el('thead', {}, el('tr', {},
      el('th', { text: '고점 → 저점', title: '앞 숫자는 깊이 순위' }),
      el('th', { text: '하락률' }),
      el('th', { text: '하락 기간' }),
      el('th', { text: '회복 기간' }),
      el('th', { text: '수면 아래', title: '고점에서 다시 고점까지 걸린 전체 기간' })));
    const rankOf = new Map(all.slice().sort((a, b) => a.depth - b.depth).map((e, i) => [e, i + 1])); // 깊이 순위(1 = 가장 깊음)

    const body = el('tbody', {}, list.length
      ? list.map((e) => el('tr', { ...rangeAttrs(view, e.peak_day), class: e.recovered ? null : 'current', tabindex: '0', title: `${e.recovered ? `${fmtDay(e.recovery_day)} 회복 · 전체 ${span(e.calendar_days)}` : '아직 회복 중'} · 누르면 이 구간만 봐요` },
        el('td', {}, el('span', { class: 'rank', text: String(rankOf.get(e) || '') }), `${fmtDay(e.peak_day)} → ${fmtDay(e.trough_day)}`),
        el('td', {}, Math.abs(e.depth - mdd) < 1e-12 ? el('strong', { text: pct(e.depth) }) : pct(e.depth)),
        el('td', { text: span(e.trough_day - e.peak_day) }),
        el('td', {}, e.recovered ? span(e.recovery_day - e.trough_day) : pill('회복 중')),
        el('td', { class: e.recovered ? null : 'quiet', text: e.recovered ? span(e.calendar_days) : `${span(e.calendar_days)}째` })))
      : el('tr', { class: 'empty-row' }, el('td', { colspan: '5', text: '조회 기간에 10% 넘게 빠진 적이 없어요.' })));
    $('episodes').replaceChildren(head, body);
    renderEpisodesNow(view.episodes);
    renderEpisodesStats(view.episodes);

    setMore('episodes-more', all.length, cap, state.showAllEpisodes);
  }

  function renderYearly(view, cur) {
    const all = [...view.yearly].reverse();
    const list = state.showAllYears ? all : all.slice(0, PREVIEW_ROWS);
    const lastIso = MDD.dayToISO(view.summary.last_day);
    const firstIso = MDD.dayToISO(view.summary.first_day);
    const head = el('thead', {}, el('tr', {},
      el('th', { text: '연도' }),
      el('th', { text: '종가' }),
      el('th', { text: '연간 수익률' }),
      el('th', { text: '연중 최대 하락' }),
      el('th', { text: '연말 하락률' })));
    const body = el('tbody', {}, list.map((r) => {
      let label = String(r.year);
      if (r === all[0] && lastIso.slice(5) < '12-24') label += ` (${lastIso.slice(5).replace('-', '.')}까지)`;
      if (r.partial) label += ` (${firstIso.slice(5).replace('-', '.')}부터)`;
      return el('tr', {},
        el('td', { text: label }),
        el('td', { text: money(r.close, cur) }),
        retCell(r.return),
        el('td', { text: pct(r.min_dd) }),
        el('td', { class: r.end_dd > -0.0005 ? 'quiet' : null, text: pct(r.end_dd) }));
    }));
    $('yearly').replaceChildren(head, body);

    setMore('yearly-more', all.length, PREVIEW_ROWS, state.showAllYears);
  }

  /* ---------- 종목 목록 ---------- */

  function ddFor(e) {
    const v = MODE === 'static' ? e.dd : state.ddByCode[norm(e.code)];
    return v == null ? '–' : pct(v);
  }

  /* 하락률 배열 → SVG 경로. 0 이 위, 최솟값(최소 -0.01)이 아래. 반환: { d, xs, ys, min } */
  const SVG_NS = 'http://www.w3.org/2000/svg';
  function svgEl(tag, attrs) { const e = document.createElementNS(SVG_NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; }
  function sparkPath(values, w, h, { padX = 0, padY = 0 } = {}) {
    const n = values.length;
    const min = Math.min(-0.01, ...values);
    const xs = (i) => padX + (n > 1 ? (i / (n - 1)) * (w - 2 * padX) : 0);
    const ys = (v) => padY + (v / min) * (h - 2 * padY);
    const d = `M${values.map((v, i) => `${xs(i).toFixed(1)},${ys(v).toFixed(1)}`).join('L')}`;
    return { d, xs, ys, min };
  }
  function miniSpark(values) {
    const svg = svgEl('svg', { class: 'watch-spark', viewBox: '0 0 52 16', preserveAspectRatio: 'none', 'aria-hidden': 'true', focusable: 'false' });
    if (Array.isArray(values) && values.length >= 2) {
      svg.append(svgEl('path', { d: sparkPath(values, 52, 16, { padX: 0.5, padY: 1.5 }).d, fill: 'none', 'vector-effect': 'non-scaling-stroke', pathLength: '1' }));
    }
    return svg;
  }

  let watchIntro = true; // 목록을 처음 그릴 때만 미니 선이 순차 등장
  function renderWatchlist() {
    const list = entries();
    const intro = watchIntro && !RM.matches && list.length > 0;
    if (list.length > 0) watchIntro = false;
    $('watchlist').replaceChildren(...list.map((e, i) => {
      const pinned = watchPrefs.pinned.includes(e.code);
      const a = el('a', { class: `watch${pinned ? ' watch--pinned' : ''}`, href: `?q=${encodeURIComponent(e.code)}`, 'data-code': e.code, title: e.name || null },
        el('span', { class: 'watch-name', text: e.label || e.code }));
      if (state.watchEdit) {
        // 편집 중: 고정 토글과 위·아래 (위·아래는 고정한 종목끼리만)
        const idx = watchPrefs.pinned.indexOf(e.code);
        a.append(el('span', { class: 'watch-tools' },
          el('button', { type: 'button', class: 'watch-btn', 'data-act': 'pin', 'aria-pressed': String(pinned), 'aria-label': pinned ? '고정 풀기' : '위에 고정', text: pinned ? '★' : '☆' }),
          el('button', { type: 'button', class: 'watch-btn', 'data-act': 'up', 'aria-label': '위로', text: '▲', disabled: !pinned || idx <= 0 ? '' : null }),
          el('button', { type: 'button', class: 'watch-btn', 'data-act': 'down', 'aria-label': '아래로', text: '▼', disabled: !pinned || idx >= watchPrefs.pinned.length - 1 ? '' : null })));
      } else {
        a.append(miniSpark(e.spark), el('span', { class: 'watch-dd', text: ddFor(e) }));
      }
      if (intro && i < 40) { a.classList.add('watch--in'); a.style.setProperty('--i', i); }
      return a;
    }));
    if (intro) setTimeout(() => $('watchlist').querySelectorAll('.watch--in').forEach((a) => a.classList.remove('watch--in')), 40 * 40 + 300);
    $('ticker-list').replaceChildren(...entries().map((e) =>
      el('option', { value: e.code, label: e.label || e.name || e.code })));
    filterWatchlist();
    markWatch();
  }

  function markWatch() {
    const current = norm(state.code);
    for (const a of $('watchlist').querySelectorAll('.watch')) {
      if (norm(a.dataset.code) === current) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
  }

  // 검색창에 입력하면 목록을 거른다 (코드·이름·한글 이름)
  function filterWatchlist() {
    const q = norm($('q').value);
    const list = entries();
    for (const a of $('watchlist').querySelectorAll('.watch')) {
      const e = list.find((x) => x.code === a.dataset.code);
      a.hidden = !!q && !(e && [e.code, e.symbol, e.label, e.name].some((v) => v && norm(v).includes(q)));
    }
  }

  // 가장자리 흐림: 표가 옆으로 더 밀릴 때만 보인다
  function updateScrollHints() {
    for (const box of document.querySelectorAll('.scroll-hint')) {
      const wrap = box.firstElementChild;
      box.classList.toggle('more-right', wrap.scrollWidth - wrap.clientWidth - wrap.scrollLeft > 1);
      box.classList.toggle('scrolled', wrap.scrollLeft > 0);
      if (wrap.scrollLeft > 4) box.classList.add('seen'); // "옆으로" 안내는 한 번 밀어 보면 다시 나오지 않는다
    }
  }

  let sheetPark = 0;
  function openSheet(open) {
    const wasOpen = document.body.classList.contains('sheet-open');
    clearTimeout(sheetPark);
    if (open) document.body.classList.remove('sheet-parked'); // 닫혀 있는 동안은 content-visibility: hidden 으로 레이아웃에서 빼 둔다(3차 폰 성능)
    else sheetPark = setTimeout(() => { if (!document.body.classList.contains('sheet-open')) document.body.classList.add('sheet-parked'); }, 250);
    document.body.classList.toggle('sheet-open', open);
    for (const node of document.querySelectorAll('.phonebar, #main, #tabbar')) node.inert = open;
    if (!open && wasOpen) $('menu-toggle').focus();
    $('menu-toggle').setAttribute('aria-expanded', String(open));
    if (open) $('q').focus();
  }

  /* ---------- 조회 조건 ---------- */

  function markPreset() {
    for (const b of $('presets').querySelectorAll('button[data-years]')) {
      b.setAttribute('aria-pressed', String(Number(b.dataset.years) === state.preset));
    }
    let chipHit = false;
    for (const b of $('presets').querySelectorAll('button[data-start]')) {
      const hit = state.preset == null && !$('end').value && $('start').value === b.dataset.start;
      b.setAttribute('aria-pressed', String(hit));
      chipHit = chipHit || hit;
    }
    const open = document.body.classList.contains('dates-open');
    $('custom-range').setAttribute('aria-pressed', String(open || (state.preset == null && !chipHit)));
    $('custom-range').setAttribute('aria-expanded', String(open));
  }

  function applyPreset(years) {
    state.preset = years;
    $('start').value = MDD.presetStart(years);
    $('end').value = '';
    markPreset();
  }

  function updateDataInfo() {
    if (MODE === 'static') {
      const updated = new Date(state.catalog.generated_at);
      const count = `${state.catalog.tickers.length}개 종목`;
      if (Number.isNaN(updated.getTime())) {
        $('data-info').textContent = count;
      } else {
        // KST(UTC+9, 서머타임 없음)를 직접 계산한다 — Intl.DateTimeFormat 생성이 느린 폰에서 수십 ms 걸렸다(3차 6단계). 모양은 그대로 "12. 5. 12:19"
        const k = new Date(updated.getTime() + 9 * 3600e3);
        const two = (n) => String(n).padStart(2, '0');
        const when = `${k.getUTCMonth() + 1}. ${k.getUTCDate()}. ${two(k.getUTCHours())}:${two(k.getUTCMinutes())}`;
        $('data-info').textContent = `${count} · ${when} 갱신`;
      }
      // 며칠째 갱신이 없으면 띠로 알린다 — 빌드가 실패하면 이전 사이트가 그대로 남아 화면만 봐서는 모르니까
      const age = MDD.dataAge(state.catalog.generated_at, Date.now());
      const stale = $('stale-badge');
      stale.hidden = !age.stale;
      stale.textContent = age.stale ? `${Math.floor(age.days)}일 전 데이터예요 · 자동 갱신을 확인해 주세요` : '';
    } else {
      $('data-info').textContent = '로컬 서버 · 아무 종목이나 검색';
    }
  }

  // 오프라인이면 마지막으로 받은 데이터를 보고 있다는 표시
  function updateOnlineBadge() {
    $('offline-badge').hidden = navigator.onLine !== false;
  }

  // 홈 화면 추가·오프라인 열람용 서비스 워커. static 모드(GitHub Pages)에서만, https 또는 localhost일 때만
  let swTimer = 0, swDone = false;
  function scheduleServiceWorker(ms) {
    clearTimeout(swTimer);
    swTimer = setTimeout(registerServiceWorker, ms);
  }
  function registerServiceWorker() {
    if (swDone) return;
    swDone = true;
    const secure = location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname);
    if (MODE !== 'static' || !('serviceWorker' in navigator) || !secure) return;
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  // 서비스 워커는 데이터를 캐시에서 먼저 주고 뒤에서 새로 받는다. 받은 것이 다르면 알려 주므로 조용히 갈아 끼운다.
  // 듣기는 시작하자마자 붙인다 — 지난 방문의 서비스 워커가 이미 이 페이지를 맡고 있어서, 첫 데이터 요청의 새로 받기가 첫 그림보다 먼저
  // 끝나 알림이 온다. 예전에는 등록(첫 그림 1초 뒤) 때 붙여서 그 알림을 놓쳤고, 오랜만에 열면 지난 데이터가 그 방문 내내 남았다(2026-12-17)
  function listenForDataUpdates() {
    if (MODE !== 'static' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (e.data && e.data.type === 'data-updated') scheduleRefresh();
    });
    try { navigator.serviceWorker.startMessages(); } catch { /* 옛 브라우저 */ }
  }

  // 새 데이터 알림은 파일마다 오므로 0.8초 모아서 한 번만. 불러오는 중이면 건너뛴다(그 불러오기가 이미 새 것을 받는다)
  // 불러오는 중이거나 첫 그림 전에 온 알림은 버리지 않고 기억했다가, 그 불러오기가 끝나면 한 번 갈아 끼운다(그 불러오기는 캐시의 옛 것을 받았을 수 있다)
  let refreshTimer = null;
  let refreshPending = false;
  let lastFetch = Date.now();
  // 탭이나 홈 화면 앱을 열어 둔 채 다른 일을 하다 돌아오면 페이지가 다시 열리지 않는다. 30분 넘게 지났으면 조용히 다시 받는다(2026-12-17)
  const STALE_TAB = 30 * 60 * 1000;
  document.addEventListener('visibilitychange', () => {
    if (MODE !== 'static' || document.visibilityState !== 'visible' || Date.now() - lastFetch < STALE_TAB) return;
    lastFetch = Date.now();
    refreshData(true);
  });
  function scheduleRefresh() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => refreshData(), 800);
  }
  // quiet: 탭으로 돌아왔을 때처럼 바뀌었는지 모르고 다시 받는 경우 — 데이터 생성 시각이 같으면 아무것도 하지 않는다
  async function refreshData(quiet = false) {
    if (MODE !== 'static') return;
    if (!state.raw || document.body.classList.contains('loading')) { if (!quiet) refreshPending = true; return; }
    refreshPending = false;
    lastFetch = Date.now();
    const my = ++state.req;
    const before = state.catalog && state.catalog.generated_at;
    try {
      cache.clear();
      await loadCatalog();
      if (quiet && state.catalog && state.catalog.generated_at === before) return;
      const { raw, fx } = await getPricesAndFx(state.raw.code);
      if (my !== state.req) return;
      updateDataInfo();
      renderWatchlist();
      state.raw = raw;
      state.fx = fx;
      state.viewsKey = '';
      render();
      setStatus('새 데이터로 갱신했어요.');
      setTimeout(() => { if (state.statusKind === 'info') setStatus(''); }, 4000);
    } catch {
      // 다음에 열 때는 새 데이터가 보인다
    }
  }

  // ---------- 화면 테마: 시스템 | 라이트 | 다크 ----------
  const THEME_KEY = 'mdd.theme';
  function themePref() {
    try { const t = localStorage.getItem(THEME_KEY); return t === 'light' || t === 'system' ? t : 'dark'; } catch { return 'dark'; }
  }
  // 속성·버튼 표시·theme-color 를 맞추고, 바뀐 경우 차트가 토큰을 다시 읽도록 다시 그린다
  function applyTheme(pref, redraw) {
    const root = document.documentElement;
    if (pref === 'dark') delete root.dataset.theme; else root.dataset.theme = pref; // 다크는 기본값(속성 없음)
    for (const b of document.querySelectorAll('#theme-toggle button')) b.setAttribute('aria-pressed', String(b.dataset.themePref === pref));
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', css('--ground') || '#0e0f12');
    if (redraw) {
      if (!RM.matches) {
        root.classList.add('theme-switching');
        clearTimeout(themeTimer);
        themeTimer = setTimeout(() => root.classList.remove('theme-switching'), 260);
      }
      recolor();
    }
  }

  // 테마가 바뀌면 CSS 변수에서 색을 읽어 캔버스에 칠한 곳만 다시 그리면 된다: 차트와 하락 달력. 나머지 DOM 은 CSS 가 알아서 바뀐다
  function recolor() {
    if (!state.raw || $('result').hidden) return;
    let views;
    try {
      views = getViews();
    } catch {
      return; // 계산이 안 되는 상태면 이미 상태 줄에 이유가 떠 있다
    }
    if (!views.krw && state.view === 'krw') state.view = 'native';
    const view = views[state.view];
    const { base, thresholds } = readSettings();
    renderChart(view, view.currency, thresholds, MDD.buyLine(view.distribution, base));
    drawCalendar();
  }
  let themeTimer = 0;
  function initTheme() {
    applyTheme(themePref(), false);
    $('theme-toggle').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      try { localStorage.setItem(THEME_KEY, b.dataset.themePref); } catch { /* 저장 못 해도 괜찮아요 */ }
      applyTheme(b.dataset.themePref, true);
    });
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', () => { if (themePref() === 'system') applyTheme('system', true); });
  }

  // 세그먼트 컨트롤의 활성 알약 — aria-pressed·크기·글꼴 로드를 감시해 위치를 맞춘다(모션은 CSS 가 RM 에 맞춰 처리)
  function initSegThumbs() {
    document.querySelectorAll('.segmented').forEach((seg) => {
      const thumb = document.createElement('span');
      thumb.className = 'seg-thumb';
      thumb.setAttribute('aria-hidden', 'true');
      seg.prepend(thumb);
      let shown = false, lastSwitch = -1e9;
      const place = (snap) => {
        const b = seg.querySelector('button[aria-pressed="true"]');
        if (!b || !b.offsetWidth || !b.offsetHeight) {
          // 활성이 없거나 아직 안 보임(hidden) — 그 자리에서 페이드 아웃, 크기 0 이면 계산 보류
          thumb.classList.remove('on');
          shown = false;
          return;
        }
        const jump = snap || !shown;
        if (jump) thumb.classList.add('snap');
        thumb.style.width = b.offsetWidth + 'px';
        thumb.style.height = b.offsetHeight + 'px';
        thumb.style.transform = `translate(${b.offsetLeft}px, ${b.offsetTop}px)`;
        if (jump) { void thumb.offsetWidth; thumb.classList.remove('snap'); }
        thumb.classList.add('on');
        shown = true;
      };
      place(true);
      requestAnimationFrame(() => requestAnimationFrame(() => thumb.classList.add('ready')));
      new MutationObserver(() => { lastSwitch = performance.now(); afterPaint(() => place(false)); }).observe(seg, { attributes: true, attributeFilter: ['aria-pressed', 'hidden'], subtree: true });
      // 활성 전환 직후의 폭 변화(글자 굵기)는 미끄러지는 중이므로 즉시 이동하지 않는다
      new ResizeObserver(() => place(performance.now() - lastSwitch > 250)).observe(seg);
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => afterPaint(() => place(true)));
    });
  }

  async function init() {
    initSegThumbs();
    initLinks();
    initTheme();
    $('watchlist').addEventListener('click', (e) => {
      const btn = e.target.closest('.watch-btn');
      if (btn) {
        e.preventDefault();
        const code = btn.closest('.watch').dataset.code;
        if (btn.dataset.act === 'pin') togglePin(code);
        else movePin(code, btn.dataset.act === 'up' ? -1 : 1);
        renderWatchlist();
        return;
      }
      const a = e.target.closest('.watch');
      if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
      if (state.watchEdit) return;
      $('q').value = '';
      filterWatchlist();
      openSheet(false);
      load(a.dataset.code);
    });
    $('search').addEventListener('submit', async (e) => {
      e.preventDefault();
      const q = $('q').value.trim();
      if (!q) return;
      // 목록에서 하나만 남았으면 그 종목을 연다
      const visible = [...$('watchlist').querySelectorAll('.watch:not([hidden])')];
      const target = findEntry(q) ? q : (MODE === 'static' && visible.length === 1 ? visible[0].dataset.code : q);
      openSheet(false);
      if (await load(target)) {
        $('q').value = '';
        filterWatchlist();
      }
    });
    $('q').addEventListener('input', filterWatchlist);
    $('menu-toggle').addEventListener('click', () => openSheet(true));
    $('sheet-close').addEventListener('click', () => openSheet(false));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && document.body.classList.contains('sheet-open')) openSheet(false);
    });

    function onDateChange() {
      state.preset = null;
      markPreset();
      updateUrl();
      rangeChanged = true;
      try { render(); } finally { rangeChanged = false; }
    }
    $('presets').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.id === 'custom-range') {
        // 휴대폰: 날짜 직접 입력 줄을 펼치거나 접는다
        const open = !document.body.classList.contains('dates-open');
        document.body.classList.toggle('dates-open', open);
        markPreset();
        if (open) $('start').focus();
        return;
      }
      document.body.classList.remove('dates-open');
      if (b.dataset.start != null) {
        // 1개월·3개월·6개월·올해: 그 시작일을 직접 입력한 것과 같다
        $('start').value = b.dataset.start;
        $('end').value = '';
        state.preset = null;
        markPreset();
      } else {
        applyPreset(Number(b.dataset.years));
      }
      updateUrl();
      rangeChanged = true;
      try { render(); } finally { rangeChanged = false; }
    });
    for (const id of ['start', 'end']) {
      $(id).addEventListener('change', onDateChange);
    }
    setupBrush();
    setupCalendar();
    setupEpisodeRows();
    setupWatchEdit();
    $('adjusted').addEventListener('change', () => {
      updateUrl();
      render();
    });
    $('base').addEventListener('input', () => {
      state.baseTouched = true;
      render();
    });
    for (const id of ['t1', 't2', 't3']) $(id).addEventListener('input', () => { saveLevels(); render(); });
    for (const id of ['cost', 'qty']) $(id).addEventListener('input', () => { saveCost(); render(); });
    $('currency').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || b.disabled) return;
      state.view = b.dataset.view;
      render();
    });
    $('chart-mode').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      state.chartMode = b.dataset.mode === 'price' || b.dataset.mode === 'overlay' ? b.dataset.mode : 'dd';
      try { localStorage.setItem('mdd.chartMode', state.chartMode); } catch { /* 저장 못 해도 괜찮아요 */ }
      render();
    });
    $('compare-select').addEventListener('change', (e) => loadCompare(e.target.value));
    $('compare-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); loadCompare(e.target.value); }
    });
    $('share-link').addEventListener('click', copyShareLink);
    $('plan-link').addEventListener('click', copyPlanLink);
    $('levels-panel').addEventListener('click', copyLevelPrice);
    loadLadderInputs();
    for (const id of ['ladder-budget', 'ladder-s0', 'ladder-s1', 'ladder-s2', 'ladder-s3']) {
      $(id).addEventListener('input', () => {
        if (id === 'ladder-budget') ladderState.budgetTouched = true;
        saveLadderInputs();
        render();
      });
    }
    $('episodes-more').addEventListener('click', () => {
      state.showAllEpisodes = !state.showAllEpisodes;
      render();
    });
    initTabbar();
    initFolds();
    initHelp();
    $('ladder-more').addEventListener('click', () => {
      state.showAllLadder = !state.showAllLadder;
      render();
    });
    $('sim-more').addEventListener('click', () => {
      state.showAllSim = !state.showAllSim;
      render();
    });
    $('yearly-more').addEventListener('click', () => {
      state.showAllYears = !state.showAllYears;
      render();
    });
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => recolor());
    window.addEventListener('resize', updateScrollHints);
    for (const wrap of document.querySelectorAll('.table-wrap')) wrap.addEventListener('scroll', updateScrollHints, { passive: true });

    const p = new URLSearchParams(location.search);
    $('start').value = p.get('start') || '';
    $('end').value = p.get('end') || '';
    $('adjusted').checked = p.get('adjusted') === '1';
    const plan = MDD.parsePlan(p.get('plan'));
    if (plan) applyPlan(plan);
    state.preset = $('start').value || $('end').value ? null : 0;
    if (state.preset == null) document.body.classList.add('dates-open');
    markPreset();

    await start(p);
  }

  // 종목 목록을 받은 뒤의 첫 화면. 목록을 못 받으면 "다시 시도" 로 여기부터만 다시 한다
  async function start(p) {
    setStatus('');
    skelBegin();
    try {
      await loadCatalog();
    } catch (err) {
      skelClear(true);
      document.body.classList.remove('pre');
      $('watchlist').replaceChildren();
      $('name').textContent = 'MDD 분석기';
      setStatus(err.message, 'error', err.retryable ? () => start(p) : null);
      return;
    }
    await skelHold(); // 사이드바 스켈레톤도 보였다면 최소 시간 유지
    await fontsSettled(); // 사이드바(데이터 기준 줄·종목 목록)도 글꼴이 온 뒤에 한 번만 그린다 — 시스템 글꼴로 그렸다 바꾸면 글자 폭이 달라 밀린다(데스크톱 CLS)
    updateDataInfo();
    renderWatchlist();
    await loadCompare(p.get('compare'));
    const list = entries();
    load(p.get('q') || (list.length ? list[0].code : 'QQQ'));
  }

  window.addEventListener('online', updateOnlineBadge);
  window.addEventListener('offline', updateOnlineBadge);

  // 예외 경계: 입력·클릭 처리나 그리기에서 잡히지 않은 오류가 나면 화면이 조용히 멈추는 대신 상태 줄에 보인다.
  // 자세한 내용은 브라우저 콘솔에 그대로 남는다. 이미 오류가 떠 있으면(불러오기 실패 등) 덮어쓰지 않는다
  function reportError(err) {
    const msg = err && err.message ? err.message : String(err || '알 수 없는 오류');
    if (/ResizeObserver loop/.test(msg)) return; // 브라우저 잡음
    if (state.statusKind === 'error') return;
    setStatus(`문제가 생겼어요: ${msg}`, 'error');
  }
  window.addEventListener('error', (e) => { if (e.error || e.message) reportError(e.error || e.message); });
  window.addEventListener('unhandledrejection', (e) => reportError(e.reason));
  updateOnlineBadge();
  listenForDataUpdates(); // 첫 데이터 요청보다 먼저 — 그 요청의 새 데이터 알림을 놓치지 않게
  scheduleServiceWorker(6000); // 첫 공개 뒤(load 에서 1초) 또는 늦어도 6초 뒤 — 사전 캐시가 첫 그림(LCP)과 대역폭을 다투지 않게(3차 폰 성능)
  document.body.classList.add('sheet-parked'); // 폰: 닫힌 종목 시트는 레이아웃에서 뺀다(style.css 의 content-visibility). openSheet 가 푼다
  init();
})();
