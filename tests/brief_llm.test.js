'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { DEFAULT_MODELS, parseModels, createLlm, buildMessages, parseReply } = require('../scripts/brief_llm.js');

const facts = [
  { id: 'px.chg', kind: 'move', value: -0.078, unit: 'pct', date: '2026-12-05' },
  { id: 'px.move_x', kind: 'move', value: 3.2, unit: 'x', date: '2026-12-05' },
];
const entry = { ticker: 'TEST' };
const good = JSON.stringify({ sentences: [{ text: '하루 새 {px.chg} 움직였어요.', refs: ['px.chg'] }] });
const ok = (content) => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }] }) });
const http = (status) => ({ ok: false, status, json: async () => ({}) });

function fake(...steps) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const s = steps[Math.min(calls.length - 1, steps.length - 1)];
    if (s instanceof Error) throw s;
    return s;
  };
  fn.calls = calls;
  return fn;
}
const M = ['a/x:free', 'b/y:free', 'c/z:free'];

test('기본 모델은 모두 :free', () => {
  assert.ok(DEFAULT_MODELS.length >= 3 && DEFAULT_MODELS.every((m) => m.endsWith(':free')));
});

test('parseModels: 무료가 아닌 id 는 거부(재정의 포함)', () => {
  assert.deepStrictEqual(parseModels('a/x:free, openai/gpt-4o ,b/y'), { models: ['a/x:free'], rejected: ['openai/gpt-4o', 'b/y'] });
  assert.deepStrictEqual(parseModels('', ['q/w:free']), { models: ['q/w:free'], rejected: [] });
  assert.deepStrictEqual(parseModels(undefined, ['p/q', 'r/s:free']), { models: ['r/s:free'], rejected: ['p/q'] });
});

test('요청 헤더와 본문', async () => {
  const f = fake(ok(good));
  const llm = createLlm({ apiKey: 'sk-test', models: M, fetchImpl: f });
  const r = await llm.write(entry, facts);
  assert.strictEqual(r.model, 'a/x:free');
  assert.deepStrictEqual(r.sentences, [{ raw: '하루 새 {px.chg} 움직였어요.', refs: ['px.chg'] }]);
  const c = f.calls[0];
  assert.strictEqual(c.url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.strictEqual(c.init.method, 'POST');
  assert.strictEqual(c.init.headers.Authorization, 'Bearer sk-test');
  assert.strictEqual(c.init.headers['Content-Type'], 'application/json');
  assert.strictEqual(c.init.headers['HTTP-Referer'], 'https://pcw7.github.io/mdd-analyzer/');
  assert.strictEqual(c.init.headers['X-Title'], 'MDD Analyzer');
  assert.strictEqual(c.body.model, 'a/x:free');
  assert.strictEqual(c.body.temperature, 0.2);
  assert.strictEqual(c.body.max_tokens, 500);
  assert.ok(!('response_format' in c.body));
});

test('유료 id 는 요청하지 않는다', async () => {
  const f = fake(ok(good));
  const llm = createLlm({ apiKey: 'k', models: ['openai/gpt-4o', 'a/x:free'], fetchImpl: f });
  await llm.write(entry, facts);
  assert.deepStrictEqual(f.calls.map((c) => c.body.model), ['a/x:free']);
});

test('코드 울타리 JSON 도 읽는다', () => {
  assert.deepStrictEqual(parseReply('```json\n' + good + '\n```'), [{ raw: '하루 새 {px.chg} 움직였어요.', refs: ['px.chg'] }]);
  assert.strictEqual(parseReply('아무 말'), null);
  assert.strictEqual(parseReply('{"sentences":[]}'), null);
  assert.strictEqual(parseReply('{"sentences":[{"text":"a","refs":"x"}]}'), null);
  const four = JSON.stringify({ sentences: [1, 2, 3, 4].map((i) => ({ text: 's' + i, refs: [] })) });
  assert.strictEqual(parseReply(four).length, 3);
});

test('엉터리 답 → 다음 모델', async () => {
  const f = fake(ok('죄송해요'), ok(good));
  const r = await createLlm({ apiKey: 'k', models: M, fetchImpl: f }).write(entry, facts);
  assert.strictEqual(r.model, 'b/y:free');
});

test('500 → 다음 모델', async () => {
  const f = fake(http(500), ok(good));
  const r = await createLlm({ apiKey: 'k', models: M, fetchImpl: f }).write(entry, facts);
  assert.strictEqual(r.model, 'b/y:free');
});

test('시간 초과 → 다음 모델', async () => {
  const e = new Error('timeout'); e.name = 'TimeoutError';
  const f = fake(e, ok(good));
  const r = await createLlm({ apiKey: 'k', models: M, fetchImpl: f }).write(entry, facts);
  assert.strictEqual(r.model, 'b/y:free');
});

test('모두 실패하면 null', async () => {
  const llm = createLlm({ apiKey: 'k', models: M, fetchImpl: fake(http(500)) });
  assert.strictEqual(await llm.write(entry, facts), null);
  assert.strictEqual(llm.state.attempts, 3);
  assert.strictEqual(llm.state.stopped, false);
});

for (const code of [429, 402, 401, 403]) {
  test(`${code} → 중단, 이후 호출은 fetch 없음`, async () => {
    const f = fake(http(code), ok(good));
    const llm = createLlm({ apiKey: 'sk-secret', models: M, fetchImpl: f });
    assert.strictEqual(await llm.write(entry, facts), null);
    assert.strictEqual(llm.state.stopped, true);
    assert.strictEqual(llm.state.reason, String(code));
    assert.ok(!JSON.stringify(llm.state).includes('sk-secret'));
    assert.strictEqual(await llm.write(entry, facts), null);
    assert.strictEqual(f.calls.length, 1);
  });
}

test('maxAttempts 는 호출 전체가 공유', async () => {
  const f = fake(http(500));
  const llm = createLlm({ apiKey: 'k', models: M, fetchImpl: f, maxAttempts: 4 });
  await llm.write(entry, facts);
  await llm.write(entry, facts);
  assert.strictEqual(f.calls.length, 4);
  assert.strictEqual(llm.state.stopped, true);
  assert.strictEqual(llm.state.reason, 'attempts');
  await llm.write(entry, facts);
  assert.strictEqual(f.calls.length, 4);
});

test('키나 모델이 없으면 fetch 없이 null', async () => {
  const f = fake(ok(good));
  assert.strictEqual(await createLlm({ apiKey: '', models: M, fetchImpl: f }).write(entry, facts), null);
  assert.strictEqual(await createLlm({ apiKey: 'k', models: [], fetchImpl: f }).write(entry, facts), null);
  assert.strictEqual(f.calls.length, 0);
});

test('프롬프트에 사실과 숫자 금지 규칙', () => {
  const [sys, usr] = buildMessages(entry, facts);
  assert.strictEqual(sys.role, 'system');
  assert.strictEqual(usr.role, 'user');
  assert.ok(sys.content.includes('자리표시자') && sys.content.includes('숫자'));
  assert.ok(usr.content.includes('"px.chg"') && usr.content.includes('−7.8%') && usr.content.includes('3.2배'));
});

test('429 제공사 공용 한도(upstream)는 다음 모델로, 하루 무료 한도면 멈춤', async () => {
  const say = (msg) => ({ ok: false, status: 429, text: async () => JSON.stringify({ error: { message: 'Provider returned error', code: 429, metadata: { raw: msg } } }) });
  let f = fake(say('google/gemma-4-31b-it:free is temporarily rate-limited upstream. Please retry shortly'), ok(good));
  let llm = createLlm({ apiKey: 'k', models: M, fetchImpl: f });
  const r = await llm.write(entry, facts);
  assert.ok(r && r.model === M[1]);
  assert.strictEqual(llm.state.stopped, false);
  f = fake(say('Rate limit exceeded: free-models-per-day'), ok(good));
  llm = createLlm({ apiKey: 'k', models: M, fetchImpl: f });
  assert.strictEqual(await llm.write(entry, facts), null);
  assert.strictEqual(llm.state.reason, '429');
});
