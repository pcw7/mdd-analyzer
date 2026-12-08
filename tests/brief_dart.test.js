'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { dartFacts, REPORT_LABELS, labelOf } = require('../scripts/brief_dart.js');

const fx = n => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'dart', n), 'utf8'));
const NOW = new Date('2026-10-08T20:00:00Z'); // KST 10-09 05:00
const KEY = 'SECRETKEY123';

function fake(body, { ok = true, httpStatus = 200 } = {}) {
  const calls = [];
  const f = async (url, opts) => {
    calls.push({ url, opts });
    return { ok, status: httpStatus, json: async () => body };
  };
  f.calls = calls;
  return f;
}
const run = (body, extra = {}) => dartFacts({ corpCode: '00126380', apiKey: KEY, now: NOW, fetchImpl: fake(body), ...extra });

test('키나 고유번호가 없으면 skipped, 호출 없음', async () => {
  for (const o of [{ apiKey: '' }, { apiKey: '  ' }, { apiKey: undefined }, { corpCode: '' }]) {
    const f = fake(fx('list_ok.json'));
    const r = await dartFacts({ corpCode: '00126380', apiKey: KEY, now: NOW, fetchImpl: f, ...o });
    assert.equal(r.status, 'skipped');
    assert.equal(f.calls.length, 0);
    assert.deepEqual(r.facts, []);
  }
});

test('요청 URL 과 KST 날짜', async () => {
  const f = fake(fx('list_none.json'));
  await dartFacts({ corpCode: '00126380', apiKey: KEY, now: NOW, fetchImpl: f });
  const u = new URL(f.calls[0].url);
  assert.equal(u.origin + u.pathname, 'https://opendart.fss.or.kr/api/list.json');
  assert.equal(u.searchParams.get('crtfc_key'), KEY);
  assert.equal(u.searchParams.get('corp_code'), '00126380');
  assert.equal(u.searchParams.get('end_de'), '20261009');
  assert.equal(u.searchParams.get('bgn_de'), '20261003');
  assert.equal(u.searchParams.get('page_count'), '20');
  assert.ok(f.calls[0].opts.signal);
});

test('라벨 매핑: 잠정 실적 · 배당 · 분기 보고서', async () => {
  const r = await run(fx('list_ok.json'));
  assert.equal(r.status, 'ok');
  assert.equal(r.facts[0].value, '잠정 실적');
  assert.equal(r.facts[2].value, '배당 결정');
  assert.equal(r.facts.length, 4);
});

test('소음 제거 · 기재정정 꼬리표 · 가운뎃점 변형 · 최신 2건 · 라벨당 1건', async () => {
  const r = await run(fx('list_mixed.json'));
  assert.equal(r.status, 'ok');
  // 10-08: 배당(기재정정, rcept_no 2) 과 공급 계약(6) → 번호 큰 쪽이 먼저
  assert.deepEqual(r.facts.filter(f => f.unit === 'label').map(f => f.value), ['공급 계약 체결', '배당 결정']);
  assert.equal(r.facts[0].id, 'dart.f1');
  assert.deepEqual(r.facts[0], { id: 'dart.f1', kind: 'filing', value: '공급 계약 체결', unit: 'label', date: '2026-10-08' });
  assert.deepEqual(r.facts[1], { id: 'dart.f1.date', kind: 'filing', value: '2026-10-08', unit: 'date', date: '2026-10-08' });
  assert.equal(r.sources.length, 2);
  assert.equal(r.facts.some(f => /임원|주주총회/.test(String(f.value))), false);
});

test('labelOf 변형', () => {
  assert.equal(labelOf('[기재정정] 주식소각결정'), '주식 소각 결정');
  assert.equal(labelOf('단일판매·공급계약체결'), '공급 계약 체결');
  assert.equal(labelOf('기업설명회(IR) 개최'), '기업 설명회 안내');
  assert.equal(labelOf('임원ㆍ주요주주특정증권등소유상황보고서'), null);
  assert.ok(REPORT_LABELS.length >= 13);
});

test('잘못된 rcept_no 행은 건너뛴다', async () => {
  const r = await run(fx('list_badno.json'));
  assert.equal(r.facts[0].value, '유상증자 결정');
  assert.equal(r.sources.length, 1);
});

test('출처 URL 형식', async () => {
  const r = await run(fx('list_ok.json'));
  assert.equal(r.sources[0].url, 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20261008800123');
  assert.equal(r.sources[0].title, 'DART 잠정 실적 2026-10-08');
});

test('013 → none, 020 → blocked', async () => {
  assert.equal((await run(fx('list_none.json'))).status, 'none');
  assert.equal((await run(fx('list_limit.json'))).status, 'blocked');
});

test('키 오류 코드 → error, 노트에 코드와 메시지, 키는 없다', async () => {
  for (const code of ['010', '011', '012', '021', '100', '101', '800', '900', '901']) {
    const r = await run({ status: code, message: `오류 ${KEY}` });
    assert.equal(r.status, 'error');
    assert.ok(r.note.includes(code));
    assert.ok(!r.note.includes(KEY));
  }
  const r = await run(fx('list_badkey.json'));
  assert.match(r.note, /010.*등록되지 않은 키/);
});

test('HTTP 500 · 네트워크 예외 · 잘못된 JSON → error, 키 없음', async () => {
  const a = await dartFacts({ corpCode: '1', apiKey: KEY, now: NOW, fetchImpl: fake({}, { ok: false, httpStatus: 500 }) });
  assert.equal(a.status, 'error');
  assert.match(a.note, /500/);
  const b = await dartFacts({ corpCode: '1', apiKey: KEY, now: NOW, fetchImpl: async url => { throw new Error('boom ' + url); } });
  assert.equal(b.status, 'error');
  assert.ok(!b.note.includes(KEY));
  const c = await dartFacts({ corpCode: '1', apiKey: KEY, now: NOW, fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad'); } }) });
  assert.equal(c.status, 'error');
});

test('corpName: 응답의 회사 이름이 다르면 공시를 쓰지 않고 error, 같으면(띄어쓰기 · (주) 무시) 그대로', async () => {
  const wrong = await run(fx('list_ok.json'), { corpName: 'SK하이닉스' });
  assert.equal(wrong.status, 'error');
  assert.equal(wrong.facts.length, 0);
  assert.match(wrong.note, /다른 회사\(삼성전자\)/);
  assert.ok(!wrong.note.includes(KEY));
  const right = await run(fx('list_ok.json'), { corpName: '(주) 삼성 전자' });
  assert.equal(right.status, 'ok');
});

test('조회공시: 답변(부인 · 미확정)을 요구보다 먼저, 끝 공백은 무시', () => {
  assert.equal(labelOf('조회공시요구(풍문또는보도)에대한답변(부인)               '), '풍문 부인 답변');
  assert.equal(labelOf('조회공시요구(풍문또는보도)에대한답변(미확정)'), '풍문 답변(미확정)');
  assert.equal(labelOf('조회공시요구(풍문또는보도)'), '거래소 조회 요구');
  assert.equal(labelOf('임원ㆍ주요주주특정증권등소유상황보고서'), null);
});
