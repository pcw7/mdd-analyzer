// 실행: node --test "tests/*.test.js"
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const FMT = require(path.join(__dirname, '..', 'site', 'format.js'));

test('pct: 음수는 진짜 빼기 기호(−), 반올림해서 0이면 기호 없음', () => {
  assert.equal(FMT.pct(-0.115183), '−11.5%');
  assert.equal(FMT.pct(0.0485, 0), '5%');
  assert.equal(FMT.pct(-0.0004), '0.0%');
  assert.equal(FMT.pct(0), '0.0%');
  assert.equal(FMT.pct(null), '–');
  assert.equal(FMT.pct(NaN), '–');
});

test('signedPct: 양수에만 + 를 붙인다', () => {
  assert.equal(FMT.signedPct(0.094), '+9.4%');
  assert.equal(FMT.signedPct(-0.034), '−3.4%');
  assert.equal(FMT.signedPct(0.0004), '0.0%');
});

test('money: 통화별 소수 자리와 빈 값', () => {
  assert.equal(FMT.money(null, 'USD'), '–');
  assert.match(FMT.money(1253000, 'KRW'), /1,253,000$/); // 원화는 소수 없음
  assert.match(FMT.money(722.98, 'USD'), /722\.98$/);
  assert.match(FMT.money(0.5, 'USD'), /0\.5000$/); // 1 미만은 소수 4자리
  assert.equal(FMT.money(12.3456), '12.35'); // 통화가 없으면 숫자만
  assert.equal(FMT.money(5, 'ab'), '5 ab'); // 잘못된 통화 코드면 숫자 + 코드
  assert.equal(FMT.int(6978), '6,978');
});

test('spanParts/span: 일·개월·년으로 나눈다', () => {
  assert.deepEqual(FMT.spanParts(30), [[30, '일']]);
  assert.deepEqual(FMT.spanParts(31), [[1, '개월']]);
  assert.deepEqual(FMT.spanParts(365), [[1, '년']]);
  assert.deepEqual(FMT.spanParts(6008), [[16, '년'], [5, '개월']]);
  assert.equal(FMT.spanParts(null), null);
  assert.equal(FMT.span(6008), '16년 5개월');
  assert.equal(FMT.span(null), '–');
});

test('localISO: 현지 날짜를 YYYY-MM-DD 로', () => {
  assert.equal(FMT.localISO(new Date(2024, 1, 9)), '2024-02-09');
});

test('timeTicks: 2년 이상은 연 단위, 짧으면 월 단위 눈금', () => {
  const at = (y, m = 0, d = 1) => Date.UTC(y, m, d);

  const long = FMT.timeTicks(at(2010, 5), at(2020, 5), 900); // 10년, 눈금 최대 8개 → 2년 간격
  assert.equal(long.mode, 'year');
  assert.deepEqual(long.ticks.map((t) => new Date(t.value).getUTCFullYear()), [2012, 2014, 2016, 2018, 2020]);
  assert.ok(long.ticks.every((t) => t.value >= at(2010, 5) && t.value <= at(2020, 5)));

  const short = FMT.timeTicks(at(2024, 0, 15), at(2024, 6, 15), 900); // 6개월 → 매달 1일
  assert.equal(short.mode, 'month');
  assert.deepEqual(short.ticks.map((t) => new Date(t.value).getUTCMonth() + 1), [2, 3, 4, 5, 6, 7]);

  const narrow = FMT.timeTicks(at(2010, 5), at(2020, 5), 200); // 폭이 좁으면 눈금을 3개 이하로
  assert.ok(narrow.ticks.length <= 3);
});
