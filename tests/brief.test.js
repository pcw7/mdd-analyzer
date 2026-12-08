// 실행: node --test "tests/*.test.js"
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const brief = require(path.join(__dirname, '..', 'scripts', 'brief.js'));

// 잔물결이 있는 종가 n개(첫 날은 day 20000). 마지막 날은 tail 로 바꿀 수 있다
function series(n, tail) {
  const d = [];
  const close = [];
  for (let i = 0; i < n; i++) {
    d.push(20000 + i);
    close.push(100 + Math.sin(i / 3) * 0.5); // 100 근처, 일 수익률 약 ±0.5%
  }
  if (tail) tail(close);
  return { symbol: 'T', currency: 'USD', d, close, adj: close.slice() };
}
const ids = (facts) => facts.map((f) => f.id);
const byId = (facts) => Object.fromEntries(facts.map((f) => [f.id, f]));

test('조용한 날: 사실이 없고 브리핑은 skipped', () => {
  const raw = series(300);
  assert.deepEqual(brief.priceFacts(raw), []);
  const { brief: b } = brief.buildBrief({ currency: 'USD' }, raw);
  assert.equal(b.status, 'skipped');
  assert.deepEqual(b.sentences, []);
});

test('큰 상승 · 하락: 부호를 지키고 음수는 빼기 기호(−)로 쓴다', () => {
  const up = series(300, (c) => { c[299] = c[298] * 1.05; });
  const f = brief.priceFacts(up);
  assert.ok(ids(f).includes('px.chg') && ids(f).includes('px.move_x'));
  assert.ok(byId(f)['px.chg'].value > 0.049);
  assert.ok(byId(f)['px.move_x'].value >= 2);
  assert.match(brief.fill('{px.chg}', byId(f), 'USD'), /^\+5\.0%$/);

  const down = series(300, (c) => { c[299] = c[298] * 0.95; });
  const g = brief.priceFacts(down);
  assert.ok(byId(g)['px.chg'].value < 0);
  assert.equal(brief.fill('{px.chg}', byId(g), 'USD'), '−5.0%');
  assert.match(brief.fill('{px.move_x}', byId(g), 'USD'), /^\d+\.\d배$/);
});

test('이전 수익률이 60개 미만이면 움직임 사실이 없다', () => {
  const raw = series(60, (c) => { c[59] = c[58] * 1.2; }); // 이전 수익률 58개
  assert.ok(!ids(brief.priceFacts(raw)).includes('px.chg'));
  const ok = series(62, (c) => { c[61] = c[60] * 1.2; }); // 이전 수익률 60개
  assert.ok(ids(brief.priceFacts(ok)).includes('px.chg'));
});

test('신고점: 엄격히 높아야 하고 같기만 하면 아니다', () => {
  const hi = series(100, (c) => { c[99] = 200; });
  assert.ok(ids(brief.priceFacts(hi)).includes('px.ath'));
  const eq = series(100, (c) => { c[50] = 150; c[99] = 150; });
  assert.ok(!ids(brief.priceFacts(eq)).includes('px.ath'));
});

test('1년 최저가: 252일 창에서 오늘만 가장 낮을 때', () => {
  const lo = series(300, (c) => { c[299] = 90; });
  assert.ok(ids(brief.priceFacts(lo)).includes('px.low1y'));
  // 창 밖(252일보다 이전)의 더 낮은 값은 상관없다
  const old = series(300, (c) => { c[10] = 80; c[299] = 90; });
  assert.ok(ids(brief.priceFacts(old)).includes('px.low1y'));
  const inside = series(300, (c) => { c[100] = 80; c[299] = 90; });
  assert.ok(!ids(inside.d && brief.priceFacts(inside)).includes('px.low1y'));
  const short = series(200, (c) => { c[199] = 90; });
  assert.ok(!ids(brief.priceFacts(short)).includes('px.low1y'));
});

test('하락률 · 매수 기준 사실은 만들지 않는다', () => {
  for (const raw of [series(300, (c) => { c[299] = 80; }), series(300, (c) => { c[299] = 200; })]) {
    for (const f of brief.priceFacts(raw)) assert.ok(!/dd|level|buy/.test(f.id + f.kind), f.id);
  }
});

test('fill: 단위별 서식과 모르는 id', () => {
  const facts = byId([
    { id: 'a', kind: 'k', unit: 'money', value: 1234.5, date: '2026-01-02' },
    { id: 'b', kind: 'k', unit: 'x', value: 2.345, date: '2026-01-02' },
    { id: 'c', kind: 'k', unit: 'date', value: '2026-03-07', date: '2026-03-07' },
  ]);
  assert.equal(brief.fill('{a}', facts, 'USD'), '$1,234.50');
  assert.equal(brief.fill('{a}', facts, 'KRW'), '₩1,235');
  assert.equal(brief.fill('{b}', facts, 'USD'), '2.3배');
  assert.equal(brief.fill('{c}', facts, 'USD'), '3월 7일');
  assert.throws(() => brief.fill('{zz}', facts, 'USD'));
});

test('validateSentence: 숫자 · 모르는 id · 금지 표현 · 링크 · 빈 문장을 막는다', () => {
  const f = byId([{ id: 'px.ath', kind: 'ath', unit: 'money', value: 1, date: '2026-01-01' }]);
  const v = (raw, refs) => brief.validateSentence({ raw, refs: refs || [] }, f);
  assert.deepEqual(v('종가 {px.ath}예요.', ['px.ath']), { ok: true });
  assert.equal(v('오늘 5% 올랐어요.').reason, 'digit');
  assert.equal(v('종가 ５예요.').reason, 'digit');
  assert.equal(v('종가 {px.nope}예요.').reason, 'unknown_ref');
  assert.equal(v('종가예요.', ['px.nope']).reason, 'unknown_ref');
  assert.equal(v('지금 사세요.').reason, 'forbidden');
  assert.equal(v('금리 때문에 올랐어요.').reason, 'forbidden');
  assert.equal(v('더 오를 것 같아요.').reason, 'forbidden');
  assert.equal(v('https://a.com 참고').reason, 'url');
  assert.equal(v('www.a.com').reason, 'url');
  assert.equal(v('  ').reason, 'empty');
});

test('TEMPLATES 의 모든 문장이 검사를 통과한다', () => {
  const all = byId([
    { id: 'px.ath', unit: 'money' }, { id: 'px.low1y', unit: 'money' },
    { id: 'px.chg', unit: 'pct' }, { id: 'px.move_x', unit: 'x' },
  ]);
  for (const [kind, raw] of Object.entries(brief.TEMPLATES)) {
    const refs = [...raw.matchAll(/\{([a-z0-9_.]+)\}/g)].map((m) => m[1]);
    assert.deepEqual(brief.validateSentence({ raw, refs }, all), { ok: true }, kind);
  }
});

test('factsHash: 순서와 무관하고 값이 바뀌면 달라진다', () => {
  const a = { id: 'a', kind: 'k', unit: 'pct', date: '2026-01-01', value: 0.1 };
  const b = { id: 'b', kind: 'k', unit: 'x', date: '2026-01-01', value: 2 };
  const h = brief.factsHash([a, b]);
  assert.match(h, /^[0-9a-f]{16}$/);
  assert.equal(h, brief.factsHash([b, a]));
  assert.notEqual(h, brief.factsHash([{ ...a, value: 0.2 }, b]));
});

test('buildBrief: 문장은 사실로 채워지고 참조한 사실만 담긴다', () => {
  const raw = series(300, (c) => { c[299] = 200; }); // 신고점 + 큰 움직임
  const { brief: b, dropped } = brief.buildBrief({ currency: 'USD' }, raw, { now: new Date('2026-01-01T00:00:00Z') });
  assert.equal(b.status, 'template');
  assert.equal(dropped, 0);
  assert.equal(b.sentences.length, 2);
  assert.match(b.sentences[0].text, /\$200\.00/);
  assert.equal(b.generated_at, '2026-01-01T00:00:00.000Z');
  assert.deepEqual(b.facts.map((f) => f.id).sort(), ['px.ath', 'px.chg', 'px.move_x']);
});

test('writeAll: 가격 파일과 같은 이름으로 쓰고, 옛 파일을 지우고, 깨진 종목이 다른 종목을 막지 않는다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-'));
  try {
    const data = path.join(dir, 'data');
    const out = path.join(data, 'brief');
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'OLD.json'), '{}');
    const good = series(300, (c) => { c[299] = 200; });
    fs.writeFileSync(path.join(data, 'GC_F.json'), JSON.stringify(good));
    fs.writeFileSync(path.join(data, '005930.KS.json'), JSON.stringify(series(300)));
    fs.writeFileSync(path.join(data, 'BAD.json'), '{not json');
    const tickers = [
      { code: 'a', file: 'GC_F.json', currency: 'USD' },
      { code: 'b', file: 'BAD.json' },
      { code: 'c', file: '005930.KS.json', currency: 'KRW' },
    ];
    fs.writeFileSync(path.join(data, 'index.json'), JSON.stringify({ tickers }));
    const origErr = console.error;
    console.error = () => {};
    let stats;
    try { stats = await brief.writeAll(data, out); } finally { console.error = origErr; }
    assert.deepEqual(stats, { ok: 0, template: 1, skipped: 1, reused: 0, failed: 1, dropped: 0, files: 2 });
    assert.deepEqual(fs.readdirSync(out).sort(), ['005930.KS.json', 'GC_F.json']);
    assert.ok(!fs.existsSync(`${out}.tmp`));
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'GC_F.json'), 'utf8')).status, 'template');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── 2단계: 재사용 · 환경 변수 ──

test('envOf · llmEnabled: 빈 문자열은 없는 것, BRIEF_LLM=off 면 꺼짐', () => {
  assert.equal(brief.envOf('X', { X: '' }), null);
  assert.equal(brief.envOf('X', { X: '  ' }), null);
  assert.equal(brief.envOf('X', { X: ' a ' }), 'a');
  assert.equal(brief.llmEnabled({}), false);
  assert.equal(brief.llmEnabled({ OPENROUTER_API_KEY: '' }), false);
  assert.equal(brief.llmEnabled({ OPENROUTER_API_KEY: 'k' }), true);
  assert.equal(brief.llmEnabled({ OPENROUTER_API_KEY: 'k', BRIEF_LLM: 'OFF' }), false);
  assert.equal(brief.llmEnabled({ OPENROUTER_API_KEY: 'k', BRIEF_LLM: '' }), true);
});

test('reusable: LLM 이 켜져 있고, 지난 것이 LLM 문장이고, 사실 지문이 같을 때만', () => {
  const prev = { status: 'ok', facts_hash: 'h', sentences: [{ text: '가', refs: [] }] };
  assert.equal(brief.reusable(prev, 'h', true), true);
  assert.equal(brief.reusable(prev, 'h', false), false); // LLM 을 끄면 템플릿으로
  assert.equal(brief.reusable(prev, 'other', true), false); // 사실이 바뀌면 새로
  assert.equal(brief.reusable({ ...prev, status: 'template' }, 'h', true), false); // 템플릿은 공짜라 매번 새로
  assert.equal(brief.reusable({ ...prev, sentences: [] }, 'h', true), false);
  assert.equal(brief.reusable(null, 'h', true), false);
});

test('buildBrief: 재사용이면 지난 문장을 그대로 두고 일정만 새로', () => {
  const raw = { d: [], close: [], currency: 'USD' };
  for (let i = 0; i < 300; i++) { raw.d.push(20000 + i); raw.close.push(100 + Math.sin(i / 3)); }
  const fresh = brief.buildBrief({ currency: 'USD' }, raw).brief;
  const prev = { ...fresh, status: 'ok', model: 'm:free', sentences: [{ text: '지난 문장', refs: [] }], events: [{ kind: 'old' }] };
  const events = [{ date: '2026-12-10', kind: 'cpi', title: 'CPI', url: 'https://www.bls.gov/' }];
  const r = brief.buildBrief({ currency: 'USD' }, raw, { previous: prev, llm: true, events });
  assert.equal(r.reused, true);
  assert.equal(r.brief.sentences[0].text, '지난 문장');
  assert.deepEqual(r.brief.events, events);
  const r2 = brief.buildBrief({ currency: 'USD' }, raw, { previous: prev, llm: false });
  assert.notEqual(r2.reused, true);
});

test('fetchPrevious: 받은 것은 JSON, 404 · 오류는 null, 주소는 data/brief/<파일>', async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    if (url.endsWith('A.json')) return { ok: true, json: async () => ({ facts_hash: 'x' }) };
    if (url.endsWith('B.json')) return { ok: false, json: async () => ({}) };
    throw new Error('network');
  };
  const out = await brief.fetchPrevious(['A.json', 'B.json', 'C.json'], { siteUrl: 'https://example.org/site', fetchImpl });
  assert.deepEqual(out, { 'A.json': { facts_hash: 'x' }, 'B.json': null, 'C.json': null });
  assert.ok(seen.includes('https://example.org/site/data/brief/A.json'));
});

// ---------- 4단계: 공식 일정 ----------
const FED = 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm';
const BLS = 'https://www.bls.gov/schedule/news_release/cpi.htm';
const ev = (date, kind = 'fomc', url = kind === 'cpi' ? BLS : FED) => ({ date, kind, title: `${kind} 일정`, url });

test('upcomingEvents: 오늘(한국 날짜)부터 6일 뒤까지, 어제와 7일 뒤는 빼고, 같은 날은 새벽 → 밤 순', () => {
  const now = new Date('2026-12-07T16:00:00Z'); // 한국 12월 8일 새벽 1시 — UTC 로는 아직 7일
  const all = [ev('2026-12-07'), ev('2026-12-08', 'cpi'), ev('2026-12-08', 'fomc'), ev('2026-12-14', 'cpi'), ev('2026-12-15')];
  const got = brief.upcomingEvents(all, now).map((e) => `${e.date} ${e.kind}`);
  assert.deepEqual(got, ['2026-12-08 fomc', '2026-12-08 cpi', '2026-12-14 cpi']);
  assert.deepEqual(brief.upcomingEvents([ev('2026-12-08'), ev('2026-12-08')], now).length, 1); // 같은 날 같은 종류는 하나
});

test('loadCalendar: 12월에는 다음 해 파일까지 읽어 해를 넘긴다, 없으면 경고', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdd-cal-'));
  try {
    fs.writeFileSync(path.join(dir, '2026.json'), JSON.stringify({ events: [ev('2026-12-30'), { ...ev('2026-12-31'), url: 'http://www.federalreserve.gov/' }, { ...ev('2026-12-31'), kind: 'gdp' }] }));
    const dec = new Date('2026-12-29T00:00:00Z');
    let cal = brief.loadCalendar(dec, dir);
    assert.deepEqual(cal.events.map((e) => e.date), ['2026-12-30']); // http · 모르는 종류는 빠진다
    assert.equal(cal.warnings.filter((w) => /형식이 틀린/.test(w)).length, 2);
    assert.ok(cal.warnings.some((w) => /calendar\/2027\.json 이 없어요/.test(w)));

    fs.writeFileSync(path.join(dir, '2027.json'), JSON.stringify({ events: [ev('2027-01-02', 'cpi')] }));
    cal = brief.loadCalendar(dec, dir);
    assert.deepEqual(brief.upcomingEvents(cal.events, dec).map((e) => e.date), ['2026-12-30', '2027-01-02']);

    const june = brief.loadCalendar(new Date('2026-06-01T00:00:00Z'), dir); // 12월 전에는 다음 해 파일이 없어도 조용히
    fs.rmSync(path.join(dir, '2027.json'));
    assert.ok(!brief.loadCalendar(new Date('2026-06-01T00:00:00Z'), dir).warnings.some((w) => /2027/.test(w)));
    assert.ok(june.events.length >= 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('저장소 calendar/*.json: 모든 일정이 형식에 맞고, 링크 주소는 화면(app.js)도 허용한다', () => {
  const files = fs.readdirSync(brief.CAL_DIR).filter((f) => /^\d{4}\.json$/.test(f));
  assert.ok(files.length >= 1);
  const app = fs.readFileSync(path.join(__dirname, '..', 'site', 'app.js'), 'utf8');
  for (const host of brief.LINK_HOSTS) assert.ok(app.includes(`'${host}'`), `app.js BRIEF_HOSTS 에 ${host} 없음`);
  for (const f of files) {
    const doc = JSON.parse(fs.readFileSync(path.join(brief.CAL_DIR, f), 'utf8'));
    for (const e of doc.events) {
      assert.ok(brief.validEvent(e), `${f}: ${JSON.stringify(e)}`);
      assert.equal(e.date.slice(0, 4), f.slice(0, 4), `${f}: 다른 해 날짜 ${e.date}`);
    }
  }
});

test('buildBrief: 일정은 사실 지문(facts_hash)에 들지 않고, 조용한 날에도 붙는다', () => {
  const quiet = series(300);
  const a = brief.buildBrief({ code: 'X', file: 'X.json' }, quiet, { events: [] }).brief;
  const b = brief.buildBrief({ code: 'X', file: 'X.json' }, quiet, { events: [ev('2026-12-10')] }).brief;
  assert.equal(a.facts_hash, b.facts_hash);
  assert.equal(b.status, 'skipped');
  assert.equal(b.events.length, 1);
});

// ---------- 6 · 7 · 8단계 연결 ----------
const USD = { code: 'X', file: 'X.json', currency: 'USD' };
const fact = (id, kind, value, unit, extra = {}) => ({ id, kind, value, unit, date: '2026-12-03', ...extra });
const SEC_FACTS = [
  fact('sec.f1', 'filing', '실적 발표', 'label'), fact('sec.f1.date', 'filing', '2026-12-03', 'date'),
  fact('sec.rev', 'earnings', 94930000000, 'big', { currency: 'USD' }), fact('sec.rev_yoy', 'earnings', 0.061, 'pct'),
  fact('sec.op', 'earnings', 28200000000, 'big', { currency: 'USD' }),
];
const SEC_SOURCES = [
  { id: 'sec.f1', title: 'SEC 8-K 2026-12-03', url: 'https://www.sec.gov/Archives/edgar/data/320193/000032019326000001/a.htm' },
  { id: 'sec.f2', title: '없는 사실', url: 'https://www.sec.gov/x' },
  { id: 'sec.f1', title: '허용 안 된 주소', url: 'https://evil.example.com/' },
];

test('bigAmount: 조 · 억 · 만 단위와 통화, 음수는 진짜 빼기 기호', () => {
  assert.equal(brief.bigAmount(94930000000, 'USD'), '949억 달러');
  assert.equal(brief.bigAmount(1234000000000, 'KRW'), '1.2조 원');
  assert.equal(brief.bigAmount(2000000000000, 'KRW'), '2조 원');
  assert.equal(brief.bigAmount(-512000000, 'USD'), '−5억 달러');
});

test('템플릿: 실적 → 가격 → 공시 순으로 최대 3문장, 공시 이름과 날짜를 채운다', () => {
  const { brief: b } = brief.buildBrief(USD, series(300), { extra: { facts: SEC_FACTS, sources: SEC_SOURCES } });
  assert.equal(b.status, 'template');
  assert.deepEqual(b.sentences.map((s) => s.text), [
    '최근 분기 매출은 949억 달러로 한 해 전 같은 분기보다 +6.1%예요.',
    '영업이익은 282억 달러예요.',
    '12월 3일에 공시가 나왔어요 — 실적 발표.',
  ]);
  assert.deepEqual(b.sources.map((s) => s.title), ['SEC 8-K 2026-12-03']); // 없는 사실 · 허용 안 된 주소는 뺀다
});

test('validateLlm: 길이 · 한국어 · 숫자 낱말 · 사실 없는 최고/최저를 막는다', () => {
  const byId = Object.fromEntries([fact('px.chg', 'move', -0.05, 'pct'), fact('px.ath', 'ath', 100, 'money')].map((f) => [f.id, f]));
  const ok = (raw) => brief.validateLlm({ raw, refs: brief.TEMPLATES ? [] : [] }, byId);
  assert.equal(ok('오늘 {px.chg} 움직였어요.').ok, true);
  assert.equal(ok('오늘 {px.ath}로 최고가예요.').ok, true);
  assert.equal(ok('오늘 3% 움직였어요.').reason, 'digit');
  assert.equal(ok('평소의 두 배쯤 움직였어요.').reason, 'number_word');
  assert.equal(ok('지난 한 해 최저 수준이에요.').reason, 'unsupported');
  assert.equal(ok('Moved {px.chg} today.').reason, 'not_korean');
  assert.equal(ok(`오늘 {px.chg} 움직였어요.${'아'.repeat(90)}`).reason, 'long');
  assert.equal(ok('오늘 {px.chg} 움직여서 사세요.').reason, 'forbidden');
});

test('buildBrief: 검사를 지난 LLM 문장이 있으면 ok, 하나도 없으면 템플릿으로(버린 수는 센다)', () => {
  const extra = { facts: SEC_FACTS, sources: SEC_SOURCES };
  const good = { model: 'a/b:free', sentences: [{ raw: '{sec.f1.date}에 {sec.f1} 공시가 있었어요.', refs: ['sec.f1', 'sec.f1.date'] }, { raw: '주가가 오를 것 같아요.', refs: [] }] };
  let r = brief.buildBrief(USD, series(300), { extra, llmOut: good, llm: true });
  assert.equal(r.brief.status, 'ok');
  assert.equal(r.brief.model, 'a/b:free');
  assert.deepEqual(r.brief.sentences.map((s) => s.text), ['12월 3일에 실적 발표 공시가 있었어요.']);
  assert.equal(r.dropped, 1);
  const bad = { model: 'a/b:free', sentences: [{ raw: '매출이 9% 늘었어요.', refs: [] }] };
  r = brief.buildBrief(USD, series(300), { extra, llmOut: bad, llm: true });
  assert.equal(r.brief.status, 'template');
  assert.equal(r.brief.model, 'template');
  assert.equal(r.dropped, 1);
});

test('collectFilings: 키 없으면 안 부르고, SEC 한도면 그 실행에서 멈추고, DART 장애면 지난 사실(7일 안)을 stale_since 와 함께', async () => {
  const tickers = [{ code: 'A', file: 'A.json' }, { code: 'B', file: 'B.json' }, { code: 'K', file: 'K.json' }];
  const meta = { A: { cik: '1' }, B: { cik: '2' }, K: { dart: '00000001', dart_name: '케이' } };
  const calls = [];
  const sec = { secFacts: async ({ cik }) => { calls.push(`sec${cik}`); return { status: 'blocked', facts: [], sources: [] }; } };
  const dart = { dartFacts: async () => { calls.push('dart'); return { status: 'blocked', facts: [], sources: [], note: '한도' }; } };
  const now = new Date('2026-12-08T03:00:00Z');
  const pause = async () => {};
  let r = await brief.collectFilings(tickers, meta, { env: {}, now, sec, dart, pause });
  assert.deepEqual(calls, []);
  assert.deepEqual(r.extra, {});
  const previous = { 'K.json': { date: '2026-12-05', facts: [fact('dart.f1', 'filing', '분기 보고서', 'label', { date: '2026-12-04' }), fact('dart.f2', 'filing', '배당 결정', 'label', { date: '2026-11-20' })],
    sources: [{ id: 'dart.f1', title: 'DART', url: 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20261204000001' }] } };
  r = await brief.collectFilings(tickers, meta, { env: { SEC_USER_AGENT: 'x y@z', DART_API_KEY: 'k' }, now, previous, sec, dart, pause });
  assert.deepEqual(calls, ['sec1', 'dart']); // B 는 한도 뒤라 부르지 않는다
  assert.deepEqual(r.stats.sec, { blocked: 2 });
  assert.equal(r.extra['K.json'].stale_since, '2026-12-05');
  assert.deepEqual(r.extra['K.json'].facts.map((f) => f.id), ['dart.f1']); // 7일 밖은 뺀다
  const wrong = { dartFacts: async () => ({ status: 'error', facts: [], sources: [], note: '고유번호 1 가 다른 회사(x)를 가리켜요' }) };
  r = await brief.collectFilings(tickers, meta, { env: { DART_API_KEY: 'k' }, now, previous, dart: wrong, pause });
  assert.equal(r.extra['K.json'], undefined); // 다른 회사면 지난 사실도 쓰지 않는다
});

test('writeAll: LLM 은 사실이 있는 종목만, 시간 예산이 지나면 부르지 않는다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-llm-'));
  try {
    const data = path.join(dir, 'data');
    fs.mkdirSync(data);
    const quiet = series(300);
    fs.writeFileSync(path.join(data, 'Q.json'), JSON.stringify(quiet));
    fs.writeFileSync(path.join(data, 'F.json'), JSON.stringify(quiet));
    fs.writeFileSync(path.join(data, 'index.json'), JSON.stringify({ tickers: [{ code: 'Q', file: 'Q.json', currency: 'USD' }, { code: 'F', file: 'F.json', currency: 'USD' }] }));
    const seen = [];
    const writer = { write: async (e) => { seen.push(e.code); return { model: 'm:free', sentences: [{ raw: '{sec.f1.date}에 {sec.f1} 공시가 있었어요.', refs: [] }] }; }, state: {} };
    const extra = { 'F.json': { facts: SEC_FACTS.slice(0, 2), sources: [] } };
    let stats = await brief.writeAll(data, path.join(data, 'brief'), { llm: true, writer, extra });
    assert.deepEqual(seen, ['F']);
    assert.equal(stats.ok, 1);
    stats = await brief.writeAll(data, path.join(data, 'brief'), { llm: true, writer, extra, deadline: Date.now() - 1 });
    assert.deepEqual(seen, ['F']);
    assert.equal(stats.template, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- 리뷰 반영 ----------
test('검사 보강: 모든 유니코드 숫자, LLM 의 숫자 낱말 · 기대/원인 낱말을 막고 템플릿은 그대로 지난다', () => {
  const byId = Object.fromEntries([fact('px.chg', 'move', -0.05, 'pct'), fact('px.move_x', 'move', 2.4, 'x')].map((f) => [f.id, f]));
  const v = (raw) => brief.validateLlm({ raw, refs: [] }, byId).reason;
  assert.equal(v('오늘 ① {px.chg} 움직였어요.'), 'digit');
  assert.equal(v('오늘 ² 움직였어요.'), 'digit');
  assert.equal(v('오늘 십 퍼센트 넘게 움직였어요.'), 'number_word');
  assert.equal(v('오늘 {px.chg} 움직여 반등 기대가 커요.'), 'forbidden');
  assert.equal(v('실적 영향으로 {px.chg} 움직였어요.'), 'forbidden');
  assert.equal(brief.validateLlm({ raw: brief.TEMPLATES.move, refs: [] }, byId).ok, true);
});

test('factsHash: 공시 이름(문자열)이 바뀌면 지문도 바뀐다', () => {
  const a = brief.factsHash([fact('sec.f1', 'filing', '실적 발표', 'label')]);
  const b = brief.factsHash([fact('sec.f1', 'filing', '임원 변동', 'label')]);
  assert.notEqual(a, b);
});

test('재사용: stale_since 는 지난 것이 아니라 이번 수집 결과를 따른다', () => {
  const raw = series(300);
  const extra = { facts: SEC_FACTS.slice(0, 2), sources: [] };
  const first = brief.buildBrief(USD, raw, { extra, llm: true, llmOut: { model: 'm:free', sentences: [{ raw: '{sec.f1.date}에 {sec.f1} 공시가 있었어요.', refs: [] }] } }).brief;
  const previous = { ...first, stale_since: '2026-12-01' };
  const again = brief.buildBrief(USD, raw, { extra, llm: true, previous });
  assert.equal(again.reused, true);
  assert.equal(again.brief.stale_since, undefined);
  assert.equal(brief.buildBrief(USD, raw, { extra: { ...extra, stale_since: '2026-12-05' }, llm: true, previous }).brief.stale_since, '2026-12-05');
});

test('collectFilings: 연속 오류 두 번이면 그 소스를 멈추고, 한 종목이 터져도 나머지는 계속, 경고 글은 한 줄로', async () => {
  const tickers = ['A', 'B', 'C', 'D'].map((c) => ({ code: c, file: `${c}.json` }));
  const meta = { A: { cik: '1' }, B: { cik: '2' }, C: { cik: '3' }, D: { cik: '4' } };
  const calls = [];
  const sec = { secFacts: async ({ cik }) => { calls.push(cik); if (cik === '1') throw new Error('펑'); return { status: 'error', facts: [], sources: [], note: '시간 초과\n::error::가짜' }; } };
  const r = await brief.collectFilings(tickers, meta, { env: { SEC_USER_AGENT: 'x y@z' }, sec, pause: async () => {} });
  assert.deepEqual(calls, ['1', '2', '3']); // 1 은 터짐(계속), 2 · 3 연속 오류 → 4 는 안 부름
  assert.ok(r.notes.some((n) => /A: 공시 모으기 실패/.test(n)));
  assert.equal(brief.cleanNote('a\nb::c'), 'a b:c');
});

test('배수: "3.5배"로 채우고, 모델이 {배수}배 라고 써도 "배배"가 되지 않는다', () => {
  const raw = series(300);
  const extra = { facts: [fact('px.move_x', 'move', 3.5, 'x'), fact('px.chg', 'move', -0.104, 'pct')], sources: [] };
  const out = { model: 'm:free', sentences: [{ raw: '평소 하루 움직임의 {px.move_x}배예요.', refs: [] }, { raw: '평소의 {px.move_x}만큼 움직였어요.', refs: [] }] };
  const b = brief.buildBrief(USD, raw, { extra, llmOut: out, llm: true }).brief;
  assert.deepEqual(b.sentences.map((s) => s.text), ['평소 하루 움직임의 3.5배예요.', '평소의 3.5배만큼 움직였어요.']);
  assert.equal(brief.fill(brief.TEMPLATES.move, Object.fromEntries(extra.facts.map((f) => [f.id, f])), 'USD'), '오늘 하루 −10.4% 움직였어요. 지난 한 해 평소 하루 움직임의 3.5배예요.');
});
