// 색 비율 측정: 사이트를 Chrome 으로 열어 캡처하고, 그 그림에서 유채색 픽셀 비율을 센다 (디자인 규칙 "색은 데이터에만" 점검용).
// 실행(서버를 띄운 뒤):  node tests/color_ratio.mjs http://127.0.0.1:8010/?q=QQQ [출력.png] [폭 높이]
// 유채색 = max(r,g,b) − min(r,g,b) > 60 (옅은 면·번짐은 빼고 선·면·글자색만 세도록). 청록·빨강·파랑·주황은 색상각으로 나눈다.
// 목표: 데스크톱 첫 화면 유채색 5% 이하. faint 는 문턱 28 로 센 값(참고용).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execSync } from 'node:child_process';

const [U, OUT, W = '1280', H = '900'] = process.argv.slice(2);
if (!U) { console.error('사용법: node tests/color_ratio.mjs <URL> [출력.png] [폭 높이]'); process.exit(2); }
const PORT = 9500 + Math.floor(Math.random() * 100);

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
    try { const p = execSync(`which ${name}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); if (p) return p; } catch { /* 다음 */ }
  }
  return null;
}
const exe = findChrome();
if (!exe) { console.error('Chrome 을 찾지 못했어요. CHROME_PATH 환경변수로 알려 주세요.'); process.exit(1); }
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'mdd-color-'));
const flags = ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`, `--window-size=${W},${H}`, '--no-first-run', '--disable-gpu', '--disable-dev-shm-usage', '--disable-extensions', '--disable-lcd-text']; // lcd-text 끄기: 글자 가장자리의 색 번짐이 유채색으로 세지지 않게
if (process.env.CI) flags.push('--no-sandbox');
const chrome = spawn(exe, [...flags, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let tabs = null;
for (let i = 0; i < 120 && !tabs; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); } catch { await sleep(300); } }
if (!tabs) { console.error('Chrome 디버그 포트가 열리지 않았어요.'); chrome.kill(); process.exit(1); }
const page = tabs.find((x) => x.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pending = {};
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending[d.id]) { pending[d.id](d.result); delete pending[d.id]; } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); return r.exceptionDetails ? undefined : r.result?.value; };

let code = 0;
try {
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: U });
  const LOADED = `!document.getElementById('result').hidden && !document.body.classList.contains('loading') && document.getElementById('name').textContent !== '불러오는 중'`;
  for (let i = 0; i < 100; i++) { if ((await ev(LOADED)) === true) break; await sleep(250); }
  await sleep(1800); // 카운트업·차트 등장이 끝나기를 기다린다
  await ev('window.scrollTo(0, 0)');
  const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: +W, height: +H, scale: 1 } });
  if (OUT) fs.writeFileSync(OUT, Buffer.from(shot.data, 'base64'));
  const stats = await ev(`(async () => {
    const img = new Image(); img.src = 'data:image/png;base64,${shot.data}'; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data; const n = d.length / 4;
    let chroma = 0, faint = 0, teal = 0, red = 0, blue = 0, orange = 0;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], gg = d[i + 1], b = d[i + 2]; const mx = Math.max(r, gg, b), mn = Math.min(r, gg, b); const s = mx - mn;
      if (s > 28) faint++;
      if (s <= 60) continue; chroma++;
      let h; if (mx === r) h = ((gg - b) / s + 6) % 6; else if (mx === gg) h = (b - r) / s + 2; else h = (r - gg) / s + 4; h *= 60;
      if (h >= 150 && h < 200) teal++; else if (h < 15 || h >= 345) red++; else if (h >= 200 && h < 260) blue++; else if (h >= 15 && h < 50) orange++;
    }
    const p = (x) => (100 * x / n).toFixed(2) + '%';
    return { size: c.width + 'x' + c.height, chroma: p(chroma), teal: p(teal), red: p(red), blue: p(blue), orange: p(orange), faint: p(faint) };
  })()`);
  console.log(JSON.stringify(stats));
} catch (err) {
  console.error('실패:', err && err.message); code = 1;
} finally {
  try { ws.close(); } catch { /* 이미 닫힘 */ }
  chrome.kill(); await sleep(300);
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch { /* OS 가 치운다 */ }
}
process.exit(code);
