// 헤드리스 스모크 테스트: 만든 사이트를 실제 Chrome 으로 열어 콘솔 오류 0 · 차트 렌더 · 비교 · 프리셋 · 차트 모드 · 테마 전환 · 둘째 종목 로드를 확인한다.
// 실행(다른 터미널에서 서버를 띄운 뒤):  python -m http.server 8010 -d site   →   node tests/smoke.mjs http://127.0.0.1:8010/
// 배포 워크플로(deploy.yml)는 데이터를 만든 뒤 이 테스트를 돌리고, 실패하면 배포하지 않는다. Chrome 경로는 CHROME_PATH 로 바꿀 수 있다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execSync } from 'node:child_process';

const BASE = (process.argv[2] || 'http://127.0.0.1:8010/').replace(/\/?$/, '/');
const PORT = 9400 + Math.floor(Math.random() * 100);

function findChrome() {
  const env = process.env.CHROME_PATH;
  if (env && fs.existsSync(env)) return env;
  const fixed = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    `${process.env.LOCALAPPDATA || ''}/Google/Chrome/Application/chrome.exe`,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  for (const p of fixed) if (p && fs.existsSync(p)) return p;
  for (const name of ['google-chrome', 'google-chrome-stable', 'chromium-browser', 'chromium']) {
    try {
      const p = execSync(`which ${name}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
      if (p) return p;
    } catch { /* 다음 이름 */ }
  }
  return null;
}

const exe = findChrome();
if (!exe) {
  console.error('Chrome 을 찾지 못했어요. CHROME_PATH 환경변수로 알려 주세요.');
  process.exit(1);
}
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'mdd-smoke-'));
const flags = ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`, '--window-size=1280,900', '--no-first-run', '--disable-gpu', '--disable-dev-shm-usage', '--disable-extensions', '--disable-background-networking'];
if (process.env.CI) flags.push('--no-sandbox');
const chrome = spawn(exe, [...flags, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
let chromeErr = '';
chrome.stderr.on('data', (d) => { chromeErr = (chromeErr + d.toString()).slice(-1500); });
chrome.on('exit', (code) => { chromeErr += `
(Chrome 이 끝났어요: code=${code})`; });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let tabs = null;
for (let i = 0; i < 120 && !tabs; i++) {
  try { tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); } catch { await sleep(300); }
}
if (!tabs) { console.error(`Chrome 디버그 포트가 36초 안에 열리지 않았어요. (${exe})
${chromeErr}`); chrome.kill(); process.exit(1); }
const page = tabs.find((x) => x.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = {};
const errors = [];
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pending[d.id]) { pending[d.id](d.result); delete pending[d.id]; }
  if (d.method === 'Runtime.exceptionThrown') errors.push((d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text || '예외').slice(0, 160));
  if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') errors.push(d.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 160));
};
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) return undefined; // 페이지 전환 중이면 document 가 아직 없을 수 있다. 오류 여부는 각 체크가 판단한다
  return r.result?.value;
};
const waitFor = async (expr, ms) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if ((await ev(expr)) === true) return true; await sleep(250); }
  return false;
};
const checks = [];
const check = (name, ok, detail = '') => { checks.push(ok); console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`); };
const LOADED = `!document.getElementById('result').hidden && !document.body.classList.contains('loading') && document.getElementById('name').textContent !== '불러오는 중'`;

try {
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  await send('Runtime.enable');
  await send('Page.enable');

  const index = await (await fetch(`${BASE}data/index.json`)).json();
  const codes = index.tickers.map((t) => t.code);
  const first = codes[0];
  const second = codes[1] || '';
  // 3차 폰 성능: index.html 머리 스크립트가 처음 방문에 미리 받는 기본 종목·환율 파일이 목록 첫 종목과 같은지(어긋나면 미리받기가 헛돈다)
  const html = await (await fetch(BASE)).text();
  const appJs = await (await fetch(`${BASE}app.js`)).text();
  const showBrief = /const SHOW_BRIEF = true/.test(appJs); // 카드 스위치(2026-12-09 부터 꺼 둠)
  const pre = html.match(/files=\['([^']+)','([^']+)'(?:,'([^']+)')?\]/);
  const t0 = index.tickers[0];
  check('미리받기 기본 = 목록 첫 종목', !!pre && pre[1] === t0.file && pre[2] === ((index.fx || {})[t0.currency] || '') && (showBrief ? pre[3] === `brief/${t0.file}` : pre[3] === undefined), pre ? `${pre[1]} · ${pre[2]} · ${pre[3]}` : '머리 스크립트에 기본 파일 없음');
  check('종목 목록', codes.length > 0, `${codes.length}개`);

  await send('Page.navigate', { url: `${BASE}?q=${encodeURIComponent(first)}${second ? `&compare=${encodeURIComponent(second)}` : ''}` });
  check(`첫 종목 로드(${first})`, await waitFor(LOADED, 25000));
  // AI 브리핑 카드: 브리핑 파일에 문장이나 일정이 있고 날짜가 가격 마지막 날과 같을 때만 보인다(느린 첫 로드로 미뤘으면 data-deferred).
  // 카드 글꼴은 시스템 글꼴, 첫 로드의 레이아웃 이동 합은 0.01 이하
  const bf = await fetch(`${BASE}data/brief/${t0.file}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const lastISO = new Date(t0.last * 86400000).toISOString().slice(0, 10);
  const want = showBrief && !!bf && bf.date === lastISO && ((bf.sentences || []).length > 0 || (bf.events || []).length > 0);
  const card = await ev(`(() => { const b = document.getElementById('brief'); return { shown: !b.hidden, deferred: b.dataset.deferred === '1', font: getComputedStyle(b).fontFamily, links: [...b.querySelectorAll('a')].every((a) => a.protocol === 'https:' && a.rel.includes('noopener')) }; })()`);
  check('브리핑 카드 보임/숨김', !!card && card.links && (card.shown ? want : !want || card.deferred), JSON.stringify({ want, ...(card || {}) }));
  check('브리핑 카드 글꼴 = 시스템 글꼴', !!card && /^system-ui/.test(card.font), card && card.font);
  const cls = await ev(`new Promise((r) => { let s = 0; try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) s += e.value; }).observe({ type: 'layout-shift', buffered: true }); } catch {} setTimeout(() => r(Math.round(s * 10000) / 10000), 300); })`);
  check('첫 로드 레이아웃 이동 합 ≤ 0.01', typeof cls === 'number' && cls <= 0.01, String(cls));
  // 3차 폰 성능: 첫 그림을 드러낸 때 결론 줄의 글꼴 조각이 이미 로드돼 있어야 한다(fontsSettled). 글꼴 CSS 가 막힌 환경이면 거짓이 될 수 있다
  check('결론 줄 글꼴 로드 뒤 공개', (await ev(`document.fonts.check('500 16px "Noto Sans KR"', document.getElementById('verdict-text').textContent) && document.fonts.check('400 16px "Geist"', '0123456789%')`)) === true);
  // 글꼴은 같은 origin 의 부분집합 2파일(scripts/build_fonts.py)에서 온다 — Google Fonts 요청이 없어야 한다
  const fontSrc = await ev(`JSON.stringify(performance.getEntriesByType('resource').map((e) => e.name).filter((n) => /\.woff2|fonts\.g/.test(n)).map((n) => n.split('/').pop().slice(0, 24)))`);
  check('글꼴 자체 호스팅 2파일 · 외부 글꼴 요청 없음', /NotoSansKR-sub/.test(fontSrc) && /Geist-sub/.test(fontSrc) && !/fonts\.g/.test(fontSrc), fontSrc);
  // Chart.js 는 첫 그림 뒤에 따로 온다(3차 6단계) — 결론이 보인 뒤 몇 초 안에 차트가 그려지면 된다
  check('차트 렌더', await waitFor(`!!window.Chart && !!Chart.getChart('chart') && Chart.getChart('chart').data.datasets.reduce((n, d) => n + d.data.length, 0) > 10`, 10000));
  if (second) check(`비교 종목(${second})`, await waitFor(`document.getElementById('dist').classList.contains('cmp') || document.getElementById('compare-note').textContent.length > 0`, 10000));

  await ev(`document.querySelector('#presets button[data-years="5"]').click()`);
  check('프리셋 5년', await waitFor(`document.getElementById('start').value !== '' && document.querySelector('#presets button[data-years="5"]').getAttribute('aria-pressed') === 'true' && !document.getElementById('result').hidden`, 5000));

  // 2차 디자인("한 색 장부"): 기간 칩에 수익률, 히어로의 등락 한 쌍·낙폭 자, 폰 미니 히어로 단추, 차트의 끝값 칩 여백
  const d2 = await ev(`(() => {
    const periods = [...document.querySelectorAll('#presets .period')];
    const rets = periods.filter((b) => b.querySelector('.period-ret') && b.querySelector('.period-ret').textContent.trim().length > 1);
    const ch = Chart.getChart('chart');
    return {
      periods: periods.length, rets: rets.length,
      pair: document.getElementById('hero-pair').textContent.trim().length > 0,
      ruler: !!document.querySelector('#ruler .ruler-now') && document.querySelectorAll('#ruler .ruler-line').length === 1,
      mini: !!document.getElementById('phonebar-mini'),
      pad: ch.options.layout.padding.right >= 40,
      twoParts: ch.data.datasets.length >= 2 && ch.data.datasets[0].hideInLegend === true,
    };
  })()`);
  check('기간 칩 8개 + 수익률', d2.periods >= 9 && d2.rets >= 6, `${d2.periods}칩, 수익률 ${d2.rets}개`);
  check('히어로 등락 한 쌍·낙폭 자·미니 히어로', d2.pair && d2.ruler && d2.mini, JSON.stringify({ pair: d2.pair, ruler: d2.ruler, mini: d2.mini }));
  check('차트 과거/지금 두 구간 + 끝값 칩 여백', d2.twoParts && d2.pad, JSON.stringify({ twoParts: d2.twoParts, pad: d2.pad }));

  // 3차 디자인("결론 먼저, 얼굴 하나"): 결론 줄, 용어 한 줄(.lede) 4개 이상, 아이콘 링크 2개, 마크의 "지금" 점, 접기 단추 4개, tr 에 aria-expanded 없음, 행 펼침 단추
  const d3 = await ev(`(() => {
    const v = document.getElementById('verdict-text');
    return {
      verdict: !!v && v.textContent.trim().length > 5,
      lede: document.querySelectorAll('.lede').length,
      icons: document.querySelectorAll('link[rel="icon"]').length,
      mark: document.querySelectorAll('svg.mark .mark-now').length,
      folds: document.querySelectorAll('[data-fold] .fold').length,
      trAria: document.querySelectorAll('tr[aria-expanded]').length,
      rowToggles: document.querySelectorAll('.row-toggle').length,
    };
  })()`);
  check('결론 줄 · 용어 한 줄 4개 · 아이콘 링크 2개 · 마크 점', !!d3 && d3.verdict && d3.lede >= 4 && d3.icons >= 2 && d3.mark >= 2, JSON.stringify(d3));
  check('접기 단추 4개 · tr 에 aria-expanded 없음 · 행 펼침 단추', !!d3 && d3.folds === 4 && d3.trAria === 0 && d3.rowToggles > 0, JSON.stringify(d3));
  check('파비콘 SVG 응답', (await ev(`fetch('icons/icon.svg', { cache: 'no-store' }).then((r) => r.ok && r.headers.get('content-type').includes('svg'))`)) === true);

  for (const mode of ['price', 'overlay', 'dd']) {
    await ev(`document.querySelector('#chart-mode button[data-mode="${mode}"]').click()`);
    await sleep(350);
  }
  check('차트 모드 전환', (await ev(`document.getElementById('chart-title').textContent`)) === '고점 대비 하락률');

  const before = await ev(`Chart.getChart('chart').data.datasets[0].borderColor`);
  await ev(`document.querySelector('#theme-toggle button[data-theme-pref="light"]').click()`);
  await sleep(500);
  const after = await ev(`Chart.getChart('chart').data.datasets[0].borderColor`);
  check('테마 전환', (await ev(`document.documentElement.dataset.theme`)) === 'light' && before !== after, `${before} → ${after}`);

  if (second) {
    await send('Page.navigate', { url: `${BASE}?q=${encodeURIComponent(second)}` });
    check(`둘째 종목 로드(${second})`, await waitFor(LOADED, 25000));
  }
  check('상태 줄에 오류 없음', (await ev(`!document.getElementById('status').classList.contains('error')`)) === true);
  check('콘솔 오류 0', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (err) {
  check('실행', false, err && err.message);
} finally {
  try { ws.close(); } catch { /* 이미 닫힘 */ }
  chrome.kill();
  await sleep(300);
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch { /* 임시 폴더는 OS 가 치운다 */ }
}
const ok = checks.every(Boolean);
console.log(ok ? '스모크 테스트 통과' : '스모크 테스트 실패');
process.exit(ok ? 0 : 1);
