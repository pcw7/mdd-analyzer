#!/usr/bin/env node
/*
 * AI 브리핑 1단계: 가격 사실(facts)만으로 만드는 템플릿 브리핑.
 *
 * 종목마다 오늘의 큰 움직임 · 신고점 · 1년 최저가 같은 '사실'을 계산해 정해진 문장에 끼워 넣는다.
 * 문장 속 숫자는 모두 {id} 자리표시자이고, 채울 때 사실 값으로만 바뀐다. 하락률 · 매수 기준은 사이트 판정 줄의 몫이라 다루지 않는다.
 *
 * 2단계: LLM 이 켜져 있으면(키가 있고 BRIEF_LLM 이 off 가 아님) 지난 배포의 브리핑을 받아, 사실 지문(facts_hash)이 같은
 * LLM 문장은 다시 부르지 않고 그대로 쓴다. 날짜가 아니라 지문으로 판정해서, 7시 실행이 지난 데이터로 만든 문장이 10시 갱신 뒤에 남지 않는다.
 *
 * 4단계: 저장소의 calendar/<해>.json(연준 금리 결정 · 미국 소비자물가 · 한국은행 기준금리, 한국 날짜)에서 오늘부터 7일 안의 일정을
 * 모든 종목 브리핑의 events 에 붙인다. 일정만 있는 날은 화면 카드에 일정 줄만 뜬다. 12월에 다음 해 파일이 없으면 경고한다.
 *
 *   node scripts/brief.js [--data site/data] [--out <data>/brief]
 *   내 PC: node --env-file-if-exists=.env scripts/brief.js
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MDD = require(path.join(__dirname, '..', 'site', 'mdd.js'));
const FMT = require(path.join(__dirname, '..', 'site', 'format.js'));

const MOVE_SIGMA = 2;      // 오늘 수익률이 평소 변동폭의 몇 배 이상이면 큰 움직임
const MIN_RETURNS = 60;    // 평소 변동폭을 재려면 필요한 이전 수익률 수
const SIGMA_WINDOW = 252;  // 약 1년 거래일
const SITE_URL = 'https://pcw7.github.io/mdd-analyzer/';
const LIVE_TIMEOUT = 10000;

// 빈 문자열은 없는 것과 같다(.env 의 KEY=)
function envOf(name, env = process.env) {
  const v = env[name];
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

// LLM 을 쓸 수 있나: 키가 있고 BRIEF_LLM 이 off 가 아닐 때. 무료 모델만 쓴다(7단계)
function llmEnabled(env = process.env) {
  return !!envOf('OPENROUTER_API_KEY', env) && (envOf('BRIEF_LLM', env) || '').toLowerCase() !== 'off';
}

// 재사용은 LLM 문장만(템플릿은 공짜라 매번 새로). 사실 지문이 같고 지난 배포가 LLM 문장(ok)일 때
function reusable(prev, hash, llmOn) {
  return !!(llmOn && prev && prev.status === 'ok' && prev.facts_hash === hash
    && Array.isArray(prev.sentences) && prev.sentences.length);
}

// 지난 배포의 브리핑. 못 받으면 null(첫 배포 · 404 · 네트워크)
async function fetchPrevious(files, { siteUrl = SITE_URL, fetchImpl = fetch, timeoutMs = LIVE_TIMEOUT } = {}) {
  const base = siteUrl.replace(/\/?$/, '/') + 'data/brief/';
  const out = {};
  await Promise.all(files.map(async (file) => {
    try {
      const res = await fetchImpl(base + encodeURIComponent(file),
        { headers: { 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(timeoutMs) });
      out[file] = res.ok ? await res.json() : null;
    } catch { out[file] = null; }
  }));
  return out;
}

// 가격 데이터 한 종목에서 오늘의 사실을 뽑는다
// ---------- 공식 일정(calendar/<해>.json) ----------
const CAL_DIR = path.join(__dirname, '..', 'calendar');
const EVENT_DAYS = 7;                 // 오늘 포함 7일(오늘 ~ 6일 뒤)
const EVENT_KINDS = new Set(['fomc', 'cpi', 'bok']);
const KIND_RANK = { fomc: 0, bok: 1, cpi: 2 }; // 같은 날이면 한국 시각 순: 연준(새벽) → 한국은행(낮) → 미국 물가(밤)
const LINK_HOSTS = new Set(['www.sec.gov', 'dart.fss.or.kr', 'www.federalreserve.gov', 'www.bok.or.kr', 'www.bls.gov']); // site/app.js BRIEF_HOSTS 와 같게
const KST_MS = 9 * 3600 * 1000;
const kstISO = (d) => new Date(d.getTime() + KST_MS).toISOString().slice(0, 10);

function linkOk(url) {
  try {
    const u = new URL(String(url));
    return u.protocol === 'https:' && LINK_HOSTS.has(u.hostname);
  } catch { return false; }
}

function validEvent(e) {
  return !!e && /^\d{4}-\d{2}-\d{2}$/.test(e.date) && !Number.isNaN(Date.parse(e.date)) && EVENT_KINDS.has(e.kind)
    && typeof e.title === 'string' && !!e.title.trim() && linkOk(e.url);
}

// 올해와 다음 해 파일을 읽는다. 다음 해 파일은 12월에만 필요하다(7일 창이 해를 넘김) — 그 전에는 없어도 조용히 넘어간다
function loadCalendar(now = new Date(), dir = CAL_DIR) {
  const today = kstISO(now);
  const year = Number(today.slice(0, 4));
  const events = [];
  const warnings = [];
  for (const y of [year, year + 1]) {
    const name = `calendar/${y}.json`;
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(path.join(dir, `${y}.json`), 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') warnings.push(`${name} 을 읽지 못했어요: ${err.message}`);
      else if (y === year || today.slice(5, 7) === '12') warnings.push(`${name} 이 없어요 — 공식 일정을 채워 주세요(docs/OPERATIONS.md "공식 일정 채우기")`);
      continue;
    }
    for (const e of Array.isArray(doc.events) ? doc.events : []) {
      if (validEvent(e)) events.push({ date: e.date, kind: e.kind, title: e.title.trim(), url: e.url });
      else warnings.push(`${name}: 형식이 틀린 일정을 뺐어요 — ${JSON.stringify(e).slice(0, 80)}`);
    }
  }
  return { events, warnings };
}

// 오늘(한국 날짜)부터 days 일 안의 일정, 날짜 · 시각 순. 같은 날 같은 종류는 하나만
function upcomingEvents(events, now = new Date(), days = EVENT_DAYS) {
  const from = kstISO(now);
  const to = kstISO(new Date(now.getTime() + (days - 1) * 86400000));
  const seen = new Set();
  return events
    .filter((e) => e.date >= from && e.date <= to)
    .filter((e) => { const k = `${e.date}|${e.kind}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : KIND_RANK[a.kind] - KIND_RANK[b.kind]));
}

function priceFacts(raw) {
  const { days, close } = MDD.analyze(raw.d, raw.close).series;
  const n = close.length;
  const date = MDD.dayToISO(days[n - 1]);
  const last = close[n - 1];
  const facts = [];

  // 큰 움직임: 오늘 수익률을 이전 수익률(오늘 제외, 최대 252개)의 표준편차와 비교
  const rets = [];
  for (let i = 1; i < n; i++) rets.push(close[i] / close[i - 1] - 1);
  const r = rets[rets.length - 1];
  const prev = rets.slice(0, -1).slice(-SIGMA_WINDOW);
  if (prev.length >= MIN_RETURNS) {
    const mean = prev.reduce((a, b) => a + b, 0) / prev.length;
    const sigma = Math.sqrt(prev.reduce((a, b) => a + (b - mean) ** 2, 0) / prev.length);
    if (sigma > 0 && Math.abs(r) >= MOVE_SIGMA * sigma) {
      facts.push({ id: 'px.chg', kind: 'move', value: r, unit: 'pct', date });
      facts.push({ id: 'px.move_x', kind: 'move', value: Math.abs(r) / sigma, unit: 'x', date });
    }
  }

  // 신고점: 이전 모든 종가보다 엄격히 높을 때
  if (n >= 2 && close.slice(0, n - 1).every((v) => last > v)) {
    facts.push({ id: 'px.ath', kind: 'ath', value: last, unit: 'money', date });
  }

  // 1년 최저: 오늘 포함 252개 종가 중 오늘만 가장 낮을 때
  if (n >= SIGMA_WINDOW + 1 && close.slice(n - SIGMA_WINDOW, n - 1).every((v) => last < v)) {
    facts.push({ id: 'px.low1y', kind: 'low1y', value: last, unit: 'money', date });
  }
  return facts;
}

// 종류별 원문. 숫자는 자리표시자로만 쓴다
const TEMPLATES = {
  ath: '오늘 종가 {px.ath}로 최고가를 새로 썼어요.',
  low1y: '오늘 종가 {px.low1y}는 지난 한 해 중 가장 낮아요.',
  move: '오늘 하루 {px.chg} 움직였어요. 지난 한 해 평소 하루 움직임의 {px.move_x}배예요.',
};
const KIND_ORDER = ['ath', 'low1y', 'move'];
const MAX_SENTENCES = 3;
const PLACEHOLDER = /\{([a-z0-9_.]+)\}/g;

function refsOf(raw) {
  return [...raw.matchAll(PLACEHOLDER)].map((m) => m[1]);
}

// 원문의 자리표시자를 사실 값으로 채운다
function fill(rawText, factsById, currency) {
  return rawText.replace(PLACEHOLDER, (_, id) => {
    const f = factsById[id];
    if (!f) throw new Error(`알 수 없는 사실 id: ${id}`);
    switch (f.unit) {
      case 'pct': return FMT.signedPct(f.value, 1);
      case 'money': return FMT.money(f.value, currency);
      case 'x': return f.value.toFixed(1);
      case 'date': {
        const [, m, d] = String(f.value).split('-');
        return `${Number(m)}월 ${Number(d)}일`;
      }
      default: throw new Error(`알 수 없는 단위: ${f.unit}`);
    }
  });
}

const FORBIDDEN = /(매수|매도)\s*(하세요|하라|추천)|사세요|파세요|추천|목표\s*가|전망|오를\s*것|내릴\s*것|떨어질\s*것|때문에/;

// 문장 검사: 숫자 직접 입력 · 모르는 사실 · 링크 · 조언/인과/예측 표현을 막는다
function validateSentence(sentence, factsById) {
  const raw = sentence && sentence.raw;
  if (typeof raw !== 'string' || !raw.trim()) return { ok: false, reason: 'empty' };
  if (/[0-9０-９]/.test(raw.replace(PLACEHOLDER, ''))) return { ok: false, reason: 'digit' };
  const ids = [...refsOf(raw), ...((sentence.refs) || [])];
  if (ids.some((id) => !factsById[id])) return { ok: false, reason: 'unknown_ref' };
  if (/https?:|www\./i.test(raw)) return { ok: false, reason: 'url' };
  if (FORBIDDEN.test(raw)) return { ok: false, reason: 'forbidden' };
  return { ok: true };
}

// 사실 묶음의 지문. 순서와 무관하고, 값이 바뀌면 달라진다
function factsHash(facts) {
  const rows = facts
    .map((f) => [f.id, f.kind, f.unit, f.date, Math.round(f.value * 1e6) / 1e6])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex').slice(0, 16);
}

// 한 종목의 브리핑. { brief, dropped } 를 돌려준다
function buildBrief(entry, raw, { now = new Date(), events = [], previous = null, llm = false } = {}) {
  const facts = priceFacts(raw);
  const hash = factsHash(facts);
  if (reusable(previous, hash, llm)) return { brief: { ...previous, events }, dropped: 0, reused: true };
  const byId = Object.fromEntries(facts.map((f) => [f.id, f]));
  const currency = entry.currency || raw.currency;
  const kinds = new Set(facts.map((f) => f.kind));
  const sentences = [];
  const used = new Set();
  let dropped = 0;
  for (const kind of KIND_ORDER) {
    if (!kinds.has(kind) || sentences.length >= MAX_SENTENCES) continue;
    const s = { raw: TEMPLATES[kind], refs: refsOf(TEMPLATES[kind]) };
    if (!validateSentence(s, byId).ok) { dropped++; continue; }
    sentences.push({ text: fill(s.raw, byId, currency), refs: s.refs });
    s.refs.forEach((id) => used.add(id));
  }
  const kept = facts.filter((f) => used.has(f.id));
  const days = MDD.analyze(raw.d, raw.close).series.days;
  const brief = {
    date: MDD.dayToISO(days[days.length - 1]),
    generated_at: now.toISOString(),
    status: sentences.length ? 'template' : 'skipped',
    model: 'template',
    facts_hash: hash,
    sentences,
    facts: kept,
    events,
    sources: [],
  };
  return { brief, dropped };
}

// 전 종목을 outDir 에 쓴다. 임시 폴더에 다 쓴 뒤 통째로 바꿔 치기해서 옛 파일이 남거나 반쯤 쓰인 폴더가 생기지 않는다
function writeAll(dataDir, outDir, opts = {}) {
  const index = JSON.parse(fs.readFileSync(path.join(dataDir, 'index.json'), 'utf8'));
  const stats = { ok: 0, template: 0, skipped: 0, reused: 0, failed: 0, dropped: 0, files: 0 };
  const tmp = `${outDir}.tmp`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  for (const entry of index.tickers || []) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dataDir, entry.file), 'utf8'));
      const prev = opts.previous ? opts.previous[entry.file] : null;
      const { brief, dropped, reused } = buildBrief(entry, raw, { ...opts, previous: prev });
      fs.writeFileSync(path.join(tmp, entry.file), JSON.stringify(brief) + '\n');
      stats[brief.status in stats ? brief.status : 'skipped']++;
      if (reused) stats.reused++;
      stats.dropped += dropped;
      stats.files++;
    } catch (err) {
      stats.failed++;
      console.error(`${entry.code || entry.file}: 브리핑 실패 - ${err.message}`);
    }
  }
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.renameSync(tmp, outDir);
  return stats;
}

function argValue(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : null;
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const dataDir = path.resolve(argValue(argv, '--data') || path.join(__dirname, '..', 'site', 'data'));
  const outDir = path.resolve(argValue(argv, '--out') || path.join(dataDir, 'brief'));
  let index;
  try {
    index = JSON.parse(fs.readFileSync(path.join(dataDir, 'index.json'), 'utf8'));
  } catch (err) {
    console.error(`index.json 을 읽지 못했어요: ${err.message}`);
    return 1;
  }
  const llm = llmEnabled(env);
  const previous = llm
    ? await fetchPrevious((index.tickers || []).map((e) => e.file), { siteUrl: envOf('SITE_URL', env) || SITE_URL })
    : null;
  const now = new Date();
  const cal = loadCalendar(now, envOf('BRIEF_CALENDAR_DIR', env) || CAL_DIR);
  for (const w of cal.warnings) console.log(envOf('GITHUB_ACTIONS', env) ? `::warning::${w}` : `경고: ${w}`);
  const events = upcomingEvents(cal.events, now);
  const stats = writeAll(dataDir, outDir, { previous, llm, events, now });
  console.log(`브리핑 ${stats.files}개 저장 — LLM ${stats.ok}(재사용 ${stats.reused}) · 템플릿 ${stats.template} · 건너뜀 ${stats.skipped}`
    + ` · 실패 ${stats.failed} · 버린 문장 ${stats.dropped} · 일정 ${events.length}${llm ? '' : ' · LLM 꺼짐'}`);
  const summary = envOf('GITHUB_STEP_SUMMARY', env);
  if (summary) {
    const md = ['### AI 브리핑', '', '| LLM | 재사용 | 템플릿 | 건너뜀 | 실패 | 버린 문장 | 일정 | 파일 |', '|---|---|---|---|---|---|---|---|',
      `| ${llm ? stats.ok : '꺼짐'} | ${stats.reused} | ${stats.template} | ${stats.skipped} | ${stats.failed} | ${stats.dropped} | ${events.length} | ${stats.files} |`, '',
      ...cal.warnings.map((w) => `- ⚠ ${w}`), ''].join('\n');
    try { fs.appendFileSync(summary, md); } catch { /* 요약은 없어도 된다 */ }
  }
  return 0;
}

module.exports = {
  priceFacts, TEMPLATES, fill, validateSentence, factsHash, buildBrief, writeAll, main,
  envOf, llmEnabled, reusable, fetchPrevious,
  loadCalendar, upcomingEvents, validEvent, linkOk, kstISO, LINK_HOSTS, CAL_DIR,
};

if (require.main === module) main().then((code) => process.exit(code));
