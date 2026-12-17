// 서비스 워커의 데이터 캐시(staleWhileRevalidate) — 가짜 캐시 · 네트워크로 sw.js 를 그대로 돌려 본다
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'site', 'sw.js'), 'utf8');
const HOUR = 3600 * 1000;

function res(body, { ageMs = 0, etag = '' } = {}) {
  const headers = { date: new Date(Date.now() - ageMs).toUTCString() };
  if (etag) headers.etag = etag;
  return new Response(body, { status: 200, headers });
}

// fetchImpl: () => Promise<Response>. cached: 캐시에 미리 넣을 응답(없으면 null)
function setup({ cached = null, fetchImpl }) {
  const store = new Map();
  if (cached) store.set('k', cached);
  const msgs = [];
  const pending = [];
  const ctx = {
    self: { addEventListener() {}, clients: { matchAll: async () => [{ postMessage: (m) => msgs.push(m) }] } },
    caches: { open: async () => ({ match: async () => (store.has('k') ? store.get('k').clone() : undefined), put: async (_r, v) => { store.set('k', v); } }) },
    fetch: fetchImpl,
    Response, Date, Promise, URL,
    // NET_WAIT(4초)는 테스트에서 20ms 로 줄인다
    setTimeout: (fn, ms, ...a) => setTimeout(fn, ms === 4000 ? 20 : ms, ...a),
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  const event = { waitUntil: (p) => pending.push(p) };
  return { run: () => ctx.staleWhileRevalidate(event, { url: 'https://x/data/QQQ.json' }), msgs, pending, store };
}
const later = (ms, v) => new Promise((r) => setTimeout(() => r(v), ms));

test('캐시가 6시간 안이면 바로 캐시를 주고, 새 것이 다르면 알린다', async () => {
  const t = setup({ cached: res('old', { ageMs: HOUR, etag: 'a' }), fetchImpl: () => later(30, res('new', { etag: 'b' })) });
  const out = await t.run();
  assert.strictEqual(await out.text(), 'old');
  await Promise.all(t.pending);
  assert.strictEqual(t.msgs.length, 1);
  assert.strictEqual(t.msgs[0].type, 'data-updated');
});

test('캐시가 6시간보다 오래됐고 네트워크가 제때 오면 새 것을 주고, 알리지 않는다', async () => {
  const t = setup({ cached: res('old', { ageMs: 30 * HOUR, etag: 'a' }), fetchImpl: () => later(5, res('new', { etag: 'b' })) });
  const out = await t.run();
  assert.strictEqual(await out.text(), 'new');
  await Promise.all(t.pending);
  assert.strictEqual(t.msgs.length, 0);
  assert.strictEqual(await t.store.get('k').clone().text(), 'new'); // 캐시도 새 것으로
});

test('오래된 캐시 + 네트워크가 늦으면 캐시를 주고, 새 것이 오면 알린다', async () => {
  const t = setup({ cached: res('old', { ageMs: 30 * HOUR, etag: 'a' }), fetchImpl: () => later(80, res('new', { etag: 'b' })) });
  const out = await t.run();
  assert.strictEqual(await out.text(), 'old');
  await Promise.all(t.pending);
  assert.strictEqual(t.msgs.length, 1);
});

test('오래된 캐시 + 오프라인이면 캐시를 준다', async () => {
  const t = setup({ cached: res('old', { ageMs: 30 * HOUR }), fetchImpl: () => Promise.reject(new Error('offline')) });
  const out = await t.run();
  assert.strictEqual(await out.text(), 'old');
});

test('date 머리글이 없는 캐시는 오래된 것으로 본다', async () => {
  const bare = new Response('old', { status: 200 });
  const t = setup({ cached: bare, fetchImpl: () => later(5, res('new')) });
  assert.strictEqual(await (await t.run()).text(), 'new');
});

test('캐시가 없으면 네트워크를 기다리고, 실패하면 오류 응답', async () => {
  const ok = setup({ fetchImpl: () => later(5, res('new')) });
  assert.strictEqual(await (await ok.run()).text(), 'new');
  const bad = setup({ fetchImpl: () => Promise.reject(new Error('offline')) });
  assert.strictEqual((await bad.run()).type, 'error');
});
