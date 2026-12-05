// 실행: node --test "tests/*.test.js"
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const MDD = require(path.join(__dirname, '..', 'site', 'mdd.js'));

const close = (a, b, tol = 1e-12) => Math.abs(a - b) <= tol;
const day = (iso) => MDD.isoToDay(iso);

// 평일 n일의 일 번호
function weekdays(startIso, n) {
  const out = [];
  let d = day(startIso);
  while (out.length < n) {
    const wd = new Date(d * 864e5).getUTCDay();
    if (wd !== 0 && wd !== 6) out.push(d);
    d++;
  }
  return out;
}

// 100 → 120(고점) → 90 → 60(저점, -50%) → 130(회복·새 고점) → 117(-10%, 진행 중)
const PRICES = [100, 120, 90, 60, 130, 117];
const DAYS = weekdays('2020-01-01', PRICES.length); // 01-01(수) ~ 01-08(수)

test('날짜 변환', () => {
  assert.equal(MDD.dayToISO(0), '1970-01-01');
  assert.equal(MDD.isoToDay('2020-01-01'), 18262);
  assert.equal(MDD.dayToISO(MDD.isoToDay('2026-10-28')), '2026-10-28');
  assert.equal(MDD.isoToDay('not-a-date'), null);
});

test('고점 대비 하락률', () => {
  const dd = MDD.drawdown(PRICES).map((v) => Math.round(v * 1e4) / 1e4);
  assert.deepEqual(dd, [0, 0, -0.25, -0.5, 0, -0.1]);
});

test('분포표는 각 구간보다 덜 빠진 날을 센다', () => {
  const rows = Object.fromEntries(MDD.distribution(MDD.drawdown(PRICES)).map((r) => [r.level, r]));
  assert.equal(rows[0].days, 3); // 고점에 있던 날
  assert.equal(rows[-5].days, 3);
  assert.equal(rows[-10].days, 4); // 정확히 -10%인 날 포함
  assert.equal(rows[-25].days, 5);
  assert.equal(rows[-50].days, 6);
  assert.equal(rows[-100].days, 6);
  assert.equal(rows[-10].bucket_days, 1);
  assert.ok(close(rows[-50].cum_pct, 1));
  assert.equal(Object.values(rows).reduce((s, r) => s + r.bucket_days, 0), 6);
  assert.equal(Object.keys(rows).length, 21);
});

test('하락 구간: 고점·저점·회복, 진행 중인 구간', () => {
  const dd = MDD.drawdown(PRICES);
  const eps = MDD.episodes(DAYS, PRICES, dd);
  assert.equal(eps.length, 2);
  const [a, b] = eps;
  assert.equal(a.peak_price, 120);
  assert.equal(a.trough_price, 60);
  assert.ok(close(a.depth, -0.5));
  assert.equal(a.recovered, true);
  assert.equal(a.decline_days, 2);
  assert.equal(a.recovery_days, 1);
  assert.equal(a.total_days, 3);
  assert.equal(MDD.dayToISO(a.peak_day), '2020-01-02');
  assert.equal(MDD.dayToISO(a.recovery_day), '2020-01-07');
  assert.equal(a.calendar_days, 5);

  assert.equal(b.peak_price, 130);
  assert.equal(b.recovered, false);
  assert.equal(b.recovery_day, null);
  assert.ok(close(b.depth, -0.1));
  assert.equal(b.total_days, 1);
});

test('요약 수치', () => {
  const r = MDD.analyze(DAYS, PRICES);
  const s = r.summary;
  assert.equal(s.ath, 130);
  assert.equal(s.last_close, 117);
  assert.ok(close(s.current_dd, -0.1));
  assert.ok(close(s.mdd, -0.5));
  assert.equal(MDD.dayToISO(s.mdd_peak_day), '2020-01-02');
  assert.equal(MDD.dayToISO(s.mdd_day), '2020-01-06');
  assert.ok(close(s.avg_dd, (-0.25 - 0.5 - 0.1) / 6));
  assert.ok(close(s.deeper_than_now_pct, 2 / 6)); // -25%, -50% 두 날
  assert.equal(s.longest.total_days, 3);
  assert.equal(r.series.days.length, 6);
});

test('가격이 없거나 0 이하인 날은 빼고 계산한다', () => {
  const r = MDD.analyze([1, 2, 3, 4], [100, null, 0, 80]);
  assert.equal(r.summary.days, 2);
  assert.ok(close(r.summary.mdd, -0.2));
});

test('데이터가 하루뿐이면 오류', () => {
  assert.throws(() => MDD.analyze([1], [100]), /너무 적어요/);
});

test('연도별 수익률', () => {
  const days = ['2020-06-01', '2020-12-31', '2021-06-01', '2021-12-31'].map(day);
  const prices = [100, 110, 90, 121];
  const rows = MDD.yearly(days, prices, MDD.drawdown(prices));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].partial, true);
  assert.ok(close(rows[0].return, 0.1));
  assert.ok(close(rows[1].return, 0.1));
  assert.ok(close(rows[1].min_dd, 90 / 110 - 1));
});

test('기간 자르기', () => {
  const days = [10, 11, 12, 15, 16];
  const vals = ['a', 'b', 'c', 'd', 'e'];
  assert.deepEqual(MDD.slice(days, vals, 11, 15).values, ['b', 'c', 'd']);
  assert.deepEqual(MDD.slice(days, vals, 13, null).values, ['d', 'e']);
  assert.deepEqual(MDD.slice(days, vals, null, 11).values, ['a', 'b']);
  assert.deepEqual(MDD.slice(days, vals, null, null).values, vals);
  assert.deepEqual(MDD.slice(days, vals, 20, 30).values, []);
});

test('원화 환산: 직전 환율을 쓰고, 환율 시작 전은 버린다', () => {
  const k = MDD.toKrw([1, 2, 3, 4], [10, 10, 10, 10], [2, 4], [1000, 1200]);
  assert.deepEqual(k.days, [2, 3, 4]);
  assert.deepEqual(k.values, [10000, 10000, 12000]);
});

test('저점매수 구간 = 회복률이 기준을 처음 넘는 구간', () => {
  const rows = [
    { level: 0, cum_pct: 0.1 },
    { level: -5, cum_pct: 0.5 },
    { level: -10, cum_pct: 0.8 },
    { level: -15, cum_pct: 1 },
  ];
  assert.equal(MDD.buyLine(rows, 0.8).level, -10);
  assert.equal(MDD.buyLine(rows, 0.9).level, -15);
  assert.equal(MDD.buyLine(rows, 0.05).level, 0);
});

test('가장 긴 하락 기간이 동률이면 먼저 시작한 구간이 남는다 (진행 중 구간 포함)', () => {
  const prices = [100, 90, 100, 110, 99, 98]; // 구간1: 고점→회복 2일, 구간2: 진행 중 2일
  const days = [1, 2, 3, 4, 5, 6];
  const r = MDD.analyze(days, prices);
  assert.equal(r.episodes.length, 2);
  assert.equal(r.episodes[0].total_days, r.episodes[1].total_days);
  assert.equal(r.summary.longest.recovered, true);
  assert.equal(r.summary.longest.peak_day, 1);
});

test('같은 값의 고점이 여러 날이면 같은 값에 닿은 날을 회복으로 보고 다음 구간을 시작한다', () => {
  const prices = [100, 110, 90, 110, 80];
  const days = [1, 2, 3, 4, 5];
  const eps = MDD.analyze(days, prices).episodes;
  assert.equal(eps.length, 2);
  assert.equal(eps[0].recovered, true);
  assert.equal(eps[0].recovery_day, 4);
  assert.equal(eps[1].peak_day, 4);
  assert.equal(eps[1].recovered, false);
});

test('분포표: 정확히 -5%인 날은 -5% 행에 들어간다 (부동소수 오차 무시)', () => {
  const rows = Object.fromEntries(MDD.distribution(MDD.drawdown([100, 95])).map((r) => [r.level, r]));
  assert.equal(rows[0].days, 1);
  assert.equal(rows[-5].days, 2);
  assert.equal(rows[-5].bucket_days, 1);
});

test('저점매수 구간: 회복률이 기준과 부동소수 오차만큼 다르면 기준을 넘은 것으로 본다', () => {
  const rows = [{ level: 0, cum_pct: 0.5 }, { level: -5, cum_pct: 0.8 - 1e-13 }, { level: -10, cum_pct: 1 }];
  assert.equal(MDD.buyLine(rows, 0.8).level, -5);
  assert.equal(MDD.buyLine([{ level: 0, cum_pct: 0.8 - 1e-9 }, { level: -5, cum_pct: 1 }], 0.8).level, -5);
});

test('원화 환산: 환율이 끝난 뒤에도 마지막 환율을 쓴다', () => {
  const k = MDD.toKrw([1, 2, 3, 9], [1, 1, 1, 1], [1, 2], [1000, 1100]);
  assert.deepEqual(k.values, [1000, 1100, 1100, 1100]);
});

test('원화 환산: 환율 값이 null인 날은 0이 되고, analyze에서 걸러진다', () => {
  const k = MDD.toKrw([1, 2, 3], [10, 10, 10], [1, 2, 3], [1000, null, 1000]);
  assert.deepEqual(k.values, [10000, 0, 10000]);
  assert.equal(MDD.analyze(k.days, k.values).summary.days, 2);
});

test('연도별 수익률: 해가 하나뿐이면 첫 종가 기준의 부분 연도 한 줄', () => {
  const days = ['2020-03-02', '2020-06-01', '2020-09-01'].map(day);
  const prices = [100, 80, 120];
  const rows = MDD.yearly(days, prices, MDD.drawdown(prices));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].partial, true);
  assert.ok(close(rows[0].return, 0.2));
  assert.ok(close(rows[0].min_dd, -0.2));
  assert.equal(rows[0].end_dd, 0);
});

test('기간 자르기: 시작일이 종료일보다 늦으면 빈 결과', () => {
  const r = MDD.slice([10, 11, 12, 15], ['a', 'b', 'c', 'd'], 15, 11);
  assert.deepEqual(r.days, []);
  assert.deepEqual(r.values, []);
});

test('고점 날짜는 그 가격을 마지막으로 찍은 날: 요약의 최고가·최대 하락 고점이 하락장 표와 같다', () => {
  const prices = [100, 110, 90, 110, 80];
  const days = [1, 2, 3, 4, 5];
  const { summary, episodes } = MDD.analyze(days, prices);
  assert.equal(summary.ath_day, 4); // 110을 마지막으로 찍은 날
  assert.equal(summary.mdd_day, 5);
  assert.equal(summary.mdd_peak_day, 4);
  assert.equal(summary.mdd_peak_day, episodes[1].peak_day); // 표의 "고점 → 저점"과 같은 날

  // 한 번도 빠지지 않았으면 첫날이 고점
  const up = MDD.analyze([1, 2, 3], [1, 2, 3]).summary;
  assert.equal(up.mdd, 0);
  assert.equal(up.mdd_peak_day, 1);
});

test('회복 필요 수익률: -50%는 +100%, -75%는 +300%, 하락이 없으면 0', () => {
  assert.ok(close(MDD.recoverNeeded(-0.5), 1.0));
  assert.ok(close(MDD.recoverNeeded(-0.75), 3.0));
  assert.equal(MDD.recoverNeeded(0), 0);
  assert.equal(MDD.recoverNeeded(null), 0);
  assert.equal(MDD.recoverNeeded(0.2), 0);
});

test('analyze 요약에 회복 필요 수익률이 들어간다', () => {
  const days = weekdays('2024-01-01', 3);
  const r = MDD.analyze(days, [100, 50, 80]);
  assert.ok(close(r.summary.mdd_recover_needed, 1.0));
  assert.ok(close(r.summary.recover_needed, 1 / 0.8 - 1));
});

const ep = (depth, total_days, recovered) => ({ depth, total_days, calendar_days: total_days, recovered });

test('현재 순위: 진행 중인 깊은 하락은 깊이·기간 순위를 센다', () => {
  const eps = [ep(-0.3, 100, true), ep(-0.12, 50, true), ep(-0.05, 10, true), ep(-0.2, 30, false)];
  const r = MDD.currentRank(eps, -0.10);
  assert.equal(r.count, 3);
  assert.equal(r.depth_rank, 2);
  assert.equal(r.length_rank, 3);
  assert.equal(r.current, eps[3]);
});

test('현재 순위: 진행 중이지만 얕은 하락은 순위가 null, count는 그대로', () => {
  const r = MDD.currentRank([ep(-0.3, 100, true), ep(-0.05, 10, false)], -0.10);
  assert.equal(r.count, 1);
  assert.equal(r.depth_rank, null);
  assert.equal(r.length_rank, null);
});

test('현재 순위: 최고가 상태(마지막이 회복됨)이거나 구간이 없으면 null', () => {
  assert.equal(MDD.currentRank([ep(-0.3, 100, true)], -0.10), null);
  assert.equal(MDD.currentRank([], -0.10), null);
});

test('현재 순위: 동률은 같은 순위로 센다', () => {
  const r = MDD.currentRank([ep(-0.2, 30, true), ep(-0.2, 30, false)], -0.10);
  assert.equal(r.depth_rank, 1);
  assert.equal(r.length_rank, 1);
});

const ep2 = (depth, peak, trough, recovery) => ({
  depth, peak_day: peak, trough_day: trough, recovery_day: recovery, recovered: recovery != null,
  calendar_days: (recovery == null ? trough : recovery) - peak, total_days: 0,
});

test('하락장 통계: 회복·미회복이 섞인 구간', () => {
  const eps = [ep2(-0.2, 0, 10, 40), ep2(-0.4, 100, 120, 130), ep2(-0.3, 200, 230, null), ep2(-0.05, 300, 305, 310)];
  const s = MDD.episodeStats(eps, -0.10);
  assert.equal(s.count, 3);
  assert.ok(close(s.avg_depth, -0.3));
  assert.ok(close(s.avg_decline_days, (10 + 20 + 30) / 3));
  assert.ok(close(s.avg_recovery_days, (30 + 10) / 2));
  assert.ok(close(s.avg_total_days, (40 + 30) / 2));
  assert.equal(s.recovered_count, 2);
});

test('하락장 통계: 회복된 구간이 없으면 회복 평균은 null', () => {
  const s = MDD.episodeStats([ep2(-0.2, 0, 10, null)], -0.10);
  assert.equal(s.count, 1);
  assert.equal(s.avg_recovery_days, null);
  assert.equal(s.avg_total_days, null);
  assert.equal(s.recovered_count, 0);
});

test('하락장 통계: 깊은 구간이 없으면 null', () => {
  assert.equal(MDD.episodeStats([ep2(-0.05, 0, 3, 5)], -0.10), null);
  assert.equal(MDD.episodeStats([], -0.10), null);
});

test('기준 도달 기록: 두 번 도달하면 구간 수 2, 마지막 날은 두 번째 도달의 끝', () => {
  const days = [1, 2, 3, 4, 5, 6, 7];
  const dd = [0, -0.2, -0.1, 0, -0.3, -0.16, 0];
  const eps = [{ depth: -0.2 }, { depth: -0.3 }];
  const h = MDD.levelHits(days, dd, eps, -0.15);
  assert.equal(h.count, 2);
  assert.equal(h.last_day, 6);
});

test('기준 도달 기록: 한 번도 닿지 않으면 count 0, last_day null', () => {
  const h = MDD.levelHits([1, 2, 3], [0, -0.05, 0], [{ depth: -0.05 }], -0.15);
  assert.equal(h.count, 0);
  assert.equal(h.last_day, null);
});

test('기준 도달 기록: 지금 도달 중이면 last_day가 마지막 날', () => {
  const h = MDD.levelHits([1, 2, 3], [0, -0.1, -0.2], [{ depth: -0.2 }], -0.15);
  assert.equal(h.count, 1);
  assert.equal(h.last_day, 3);
});

// 분할매수 시뮬레이션: 30일 간격 가격 배열로 분석한 뒤 계획을 돌린다
function simulate(prices, plan, opts) {
  const days = prices.map((_, i) => 1000 + i * 30);
  const r = MDD.analyze(days, prices);
  return MDD.simulateLadder(r.series, r.episodes, plan, opts);
}
const PLAN2 = { budget: 1000, levels: [{ name: '기준1', level: -0.15, share: 0.5 }, { name: '기준2', level: -0.20, share: 0.5 }] };

test('분할매수 시뮬레이션: 기준1·2 체결, 일시 매수·월 분할과 비교', () => {
  // 100(고점) → 85(기준1) → 80(기준2) → 70 → 100(회복)
  const { rows, summary } = simulate([100, 85, 80, 70, 100], PLAN2, { dcaMonths: 3 });
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.equal(r.fills.length, 2);
  assert.deepEqual(r.fills.map((f) => [f.name, f.price, f.amount]), [['기준1', 85, 500], ['기준2', 80, 500]]);
  assert.ok(close(r.invested, 1000));
  assert.ok(close(r.shares, 500 / 85 + 500 / 80));
  assert.ok(close(r.avg_price, 1000 / r.shares));
  assert.ok(close(r.ladder_return, r.shares * 100 / 1000 - 1));
  assert.ok(close(r.lump_return, 100 / 85 - 1));
  // 첫 체결일(85)부터 +0일(85), +30일(80), +61일(그 뒤 첫 거래일 = 회복일 100)에 1000/3씩
  assert.ok(close(r.dca_return, ((1000 / 3) * (1 / 85 + 1 / 80 + 1 / 100) * 100) / 1000 - 1));
  assert.equal(r.eval_day, r.recovery_day);
  assert.equal(r.eval_price, 100);
  assert.equal(summary.count, 1);
  assert.equal(summary.filled, 1);
  assert.ok(close(summary.avg_ladder, r.ladder_return));
  assert.equal(summary.ladder_beats_lump, 1);
  assert.equal(summary.ladder_beats_dca, 1);
});

test('분할매수 시뮬레이션: 닿지 않은 기준은 체결되지 않고 돈도 쓰지 않는다', () => {
  const plan = { budget: 1000, levels: [...PLAN2.levels, { name: '기준3', level: -0.5, share: 0.5 }] };
  const r = simulate([100, 85, 80, 70, 100], { ...plan, levels: [{ ...plan.levels[0], share: 0.25 }, { ...plan.levels[1], share: 0.25 }, plan.levels[2]] }).rows[0];
  assert.deepEqual(r.fills.map((f) => f.name), ['기준1', '기준2']);
  assert.ok(close(r.invested, 500));
});

test('분할매수 시뮬레이션: 진행 중 구간은 마지막 날 종가로 평가한다', () => {
  const r = simulate([100, 85, 80, 70], PLAN2, { dcaMonths: 2 }).rows[0];
  assert.equal(r.recovered, false);
  assert.equal(r.eval_day, 1000 + 3 * 30);
  assert.equal(r.eval_price, 70);
  assert.ok(close(r.ladder_return, (500 / 85 + 500 / 80) * 70 / 1000 - 1));
});

test('분할매수 시뮬레이션: 깊지 않은 구간은 행에 없다', () => {
  const { rows, summary } = simulate([100, 95, 100], PLAN2);
  assert.equal(rows.length, 0);
  assert.equal(summary.count, 0);
  assert.equal(summary.avg_ladder, null);
});

test('분할매수 시뮬레이션: 비중 합이 1보다 작아도 남는 돈은 쓰지 않는다', () => {
  const plan = { budget: 1000, levels: [{ name: '기준1', level: -0.15, share: 0.3 }] };
  const r = simulate([100, 85, 100], plan).rows[0];
  assert.ok(close(r.invested, 300));
  assert.ok(close(r.ladder_return, 100 / 85 - 1));
});

test('분할매수 시뮬레이션: 기준에 닿지 않은 깊은 구간은 수익률이 null', () => {
  const plan = { budget: 1000, levels: [{ name: '기준1', level: -0.5, share: 1 }] };
  const { rows, summary } = simulate([100, 85, 100], plan);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].ladder_return, null);
  assert.equal(rows[0].avg_price, null);
  assert.equal(summary.filled, 0);
});

test('todayPlan: 닿은 기준의 몫을 합쳐 매수액과 남은 현금을 낸다', () => {
  const levels = [
    { name: '기준1', level: -0.15, share: 0.2 }, { name: '기준2', level: -0.2, share: 0.3 },
    { name: '기준3', level: -0.35, share: 0.3 }, { name: '저점매수', level: null, share: 0.2 },
  ];
  const p = MDD.todayPlan(-0.22, levels, 1000);
  assert.deepEqual(p.reached.map((l) => l.name), ['기준1', '기준2']);
  assert.equal(p.next.name, '기준3');
  assert.ok(close(p.gap, 0.65 / 0.78 - 1));
  assert.ok(close(p.share, 0.5));
  assert.ok(close(p.amount, 500));
  assert.ok(close(p.remaining, 500));
});

test('todayPlan: 닿은 기준이 없으면 다음 기준까지의 거리만, 투자금이 없으면 금액은 null', () => {
  const levels = [{ name: '기준1', level: -0.15, share: 0.5 }, { name: '기준2', level: -0.2, share: 0.5 }];
  const p = MDD.todayPlan(-0.1, levels, null);
  assert.equal(p.reached.length, 0);
  assert.equal(p.next.name, '기준1');
  assert.ok(close(p.gap, 0.85 / 0.9 - 1));
  assert.equal(p.share, 0);
  assert.equal(p.amount, null);
  assert.ok(close(MDD.todayPlan(0, levels, 100).gap, -0.15));
  assert.equal(MDD.todayPlan(-0.5, levels, 100).next, null);
  assert.equal(MDD.todayPlan(-0.5, [{ name: '기준1', level: 0, share: 1 }], 100).reached.length, 0);
});

test('afterLevel: 기준에 닿은 뒤 저점까지 더 빠진 폭 — 회복된 하락장만, 기준가 대비', () => {
  const eps = [
    { depth: -0.3, recovered: true }, { depth: -0.2, recovered: true },
    { depth: -0.1, recovered: true }, { depth: -0.5, recovered: false },
  ];
  const a = MDD.afterLevel(eps, -0.2);
  assert.equal(a.count, 2);
  assert.ok(close(a.worst, 0.7 / 0.8 - 1));
  assert.ok(close(a.avg, (0.7 / 0.8 - 1) / 2));
  assert.equal(a.floor, 1);
  assert.equal(MDD.afterLevel(eps, -0.6), null);
  assert.equal(MDD.afterLevel([], -0.1), null);
});

test('similarEpisodes: 지금만큼 빠졌다가 회복한 하락장의 고점 회복 기간 중앙값·최장', () => {
  const eps = [
    { depth: -0.3, recovered: true, calendar_days: 400 }, { depth: -0.25, recovered: true, calendar_days: 100 },
    { depth: -0.2, recovered: true, calendar_days: 50 }, { depth: -0.5, recovered: true, calendar_days: 900 },
    { depth: -0.6, recovered: false, calendar_days: 30 },
  ];
  const s = MDD.similarEpisodes(eps, -0.22);
  assert.equal(s.count, 3);
  assert.equal(s.median_days, 400);
  assert.equal(s.max_days, 900);
  const two = MDD.similarEpisodes(eps, -0.3);
  assert.equal(two.count, 2);
  assert.equal(two.median_days, 650);
  assert.deepEqual(MDD.similarEpisodes(eps, -0.9), { count: 0, median_days: null, max_days: null });
});

test('recentDeeper: 최근 1년 안에서 지금보다 더 빠졌던 날의 비율 (마지막 날 제외, 달력일 창)', () => {
  const d0 = day('2025-01-01');
  const days = [d0 - 400, d0 - 300, d0 - 200, d0 - 100, d0 - 10, d0];
  const dd = [-0.5, -0.3, -0.1, -0.2, -0.25, -0.2];
  const r = MDD.recentDeeper(days, dd, 365);
  assert.equal(r.days, 4); // d0-300 … d0-10
  assert.equal(r.deeper, 2); // -0.3, -0.25
  assert.ok(close(r.share, 0.5));
  assert.equal(MDD.recentDeeper([d0], [0], 365).share, null);
  assert.equal(MDD.recentDeeper(days, [0, 0, 0, 0, 0, 0], 365).deeper, 0);
});

test('krxLimitPrice: 호가 단위로 내린 지정가', () => {
  assert.equal(MDD.krxTick(1999), 1);
  assert.equal(MDD.krxTick(2000), 5);
  assert.equal(MDD.krxTick(199999), 100);
  assert.equal(MDD.krxTick(500000), 1000);
  assert.equal(MDD.krxLimitPrice(61537.4), 61500);
  assert.equal(MDD.krxLimitPrice(19999.9), 19990);
  assert.equal(MDD.krxLimitPrice(20000), 20000);
  assert.equal(MDD.krxLimitPrice(1234.6), 1234);
  assert.equal(MDD.krxLimitPrice(0), null);
});

test('dataAge: 만들어진 지 3.5일 이상이면 낡은 데이터', () => {
  const now = Date.parse('2026-12-08T22:00:00Z');
  assert.equal(MDD.dataAge('2026-12-05T22:17:00Z', now).stale, false); // 3일 (토요일 아침 → 화요일 아침)
  assert.equal(MDD.dataAge('2026-12-05T06:00:00Z', now).stale, true); // 3.67일
  assert.ok(close(MDD.dataAge('2026-12-07T22:00:00Z', now).days, 1));
  assert.deepEqual(MDD.dataAge(undefined, now), { days: null, stale: false });
  assert.deepEqual(MDD.dataAge('없음', now), { days: null, stale: false });
  assert.equal(MDD.dataAge('2026-12-05T06:00:00Z', now, 10).stale, false);
});

test('calendarGrid: 연도 × 월의 최저 하락률과 거래일 수', () => {
  const days = ['2020-12-30', '2020-12-31', '2021-01-04', '2021-01-05', '2021-02-01'].map(day);
  const dd = [0, -0.1, -0.2, -0.05, -0.3];
  const g = MDD.calendarGrid(days, dd);
  assert.deepEqual(g.years, [2020, 2021]);
  assert.equal(g.rows[0][11], -0.1);
  assert.equal(g.rows[1][0], -0.2);
  assert.equal(g.rows[1][1], -0.3);
  assert.equal(g.rows[1][5], null);
  assert.equal(g.counts[1][0], 2);
  assert.equal(g.counts[0][0], 0);
  assert.deepEqual(MDD.calendarGrid([], []).years, []);
});

test('overlayPaths: 고점일을 0일로 맞춘 과거·현재 경로와 중앙값', () => {
  const d0 = day('2024-01-01');
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => d0 + i);
  const r = MDD.analyze(days, [100, 80, 90, 100, 100, 70, 80]);
  const ov = MDD.overlayPaths(r.series, r.episodes, { minDepth: -0.1, maxDays: 10, step: 1 });
  assert.equal(ov.count, 1);
  assert.deepEqual(ov.past[0].pts.map((p) => p.x), [0, 1, 2, 3]);
  assert.ok(close(ov.past[0].pts[1].y, -0.2));
  assert.deepEqual(ov.current.pts.map((p) => [p.x, Number(p.y.toFixed(2))]), [[0, 0], [1, -0.3], [2, -0.2]]);
  assert.equal(ov.median.length, 11);
  assert.ok(close(ov.median[1].y, -0.2));
  assert.ok(close(ov.median[2].y, -0.1));
  assert.equal(ov.median[3].y, 0); // 회복 뒤는 0
  const none = MDD.overlayPaths(r.series, [], {});
  assert.deepEqual([none.count, none.current, none.median.length], [0, null, 0]);
});

test('costStats: 평단 대비 등락률·회복 필요 수익률·평가손익', () => {
  const s = MDD.costStats(100, 80, 120, 10);
  assert.ok(close(s.ratio, -0.2));
  assert.ok(close(s.recover, 0.25));
  assert.ok(close(s.vs_ath, 100 / 120 - 1));
  assert.equal(s.value, 800);
  assert.equal(s.pnl, -200);
  const up = MDD.costStats(100, 130, 120, 0);
  assert.ok(close(up.ratio, 0.3));
  assert.equal(up.recover, 0);
  assert.equal(up.value, null);
  assert.equal(MDD.costStats(0, 80, 120, 1), null);
});

test('parsePlan/formatPlan: 계획 링크 파라미터 왕복과 검증', () => {
  const plan = { levels: [-15, -20, -35], base: 80, budget: 10000000, shares: [25, 25, 25, 25] };
  const text = MDD.formatPlan(plan);
  assert.equal(text, '-15,-20,-35,80,10000000,25,25,25,25');
  assert.deepEqual(MDD.parsePlan(text), plan);
  assert.deepEqual(MDD.parsePlan('15,20,35,80,0,0,0,0,100').levels, [-15, -20, -35]); // 부호는 음수로
  assert.equal(MDD.parsePlan('-15,-20,-35,80,100'), null); // 개수가 모자람
  assert.equal(MDD.parsePlan('-15,-20,-35,0,100,0,0,0,0'), null); // 회복률 범위 밖
  assert.equal(MDD.parsePlan('-15,-20,-35,80,100,0,0,0,101'), null); // 몫 범위 밖
  assert.equal(MDD.parsePlan('a,b'), null);
  assert.equal(MDD.parsePlan(null), null);
});

test('checkSeries·checkPrices·checkIndex: 깨진 JSON 을 한글 문장으로 알린다', () => {
  assert.equal(MDD.checkSeries({ d: [1, 2, 3], close: [1, null, 1.5] }), null);
  assert.match(MDD.checkSeries(null), /형식/);
  assert.match(MDD.checkSeries({ d: [1, 2], close: [1] }), /2개.*1개/);
  assert.match(MDD.checkSeries({ d: [], close: [] }), /비어/);
  assert.match(MDD.checkSeries({ d: [2, 1], close: [1, 1] }), /2번째 날짜/);
  assert.match(MDD.checkSeries({ d: [1, 2], close: [1, -1] }), /2번째 종가/);
  assert.match(MDD.checkSeries({ d: [1, 2], close: [null, null] }), /쓸 수 있는 종가/);
  assert.equal(MDD.checkPrices({ d: [1], close: [1], name: 'QQQ', type: 'ETF', currency: 'USD' }), null);
  assert.match(MDD.checkPrices({ d: [1], close: [1], name: 'QQQ', type: 'ETF' }), /currency/);
  assert.equal(MDD.checkIndex({ tickers: [{ code: 'QQQ', file: 'QQQ.json' }] }), null);
  assert.match(MDD.checkIndex({ tickers: [] }), /비어/);
  assert.match(MDD.checkIndex({ tickers: [{ code: 'QQQ' }] }), /1번째/);
  assert.match(MDD.checkIndex({}), /tickers/);
});

test('parseSettings·levelStatus·levelCopyText·presetStart·checkLadder: 화면에서 옮겨 온 계산', () => {
  const st = MDD.parseSettings('80', ['-15', '20', 'abc']);
  assert.equal(st.base, 0.8);
  assert.deepEqual(st.thresholds.map((t) => t.level), [-0.15, -0.2, 0]);
  assert.equal(MDD.parseSettings('', ['-15', '-20', '-35']).base, 0.8);
  const s = { ath: 100, current_dd: -0.1, last_close: 90 };
  assert.deepEqual(MDD.levelStatus(s, -0.2), { price: 80, reached: false, progress: 0.5 });
  assert.equal(MDD.levelStatus(s, -0.1).reached, true);
  assert.equal(MDD.levelStatus(s, 0).progress, 1);
  assert.deepEqual(MDD.levelCopyText(71234.5, 'KRW', true), { text: '71200', limit: 71200 });
  assert.deepEqual(MDD.levelCopyText(71234.5, 'KRW', false), { text: '71235', limit: null });
  assert.deepEqual(MDD.levelCopyText(123.456, 'USD', false), { text: '123.46', limit: null });
  assert.equal(MDD.presetStart(0), '');
  assert.equal(MDD.presetStart(1, new Date(2024, 1, 29)), '2023-02-28'); // 2/29 → 2/28
  assert.equal(MDD.presetStart(4, new Date(2024, 1, 29)), '2020-02-29');
  assert.equal(MDD.presetStart(5, new Date(2026, 11, 5)), '2021-12-05');
  const ok = MDD.checkLadder('1000', ['25', '25', '25', '25']);
  assert.equal(ok.error, null);
  assert.deepEqual(ok.shares, [0.25, 0.25, 0.25, 0.25]);
  assert.equal(ok.total, 100);
  assert.match(MDD.checkLadder('', ['25', '25', '25', '25']).error, /투자금/);
  assert.match(MDD.checkLadder('1000', ['50', '50', '50', '0']).error, /150%/);
  assert.deepEqual(MDD.checkLadder('1000', ['-5', 'x', '', '10']).shares, [0, 0, 0, 0.1]);
});

test('buildViews: 기간·배당·환율 조합과 오류 문장', () => {
  const raw = { symbol: 'QQQ', currency: 'USD', d: [1, 2, 3, 4, 5], close: [100, 90, 95, 80, 100], adj: [101, 91, 96, 81, 101] };
  const v = MDD.buildViews(raw, {});
  assert.equal(v.native.currency, 'USD');
  assert.equal(v.krw, null);
  assert.match(v.krwNote, /환율 데이터가 없어서/);
  assert.equal(v.adjusted, false);
  const fx = { d: [2, 3, 4, 5], close: [1300, 1300, 1300, 1300] };
  const w = MDD.buildViews(raw, { fx, adjusted: true });
  assert.equal(w.adjusted, true);
  assert.equal(w.krw.currency, 'KRW');
  assert.match(w.krwNote, /1970\.01\.03부터/); // 환율이 하루 늦게 시작
  assert.equal(w.krw.summary.last_close, 101 * 1300);
  assert.equal(MDD.buildViews({ ...raw, currency: 'KRW' }, {}).krwNote, null);
  assert.throws(() => MDD.buildViews(raw, { start: '1970-01-05', end: '1970-01-02' }), /시작일이 종료일보다/);
  assert.throws(() => MDD.buildViews(raw, { start: '1970-01-06' }), /너무 적어요/);
});

test('periodStats: 최근 N일·올해·전체의 수익률과 그 기간 최대 하락, 자료가 짧은 기간은 null', () => {
  // 2025-12-01(월)부터 평일 30일: 100 에서 하루 1씩 오르다 20일째에 10 빠지고 다시 오름
  const days = weekdays('2025-12-01', 30);
  const px = days.map((_, i) => (i < 20 ? 100 + i : 100 + i - 10));
  const r = Object.fromEntries(MDD.periodStats(days, px).map((p) => [p.key, p]));
  assert.equal(r.all.startDay, days[0]);
  assert.ok(close(r.all.ret, px[29] / 100 - 1));
  assert.ok(close(r.all.mdd, px[20] / px[19] - 1)); // 119 → 110
  // 올해: 2026 년 첫 거래일(1/1 은 목요일) 직전 종가가 기준
  const jan1 = MDD.isoToDay('2026-01-01');
  const i0 = days.findIndex((d) => d >= jan1);
  assert.equal(r.ytd.startDay, days[i0]);
  assert.ok(close(r.ytd.ret, px[29] / px[i0 - 1] - 1));
  // 30일 창: 기준은 창 시작 직전 거래일
  const from = days[29] - 30;
  const j0 = days.findIndex((d) => d >= from);
  assert.equal(r['1m'].startDay, days[j0]);
  assert.ok(close(r['1m'].ret, px[29] / px[j0 - 1] - 1));
  // 자료(약 6주)보다 긴 창은 null
  assert.equal(r['3m'].ret, null);
  assert.equal(r['1y'].startDay, null);
  assert.deepEqual(MDD.periodStats([1], [1]).map((p) => p.ret), MDD.PERIODS.map(() => null));
});
