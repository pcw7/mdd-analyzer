'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { secFacts, ITEM_LABELS } = require('../scripts/brief_sec.js');

const FIX = path.join(__dirname, 'fixtures', 'sec');
const load = (n) => JSON.parse(fs.readFileSync(path.join(FIX, n), 'utf8'));
const UA = 'mdd-test contact@example.invalid';
const NOW = new Date('2026-12-08T03:00:00Z'); // KST 2026-12-08 12:00

// 공시 목록(나란한 배열) 만들기
function subs(rows) {
  const k = (key, d = '') => rows.map((r) => r[key] ?? d);
  return { filings: { recent: {
    accessionNumber: k('acc'), filingDate: k('date'), reportDate: k('rd'),
    form: k('form', '8-K'), items: k('items'), primaryDocument: k('doc', 'd.htm'),
  } } };
}
const resp = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

// URL 별 응답을 돌려주는 가짜 fetch. 호출 기록을 calls 에 쌓는다
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts });
    const r = url.includes('/submissions/') ? routes.sub : routes.cf;
    if (r instanceof Error) throw r;
    return r;
  };
  fn.calls = calls;
  return fn;
}
function run(routes, extra = {}) {
  const sleeps = [];
  const fetchImpl = fakeFetch(routes);
  const p = secFacts({ cik: 320193, userAgent: UA, now: NOW, fetchImpl, sleep: async (ms) => { sleeps.push(ms); }, ...extra });
  return p.then((r) => ({ r, sleeps, fetchImpl }));
}
const val = (r, id) => (r.facts.find((f) => f.id === id) || {}).value;

test('기간 경계: 0일 · 6일 전은 포함, 7일 전은 제외', async () => {
  const { r } = await run({ sub: resp(200, subs([
    { acc: 'a-1', date: '2026-12-08', items: '2.02' },
    { acc: 'a-2', date: '2026-12-02', items: '5.02' },
    { acc: 'a-3', date: '2026-12-01', items: '1.01' },
  ])) });
  assert.equal(r.status, 'ok');
  assert.equal(val(r, 'sec.f1'), '실적 발표');
  assert.equal(val(r, 'sec.f2'), '임원 변동');
  assert.equal(r.facts.filter((f) => f.unit === 'label').length, 2);
});

test('기간은 한국 날짜 기준: UTC 로는 전날이어도 KST 날짜로 센다', async () => {
  const now = new Date('2026-12-07T16:00:00Z'); // KST 12-08 01:00
  const { r } = await run({ sub: resp(200, subs([
    { acc: 'a-1', date: '2026-12-08', items: '2.02' },
    { acc: 'a-2', date: '2026-12-01', items: '5.02' },
  ])) }, { now });
  assert.equal(r.facts.filter((f) => f.unit === 'label').length, 1);
  const { r: r2 } = await run({ sub: resp(200, subs([{ acc: 'a-2', date: '2026-12-02', items: '5.02' }])) }, { now });
  assert.equal(r2.status, 'ok');
});

test('기간 안에 공시가 없으면 none', async () => {
  const { r } = await run({ sub: resp(200, subs([{ acc: 'a-1', date: '2026-11-01' }])) });
  assert.deepEqual(r, { status: 'none', facts: [], sources: [] });
});

test('정정 공시(8-K/A)와 다른 형식은 무시', async () => {
  const { r } = await run({ sub: resp(200, subs([
    { acc: 'a-1', date: '2026-12-08', form: '8-K/A', items: '2.02' },
    { acc: 'a-2', date: '2026-12-08', form: '4' },
    { acc: 'a-3', date: '2026-12-08', form: '10-Q/A' },
  ])) });
  assert.equal(r.status, 'none');
});

test('8-K 항목 우선순위와 대체 문구', async () => {
  const { r } = await run({ sub: resp(200, subs([
    { acc: 'a-3', date: '2026-12-08', items: '9.01,8.01,5.02' },
    { acc: 'a-2', date: '2026-12-07', items: '9.01' },
  ])) });
  assert.equal(val(r, 'sec.f1'), ITEM_LABELS['5.02']);
  assert.equal(val(r, 'sec.f2'), '수시 공시');
  const { r: r2 } = await run({ sub: resp(200, subs([{ acc: 'a-1', date: '2026-12-08', items: '2.02,5.02' }])) });
  assert.equal(val(r2, 'sec.f1'), '실적 발표');
});

test('최신 2건만, 같은 날은 접수번호 내림차순', async () => {
  const { r } = await run({ sub: resp(200, subs([
    { acc: '0001-26-000001', date: '2026-12-05', items: '1.01' },
    { acc: '0001-26-000003', date: '2026-12-08', items: '5.02' },
    { acc: '0001-26-000002', date: '2026-12-08', items: '2.02' },
  ])) });
  assert.equal(r.sources.length, 2);
  assert.equal(val(r, 'sec.f1'), '임원 변동'); // 000003
  assert.equal(val(r, 'sec.f2'), '실적 발표'); // 000002
  assert.equal(r.facts.find((f) => f.id === 'sec.f1.date').value, '2026-12-08');
});

test('출처 URL 형식과 제목', async () => {
  const { r } = await run({ sub: resp(200, subs([{ acc: '0000320193-26-000010', date: '2026-12-07', items: '2.02', doc: 'ex8k.htm' }])) });
  assert.deepEqual(r.sources, [{ id: 'sec.f1', title: 'SEC 8-K 2026-12-07', url: 'https://www.sec.gov/Archives/edgar/data/320193/000032019326000010/ex8k.htm' }]);
});

test('403 · 429 는 blocked', async () => {
  for (const code of [403, 429]) {
    const { r } = await run({ sub: resp(code, {}) });
    assert.equal(r.status, 'blocked');
    assert.deepEqual(r.facts, []);
  }
});

test('네트워크 오류 · 잘못된 JSON · 그 밖의 HTTP 상태는 error', async () => {
  assert.equal((await run({ sub: new Error('boom') })).r.status, 'error');
  assert.equal((await run({ sub: { ok: true, status: 200, json: async () => { throw new SyntaxError('x'); } } })).r.status, 'error');
  assert.equal((await run({ sub: resp(500, {}) })).r.status, 'error');
});

test('User-Agent 가 없으면 요청 없이 skipped', async () => {
  for (const ua of [undefined, '', '   ']) {
    const fetchImpl = fakeFetch({ sub: resp(200, subs([])) });
    const r = await secFacts({ cik: 1, userAgent: ua, now: NOW, fetchImpl });
    assert.equal(r.status, 'skipped');
    assert.equal(fetchImpl.calls.length, 0);
  }
  const fetchImpl = fakeFetch({ sub: resp(200, subs([])) });
  assert.equal((await secFacts({ userAgent: UA, now: NOW, fetchImpl })).status, 'skipped');
  assert.equal(fetchImpl.calls.length, 0);
});

test('요청 헤더와 주소(CIK 10자리 채움), 제한 시간 신호', async () => {
  const { fetchImpl } = await run({ sub: resp(200, subs([])) });
  const c = fetchImpl.calls[0];
  assert.equal(c.url, 'https://data.sec.gov/submissions/CIK0000320193.json');
  assert.equal(c.opts.headers['User-Agent'], UA);
  assert.equal(c.opts.headers.Accept, 'application/json');
  assert.ok(c.opts.signal);
});

test('같은 호출의 두 요청 사이에 120ms 이상 쉰다', async () => {
  const { r, sleeps, fetchImpl } = await run({
    sub: resp(200, load('submissions.json')),
    cf: resp(200, load('companyfacts.json')),
  });
  assert.equal(fetchImpl.calls.length, 2);
  assert.equal(sleeps.length, 1);
  assert.ok(sleeps[0] >= 120);
  assert.equal(r.status, 'ok');
  assert.ok(fetchImpl.calls[1].url.endsWith('/api/xbrl/companyfacts/CIK0000320193.json'));
});

// ---- 실적 ----
const q = (start, end, v, filed = '2026-12-05') => ({ start, end, val: v, fy: 2026, fp: 'Q', form: '10-Q', filed });
const cfOf = (rev, op) => ({ facts: { 'us-gaap': {
  Revenues: { units: { USD: rev } },
  OperatingIncomeLoss: { units: { USD: op } },
} } });
const sub10q = (rd = '2026-09-30', form = '10-Q') => resp(200, subs([{ acc: 'a-1', date: '2026-12-05', form, rd }]));

test('분기 실적과 전년 동기 대비(픽스처)', async () => {
  const { r } = await run({ sub: resp(200, load('submissions.json')), cf: resp(200, load('companyfacts.json')) });
  assert.equal(r.facts.filter((f) => f.unit === 'label').length, 2);
  const rev = r.facts.find((f) => f.id === 'sec.rev');
  assert.deepEqual(rev, { id: 'sec.rev', kind: 'earnings', value: 1200, unit: 'big', currency: 'USD', date: '2026-09-30' });
  assert.ok(Math.abs(val(r, 'sec.rev_yoy') - 0.2) < 1e-9);
  assert.equal(r.facts.find((f) => f.id === 'sec.rev_yoy').unit, 'pct');
  assert.equal(val(r, 'sec.op'), 300);
  assert.ok(Math.abs(val(r, 'sec.op_yoy') - 0.5) < 1e-9);
});

test('같은 (start,end) 는 가장 늦게 제출한 값을 쓴다', async () => {
  const cf = cfOf([
    q('2026-07-01', '2026-09-30', 1, '2026-10-01'),
    q('2026-07-01', '2026-09-30', 1100, '2026-12-05'),
    q('2025-07-01', '2025-09-30', 1000),
  ], []);
  const { r } = await run({ sub: sub10q(), cf: resp(200, cf) });
  assert.equal(val(r, 'sec.rev'), 1100);
});

test('10-K: 4분기는 연간 − 3개 분기로 파생하고 전년 4분기도 같은 방식', async () => {
  const k = { form: '10-K', filed: '2026-11-01' };
  const rev = [
    // 올해(FY2026: 2025-10-01 ~ 2026-09-30)
    q('2025-10-01', '2025-12-31', 100), q('2026-01-01', '2026-03-31', 110), q('2026-04-01', '2026-06-30', 120),
    { start: '2025-10-01', end: '2026-09-30', val: 480, ...k },
    // 작년(FY2025)
    q('2024-10-01', '2024-12-31', 90), q('2025-01-01', '2025-03-31', 95), q('2025-04-01', '2025-06-30', 100),
    { start: '2024-10-01', end: '2025-09-30', val: 380, ...k },
  ];
  const sub = resp(200, subs([{ acc: 'a-1', date: '2026-12-05', form: '10-K', rd: '2026-09-30' }]));
  const { r } = await run({ sub, cf: resp(200, cfOf(rev, [])) });
  assert.equal(val(r, 'sec.rev'), 150);              // 480 − 330
  assert.ok(Math.abs(val(r, 'sec.rev_yoy') - (150 / 95 - 1)) < 1e-9); // 작년 4분기 = 380 − 285 = 95
});

test('10-K 파생: 한 조각이라도 없으면 실적 사실을 내지 않는다', async () => {
  const rev = [
    q('2025-10-01', '2025-12-31', 100), q('2026-04-01', '2026-06-30', 120),
    { start: '2025-10-01', end: '2026-09-30', val: 480, form: '10-K', filed: '2026-11-01' },
  ];
  const sub = resp(200, subs([{ acc: 'a-1', date: '2026-12-05', form: '10-K', rd: '2026-09-30' }]));
  const { r } = await run({ sub, cf: resp(200, cfOf(rev, [])) });
  assert.equal(r.status, 'ok');
  assert.equal(r.facts.filter((f) => f.kind === 'earnings').length, 0);
});

test('오래된 분기(공시의 reportDate 와 끝 날짜가 다름)는 건너뛴다', async () => {
  const cf = cfOf([q('2026-04-01', '2026-06-30', 900), q('2025-04-01', '2025-06-30', 800)], []);
  const { r } = await run({ sub: sub10q('2026-09-30'), cf: resp(200, cf) });
  assert.equal(r.facts.filter((f) => f.kind === 'earnings').length, 0);
});

test('직전 해 영업이익이 음수면 op_yoy 만 뺀다', async () => {
  const cf = cfOf(
    [q('2026-07-01', '2026-09-30', 1200), q('2025-07-01', '2025-09-30', 1000)],
    [q('2026-07-01', '2026-09-30', 50), q('2025-07-01', '2025-09-30', -20)],
  );
  const { r } = await run({ sub: sub10q(), cf: resp(200, cf) });
  assert.equal(val(r, 'sec.op'), 50);
  assert.equal(val(r, 'sec.op_yoy'), undefined);
  assert.ok(val(r, 'sec.rev_yoy') !== undefined);
});

test('companyfacts 가 403/429 면 blocked 이면서 공시 사실은 남긴다', async () => {
  for (const code of [403, 429]) {
    const { r } = await run({ sub: sub10q(), cf: resp(code, {}) });
    assert.equal(r.status, 'blocked');
    assert.equal(val(r, 'sec.f1'), '분기 보고서');
  }
});

test('companyfacts 의 그 밖의 실패는 공시 사실을 남기고 note 를 붙인다', async () => {
  const { r } = await run({ sub: sub10q(), cf: resp(500, {}) });
  assert.equal(r.status, 'ok');
  assert.ok(r.note);
  assert.equal(val(r, 'sec.f1'), '분기 보고서');
});

test('8-K 만 있으면 companyfacts 를 부르지 않는다', async () => {
  const { fetchImpl, sleeps } = await run({ sub: resp(200, subs([{ acc: 'a-1', date: '2026-12-08', items: '2.02' }])) });
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(sleeps.length, 0);
});

test('실적: 창 안에 8-K 가 둘 넘게 있어도 10-Q 를 찾아 실적을 낸다(화면 공시는 최신 2건)', async () => {
  const sub = resp(200, subs([
    { acc: 'a-3', date: '2026-12-07', form: '8-K', items: '8.01' },
    { acc: 'a-2', date: '2026-12-06', form: '8-K', items: '5.02' },
    { acc: 'a-1', date: '2026-12-05', form: '10-Q', rd: '2026-09-30' },
  ]));
  const { r } = await run({ sub, cf: resp(200, load('companyfacts.json')) });
  assert.deepEqual(r.facts.filter((f) => f.unit === 'label').map((f) => f.value), ['기타 주요 사항', '임원 변동']);
  assert.equal(val(r, 'sec.rev'), 1200);
});

test('출처 링크: 문서 이름의 공백 · # · ? 는 인코딩한다', async () => {
  const sub = resp(200, subs([{ acc: '0000320193-26-000001', date: '2026-12-07', form: '8-K', items: '2.02', doc: 'a b#c.htm' }]));
  const { r } = await run({ sub });
  assert.match(r.sources[0].url, /\/a%20b%23c\.htm$/);
});
