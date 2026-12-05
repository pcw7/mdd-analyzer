#!/usr/bin/env node
/*
 * 매수 기준 진입 알림.
 *
 * 배포 때 만든 site/data와 이전 배포의 index.json을 비교해, 종목이 기준1~3이나 저점매수 구간 아래로
 * '새로' 내려온 경우만 골라 텔레그램으로 보낸다. 계산은 사이트와 같은 mdd.js를 쓴다.
 *
 *   node scripts/alerts.js --prev <이전 index.json 경로 또는 URL> [--data site/data] [--site <사이트 주소>]
 *
 * 환경변수 TELEGRAM_BOT_TOKEN · TELEGRAM_CHAT_ID 가 둘 다 있을 때만 실제로 보내고, 없으면 메시지를 출력만 한다.
 * 이전 index.json을 못 읽으면(첫 배포 등) 비교할 기준이 없으므로 아무것도 보내지 않는다.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MDD = require(path.join(__dirname, '..', 'site', 'mdd.js'));
const FMT = require(path.join(__dirname, '..', 'site', 'format.js'));

// 사이트의 기본값과 같게 둔다 (index.html의 기준1~3, app.js의 회복률 기준)
const DEFAULT_LEVELS = [
  { name: '기준1', level: -0.15 },
  { name: '기준2', level: -0.20 },
  { name: '기준3', level: -0.35 },
];
const LOW_BASE_TYPES = new Set(['ETF', 'INDEX', 'MUTUALFUND']);

// 종목의 알림 기준 목록: 기준1~3 + 저점매수 구간(회복률이 기준을 처음 넘는 구간).
// custom 은 tickers.json 의 종목별 기준(%, 숫자 3개)으로 index.json 을 거쳐 온다. 없으면 사이트 기본값
function levelsFor(type, distribution, custom) {
  const base = LOW_BASE_TYPES.has(type) ? 0.8 : 0.9;
  const buy = MDD.buyLine(distribution, base);
  const ok = Array.isArray(custom) && custom.length === 3 && custom.every((v) => Number.isFinite(v));
  const levels = ok ? custom.map((v, i) => ({ name: `기준${i + 1}`, level: -Math.abs(v) / 100 })) : DEFAULT_LEVELS.slice();
  if (buy) levels.push({ name: '저점매수', level: buy.level / 100 });
  return levels;
}

// 이전 하락률(prevDd)에서는 기준 위에 있었는데 지금(curDd)은 기준 아래로 내려온 것만 고른다.
// recentDd(어제까지의 최근 거래일 하락률)를 주면 기준선 바로 위에서 오르내리는 경우는 뺀다: 이전 배포 값이 기준보다
// band(0.5%p) 이상 위였거나, 최근 lookback 거래일 안에 그만큼 위에 있었던 적이 있어야 '새로' 내려온 것으로 본다
function crossings(prevDd, curDd, levels, recentDd = null, { band = 0.005, lookback = 10 } = {}) {
  if (prevDd == null || curDd == null || !Number.isFinite(prevDd) || !Number.isFinite(curDd)) return [];
  const recent = recentDd ? recentDd.slice(-lookback) : null;
  return levels.filter((l) => prevDd > l.level + MDD.EPS && curDd <= l.level + MDD.EPS
    && (!recent || prevDd > l.level + band || recent.some((v) => v > l.level + band)));
}

// 알림 종류(환경변수 ALERT_TYPES, 쉼표로): entry(기준 진입, 기본) · recovery(기준 위로 복귀) · ath(5% 넘게 빠졌다가 신고점) ·
// weekly(한국시간 화요일 첫 실행에 전 종목 요약)
function alertTypes(env) {
  const raw = (env && env.ALERT_TYPES) || 'entry';
  return new Set(raw.split(',').map((s) => s.trim()).filter(Boolean));
}

// 이전 배포에서는 기준 아래였는데 지금은 기준보다 band(0.5%p) 만큼 위로 올라온 것
function recoveries(prevDd, curDd, levels, { band = 0.005 } = {}) {
  if (prevDd == null || curDd == null || !Number.isFinite(prevDd) || !Number.isFinite(curDd)) return [];
  return levels.filter((l) => prevDd <= l.level + MDD.EPS && curDd > l.level + band);
}

// minDepth 넘게 빠져 있다가 신고점을 다시 쓴 날
function newHigh(prevDd, curDd, minDepth = -0.05) {
  return prevDd != null && curDd != null && prevDd <= minDepth + MDD.EPS && curDd >= -MDD.EPS;
}

// 주간 요약은 한국시간 화요일(월요일엔 실행이 없다)의 첫 실행에만. 이전 배포가 같은 날이면 두 번째 실행이라 보내지 않는다
function weeklyDue(generatedAt, prevGeneratedAt) {
  const kst = (iso) => {
    const t = Date.parse(iso || '');
    return Number.isFinite(t) ? new Date(t + 9 * 3600e3) : null;
  };
  const now = kst(generatedAt);
  if (!now || now.getUTCDay() !== 2) return false;
  const prev = kst(prevGeneratedAt);
  return !prev || prev.toISOString().slice(0, 10) !== now.toISOString().slice(0, 10);
}

// 주간 요약 한 줄의 상태: 저점매수 구간 → 가장 깊은 기준N 아래 → (없음)
function statusOf(dd, levels) {
  const reached = levels.filter((l) => dd <= l.level + MDD.EPS);
  if (reached.some((l) => l.name === '저점매수')) return '저점매수 구간';
  const deepest = reached.filter((l) => l.name.startsWith('기준')).pop();
  return deepest ? `${deepest.name} 아래` : '';
}

// 보낼 글. items: [{ label, code, cur, level: {name, level}, price, lastClose, dd }]
// warnings: [{ code, label, text }] 빌드가 찾은 데이터 품질 경고 중 이번에 새로 생긴 것
// recovered: [{ code, label, cur, level, lastClose, dd }], highs: [{ code, label, cur, lastClose }], weekly: [{ code, label, dd, status }]
function formatMessage(items, { date, site, warnings = [], recovered = [], highs = [], weekly = [] } = {}) {
  if (!items.length && !warnings.length && !recovered.length && !highs.length && !weekly.length) return '';
  const lines = [`📉 MDD 분석기 알림${date ? ` (${date})` : ''}`];
  const name = (it) => (it.label && it.label !== it.code ? `${it.label}(${it.code})` : it.code);
  for (const it of items) {
    lines.push(
      `• ${name(it)}가 ${it.level.name}(${FMT.pct(it.level.level, 0)}) 아래로 내려왔어요. `
      + `기준가 ${FMT.money(it.price, it.cur)} · 현재 ${FMT.money(it.lastClose, it.cur)} (${FMT.pct(it.dd)})`,
    );
  }
  if (site && items.length) lines.push(`${site}?q=${encodeURIComponent(items[0].code)}`);
  if (recovered.length) {
    lines.push('📈 기준 위로 돌아왔어요');
    for (const it of recovered) lines.push(`• ${name(it)}가 ${it.level.name}(${FMT.pct(it.level.level, 0)}) 위로 올라왔어요. 현재 ${FMT.money(it.lastClose, it.cur)} (${FMT.pct(it.dd)})`);
  }
  if (highs.length) {
    lines.push('🏔 신고점');
    for (const it of highs) lines.push(`• ${name(it)} ${FMT.money(it.lastClose, it.cur)} — 5% 넘게 빠졌다가 최고가를 다시 썼어요`);
  }
  if (weekly.length) {
    lines.push('🗓 주간 요약 (고점 대비)');
    for (const it of weekly) lines.push(`• ${name(it)} ${FMT.pct(it.dd)}${it.status ? ` · ${it.status}` : ''}`);
    if (site) lines.push(site);
  }
  if (warnings.length) {
    lines.push('⚠ 데이터 점검');
    for (const w of warnings) {
      const who = w.label && w.label !== w.code ? `${w.label}(${w.code})` : w.code;
      lines.push(`• ${who}: ${w.text}`);
    }
  }
  return lines.join('\n');
}

// 새 데이터와 이전 index.json을 비교해 알림 항목을 만든다
function findAlerts(dataDir, prevIndex, types = new Set(['entry'])) {
  const index = JSON.parse(fs.readFileSync(path.join(dataDir, 'index.json'), 'utf8'));
  const prevByCode = new Map((prevIndex?.tickers || []).map((t) => [t.code, t]));
  const items = [];
  const warnings = [];
  const recovered = [];
  const highs = [];
  const weekly = [];
  const weeklyOn = types.has('weekly') && weeklyDue(index.generated_at, prevIndex?.generated_at);
  for (const t of index.tickers) {
    const prev = prevByCode.get(t.code);
    if (!prev) continue;
    // 품질 경고는 이전 배포에 없던 문장만 보낸다 (같은 공백을 매일 되풀이하지 않게)
    const seen = new Set(prev.warnings || []);
    for (const text of t.warnings || []) if (!seen.has(text)) warnings.push({ code: t.code, label: t.label, text });
    const p = JSON.parse(fs.readFileSync(path.join(dataDir, t.file), 'utf8'));
    const r = MDD.analyze(p.d, p.close);
    const s = r.summary;
    const levels = levelsFor(p.type, r.distribution, t.levels);
    const base = { code: t.code, label: t.label, cur: p.currency, lastClose: s.last_close, dd: s.current_dd };
    if (types.has('entry')) {
      for (const level of crossings(prev.dd, s.current_dd, levels, r.series.dd.slice(0, -1))) {
        items.push({ ...base, level, price: s.ath * (1 + level.level) });
      }
    }
    if (types.has('recovery')) for (const level of recoveries(prev.dd, s.current_dd, levels)) recovered.push({ ...base, level });
    if (types.has('ath') && newHigh(prev.dd, s.current_dd)) highs.push(base);
    if (weeklyOn) weekly.push({ ...base, status: statusOf(s.current_dd, levels) });
  }
  return { items, warnings, recovered, highs, weekly, generatedAt: index.generated_at };
}

async function readPrev(src) {
  try {
    if (/^https?:\/\//.test(src)) {
      const res = await fetch(src, { headers: { 'cache-control': 'no-cache' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    }
    return JSON.parse(fs.readFileSync(src, 'utf8'));
  } catch (err) {
    console.log(`이전 index.json을 읽지 못해 알림을 건너뜁니다: ${err.message}`);
    return null;
  }
}

const TG_MAX = 4096; // 텔레그램 메시지 한 통의 글자 상한

// 긴 메시지는 줄 단위로 나눈다. 한 줄이 상한보다 길면 그 줄을 상한 크기로 쪼갠다 (잘라 버리지 않는다)
function chunkMessage(text, max = TG_MAX) {
  const out = [];
  let cur = '';
  for (const line of String(text).split('\n')) {
    const pieces = line.length > max ? line.match(new RegExp(`.{1,${max}}`, 'gs')) : [line];
    for (const piece of pieces) {
      if (cur && cur.length + 1 + piece.length > max) {
        out.push(cur);
        cur = piece;
      } else {
        cur = cur ? `${cur}\n${piece}` : piece;
      }
    }
  }
  if (cur) out.push(cur);
  return out;
}

// 전송: 10초 타임아웃, 실패하면 3·6초 뒤 두 번 더(4xx 는 다시 보내도 같으니 바로 멈춤, 429 는 재시도).
// 오류 문구에 토큰이 섞이지 않게 가린다. 테스트에서는 fetchImpl·sleep 을 바꿔 끼운다
async function sendTelegram(text, { fetchImpl = fetch, retries = 2, timeoutMs = 10000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat) {
    console.log('(TELEGRAM_BOT_TOKEN·TELEGRAM_CHAT_ID가 없어 보내지 않았어요)');
    return false;
  }
  const mask = (s) => String(s).split(token).join('***');
  for (const part of chunkMessage(text)) {
    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chat_id: chat, text: part, disable_web_page_preview: true }),
          signal: ctrl.signal,
        });
        if (res.ok) { lastErr = null; break; }
        lastErr = new Error(`HTTP ${res.status} ${mask((await res.text()).slice(0, 200))}`);
        if (res.status >= 400 && res.status < 500 && res.status !== 429) break;
      } catch (err) {
        lastErr = new Error(mask(err && err.name === 'AbortError' ? `${timeoutMs / 1000}초 안에 응답이 없었어요` : (err && err.message) || err));
      } finally {
        clearTimeout(timer);
      }
      if (attempt < retries) {
        console.log(`텔레그램 전송 실패(${lastErr.message}) → ${attempt + 1}번째 재시도`);
        await sleep(3000 * (attempt + 1));
      }
    }
    if (lastErr) throw new Error(`텔레그램 전송 실패: ${lastErr.message}`);
  }
  return true;
}

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

async function main() {
  const dataDir = arg('--data', path.join(__dirname, '..', 'site', 'data'));
  const prevSrc = arg('--prev', null);
  const site = arg('--site', '');
  if (!prevSrc) {
    console.log('--prev <이전 index.json 경로 또는 URL> 이 필요해요.');
    return 2;
  }
  const prev = await readPrev(prevSrc);
  if (!prev) return 0;
  const types = alertTypes(process.env);
  const { items, warnings, recovered, highs, weekly, generatedAt } = findAlerts(dataDir, prev, types);
  const date = generatedAt ? generatedAt.slice(5, 10).replace('-', '.') : '';
  const text = formatMessage(items, { date, site, warnings, recovered, highs, weekly });
  if (!text) {
    console.log(`보낼 것이 없어요 (알림 종류: ${[...types].join(', ')}).`);
    return 0;
  }
  console.log(text);
  await sendTelegram(text);
  return 0;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (err) => { console.error(err); process.exit(1); });
}

module.exports = { DEFAULT_LEVELS, levelsFor, crossings, formatMessage, findAlerts, chunkMessage, sendTelegram, alertTypes, recoveries, newHigh, weeklyDue, statusOf };
