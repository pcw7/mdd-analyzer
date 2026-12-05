// 실행: node --test "tests/*.test.js"
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const alerts = require(path.join(__dirname, '..', 'scripts', 'alerts.js'));
const MDD = require(path.join(__dirname, '..', 'site', 'mdd.js'));

test('crossings: 기준 위에서 아래로 내려온 것만 고른다', () => {
  const levels = alerts.DEFAULT_LEVELS;
  assert.deepEqual(alerts.crossings(-0.12, -0.21, levels).map((l) => l.name), ['기준1', '기준2']);
  assert.deepEqual(alerts.crossings(-0.21, -0.25, levels), []); // 이미 아래였으면 다시 알리지 않는다
  assert.deepEqual(alerts.crossings(-0.25, -0.12, levels), []); // 올라온 건 알리지 않는다
  assert.deepEqual(alerts.crossings(null, -0.5, levels), []); // 이전 값이 없으면 알리지 않는다
  assert.deepEqual(alerts.crossings(-0.1, -0.15, levels).map((l) => l.name), ['기준1']); // 딱 기준도 진입
});

test('levelsFor: 기준1~3에 저점매수 구간을 더하고, ETF는 회복률 80%를 쓴다', () => {
  // 하락률이 0, -0.2, -0.4 인 날이 각각 1/3: -5%~-20% 행의 회복률은 1/3, -25%~-40% 행은 2/3, 그 아래는 1
  const dd = [0, -0.2, -0.4];
  const dist = MDD.distribution(dd);
  const etf = alerts.levelsFor('ETF', dist);
  assert.equal(etf.length, 4);
  assert.equal(etf[3].name, '저점매수');
  assert.equal(etf[3].level, -0.4); // 회복률이 80%를 처음 넘는 구간(100%)은 -40%
  const stock = alerts.levelsFor('EQUITY', dist);
  assert.equal(stock[3].level, -0.4);
});

test('formatMessage: 한글 문장과 사이트 링크', () => {
  const text = alerts.formatMessage([
    { code: 'QQQ', label: null, cur: 'USD', level: { name: '기준2', level: -0.2 }, price: 607.73, lastClose: 600.1, dd: -0.21 },
  ], { date: '12.05', site: 'https://example.test/' });
  assert.match(text, /^📉 MDD 분석기 알림 \(12\.05\)/);
  assert.match(text, /QQQ가 기준2\(−20%\) 아래로 내려왔어요/);
  assert.match(text, /607\.73/);
  assert.match(text, /−21\.0%/);
  assert.match(text, /https:\/\/example\.test\/\?q=QQQ$/);
  assert.equal(alerts.formatMessage([]), '');
});

test('findAlerts: 새 데이터와 이전 index.json을 비교한다', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdd-alerts-'));
  const d = [1, 2, 3, 4];
  // 고점 100 → 지금 78 (-22%): 이전 배포에서는 -12% 였다 → 기준1·기준2 진입
  fs.writeFileSync(path.join(dir, 'QQQ.json'), JSON.stringify({ name: 'QQQ', type: 'ETF', currency: 'USD', d, close: [100, 90, 95, 78] }));
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({
    generated_at: '2026-12-05T02:00:00+00:00',
    tickers: [{ code: 'QQQ', label: null, file: 'QQQ.json', dd: -0.22 }, { code: 'NEW', label: null, file: 'NEW.json', dd: -0.5 }],
  }));
  const prev = { tickers: [{ code: 'QQQ', dd: -0.12 }] }; // NEW는 이전에 없던 종목 → 건너뛴다
  const { items, generatedAt } = alerts.findAlerts(dir, prev);
  assert.equal(generatedAt, '2026-12-05T02:00:00+00:00');
  assert.deepEqual(items.map((i) => i.level.name), ['기준1', '기준2']);
  assert.ok(Math.abs(items[0].dd - -0.22) < 1e-9);
  assert.ok(Math.abs(items[1].price - 80) < 1e-9); // 100 × (1 − 0.2)
  fs.rmSync(dir, { recursive: true, force: true });
});

test('formatMessage: 데이터 경고만 있어도 보내고, 사이트 링크는 붙이지 않는다', () => {
  const text = alerts.formatMessage([], {
    date: '12.05', site: 'https://x/', warnings: [{ code: 'BTCUSD', label: '비트코인', text: '2026-12-01 ~ 2026-12-03 사이 1일이 비어 있어요' }],
  });
  assert.match(text, /⚠ 데이터 점검/);
  assert.ok(text.includes('비트코인(BTCUSD): 2026-12-01 ~ 2026-12-03 사이 1일이 비어 있어요'));
  assert.ok(!text.includes('https://x/'));
});

test('findAlerts: 이전 배포에 없던 경고만 고른다', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdd-alerts-'));
  const d = [20000, 20001, 20002];
  const close = [100, 100, 100];
  fs.writeFileSync(path.join(dir, 'A.json'), JSON.stringify({ d, close, type: 'EQUITY', currency: 'USD' }));
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({
    generated_at: '2026-12-05T00:00:00+00:00',
    tickers: [{ code: 'A', label: 'A', file: 'A.json', dd: 0, warnings: ['옛 경고', '새 경고'] }],
  }));
  const prev = { tickers: [{ code: 'A', dd: 0, warnings: ['옛 경고'] }] };
  const { items, warnings } = alerts.findAlerts(dir, prev);
  assert.equal(items.length, 0);
  assert.deepEqual(warnings, [{ code: 'A', label: 'A', text: '새 경고' }]);
});

test('crossings: 기준선 바로 위에서 오르내릴 때는 다시 알리지 않는다 (0.5%p 위에 있었던 적이 있어야)', () => {
  const levels = [{ name: '기준1', level: -0.15 }];
  const hover = [-0.149, -0.151, -0.148, -0.152, -0.149];
  assert.equal(alerts.crossings(-0.149, -0.152, levels, hover).length, 0);
  assert.equal(alerts.crossings(-0.148, -0.151, levels, [-0.10, ...hover]).length, 1); // 최근 10거래일 안에 -10% 였음
  assert.equal(alerts.crossings(-0.148, -0.151, levels, [-0.10, ...Array(10).fill(-0.149)]).length, 0); // 11일 전은 안 센다
  assert.equal(alerts.crossings(-0.14, -0.151, levels, hover).length, 1); // 이전 배포 값 자체가 0.5%p 위
  assert.equal(alerts.crossings(-0.149, -0.152, levels, null).length, 1); // 최근 값이 없으면 전처럼
});

test('levelsFor: 종목별 기준(levels)이 있으면 그것을 쓰고, 모양이 틀리면 기본값', () => {
  const dist = MDD.distribution([0, -0.2, -0.4]);
  const custom = alerts.levelsFor('ETF', dist, [20, -35, 50]);
  assert.deepEqual(custom.slice(0, 3).map((l) => [l.name, l.level]), [['기준1', -0.2], ['기준2', -0.35], ['기준3', -0.5]]);
  assert.equal(custom[3].name, '저점매수');
  assert.equal(alerts.levelsFor('ETF', dist, [1, 2])[0].level, -0.15);
  assert.equal(alerts.levelsFor('ETF', dist, null)[1].level, -0.2);
});

test('chunkMessage: 4,096자를 넘으면 줄 단위로 나눈다', () => {
  const lines = Array.from({ length: 5 }, (_, i) => `${i}`.repeat(1000));
  const parts = alerts.chunkMessage(lines.join('\n'));
  assert.equal(parts.length, 2);
  assert.equal(parts[0].split('\n').length, 4);
  assert.equal(alerts.chunkMessage('짧아요').length, 1);
  assert.equal(alerts.chunkMessage('x'.repeat(5000), 100)[0].length, 100);
});

test('sendTelegram: 실패하면 재시도하고, 4xx 는 바로 멈추고, 긴 글은 나눠 보낸다', async () => {
  const saved = [process.env.TELEGRAM_BOT_TOKEN, process.env.TELEGRAM_CHAT_ID];
  process.env.TELEGRAM_BOT_TOKEN = 'secret-token';
  process.env.TELEGRAM_CHAT_ID = '1';
  try {
    let calls = 0;
    const flaky = async () => { calls++; return calls < 3 ? { ok: false, status: 502, text: async () => 'bad gateway' } : { ok: true }; };
    assert.equal(await alerts.sendTelegram('안녕', { fetchImpl: flaky, sleep: async () => {} }), true);
    assert.equal(calls, 3);
    calls = 0;
    const forbidden = async () => { calls++; return { ok: false, status: 403, text: async () => 'secret-token leaked' }; };
    await assert.rejects(() => alerts.sendTelegram('안녕', { fetchImpl: forbidden, sleep: async () => {} }), (err) => {
      assert.ok(!err.message.includes('secret-token')); // 토큰은 가린다
      return err.message.includes('403');
    });
    assert.equal(calls, 1);
    calls = 0;
    const ok = async () => { calls++; return { ok: true }; };
    await alerts.sendTelegram('x'.repeat(9000), { fetchImpl: ok });
    assert.equal(calls, 3); // 4,096 + 4,096 + 808
  } finally {
    [process.env.TELEGRAM_BOT_TOKEN, process.env.TELEGRAM_CHAT_ID] = saved.map((v) => v ?? '');
    if (!saved[0]) delete process.env.TELEGRAM_BOT_TOKEN;
    if (!saved[1]) delete process.env.TELEGRAM_CHAT_ID;
  }
});

test('recoveries·newHigh·weeklyDue·statusOf: 복귀·신고점·주간 요약 판정', () => {
  const levels = [{ name: '기준1', level: -0.15 }, { name: '기준2', level: -0.2 }, { name: '저점매수', level: -0.4 }];
  assert.deepEqual(alerts.recoveries(-0.22, -0.1, levels).map((l) => l.name), ['기준1', '기준2']);
  assert.deepEqual(alerts.recoveries(-0.22, -0.148, levels).map((l) => l.name), ['기준2']); // 기준1은 0.5%p 위까지 아직
  assert.equal(alerts.recoveries(null, -0.1, levels).length, 0);
  assert.equal(alerts.newHigh(-0.06, 0), true);
  assert.equal(alerts.newHigh(-0.02, 0), false); // 5% 는 빠졌어야
  assert.equal(alerts.newHigh(-0.1, -0.01), false);
  assert.equal(alerts.weeklyDue('2026-12-07T22:30:00Z', '2026-12-04T22:30:00Z'), true); // 화요일 07:30 KST, 이전은 토요일
  assert.equal(alerts.weeklyDue('2026-12-08T01:30:00Z', '2026-12-07T22:30:00Z'), false); // 같은 화요일의 두 번째 실행
  assert.equal(alerts.weeklyDue('2026-12-08T22:30:00Z', null), false); // 수요일
  assert.equal(alerts.statusOf(-0.45, levels), '저점매수 구간');
  assert.equal(alerts.statusOf(-0.25, levels), '기준2 아래');
  assert.equal(alerts.statusOf(-0.05, levels), '');
  assert.deepEqual([...alerts.alertTypes({ ALERT_TYPES: 'entry, weekly' })], ['entry', 'weekly']);
  assert.deepEqual([...alerts.alertTypes({})], ['entry']);
});

test('findAlerts·formatMessage: 복귀·신고점·주간 요약 섹션', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdd-alerts-'));
  fs.writeFileSync(path.join(dir, 'QQQ.json'), JSON.stringify({ name: 'QQQ', type: 'ETF', currency: 'USD', d: [1, 2, 3, 4], close: [100, 78, 90, 100] }));
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({
    generated_at: '2026-12-07T22:30:00+00:00',
    tickers: [{ code: 'QQQ', label: null, file: 'QQQ.json', dd: 0 }],
  }));
  const prev = { generated_at: '2026-12-04T22:30:00+00:00', tickers: [{ code: 'QQQ', dd: -0.22 }] };
  const res = alerts.findAlerts(dir, prev, new Set(['entry', 'recovery', 'ath', 'weekly']));
  assert.equal(res.items.length, 0);
  assert.deepEqual(res.recovered.map((r) => r.level.name), ['기준1', '기준2']);
  assert.equal(res.highs.length, 1);
  assert.deepEqual(res.weekly.map((w) => [w.code, w.status]), [['QQQ', '']]);
  const text = alerts.formatMessage(res.items, { date: '12.08', site: 'https://x/', ...res });
  assert.ok(text.includes('📈 기준 위로 돌아왔어요') && text.includes('🏔 신고점') && text.includes('🗓 주간 요약'));
  assert.ok(text.includes('QQQ가 기준2(−20%) 위로 올라왔어요'));
  assert.equal(alerts.findAlerts(dir, prev).recovered.length, 0); // 기본은 entry 만
  fs.rmSync(dir, { recursive: true, force: true });
});
