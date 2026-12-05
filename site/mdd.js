/*
 * MDD(고점 대비 하락률) 계산 로직.
 *
 * 날짜는 1970-01-01부터 센 "일 번호"(정수)로 다룬다. 하락률은 비율(-0.25 = -25%)이다.
 * 브라우저에서는 window.MDD, Node 테스트에서는 require('./mdd.js')로 쓴다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MDD = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 분포표 구간: 0%, -5%, -10%, ... -100%
  const LEVELS = [0];
  for (let x = 5; x <= 100; x += 5) LEVELS.push(-x);

  // 부동소수 오차로 "정확히 고점"인 날이 -1e-16 같은 값이 되는 것을 막는다.
  const EPS = 1e-9;
  const DAY_MS = 864e5;

  function dayToISO(day) {
    return new Date(day * DAY_MS).toISOString().slice(0, 10);
  }

  function isoToDay(iso) {
    const t = Date.parse(`${iso}T00:00:00Z`);
    return Number.isFinite(t) ? Math.round(t / DAY_MS) : null;
  }

  // 각 날짜의 '그날까지의 최고가 대비 하락률'
  function drawdown(close) {
    const out = new Array(close.length);
    let peak = -Infinity;
    for (let i = 0; i < close.length; i++) {
      if (close[i] > peak) peak = close[i];
      out[i] = close[i] / peak - 1;
    }
    return out;
  }

  // level 행의 days = 하락률이 level 이상(덜 빠진)이었던 날 수.
  // cum_pct(회복률)는 그 비율, bucket_*은 바로 위 행과의 차이.
  function distribution(dd) {
    const n = dd.length;
    const rows = [];
    let prev = 0;
    for (const level of LEVELS) {
      const floor = level / 100 - EPS;
      let days = 0;
      for (let i = 0; i < n; i++) if (dd[i] >= floor) days++;
      rows.push({
        level,
        days,
        cum_pct: days / n,
        bucket_days: days - prev,
        bucket_pct: (days - prev) / n,
      });
      prev = days;
    }
    return rows;
  }

  // 고점 → 저점 → 회복까지를 하나의 하락 구간으로 묶는다(오래된 순).
  function episodes(days, close, dd) {
    const n = dd.length;
    const result = [];

    function record(peakI, recoverI) {
      const stop = recoverI == null ? n : recoverI;
      let troughI = peakI;
      for (let i = peakI; i < stop; i++) if (dd[i] < dd[troughI]) troughI = i;
      const endI = recoverI == null ? n - 1 : recoverI;
      result.push({
        peak_day: days[peakI],
        peak_price: close[peakI],
        trough_day: days[troughI],
        trough_price: close[troughI],
        recovery_day: recoverI == null ? null : days[recoverI],
        depth: dd[troughI],
        decline_days: troughI - peakI,
        recovery_days: recoverI == null ? null : recoverI - troughI,
        total_days: endI - peakI,
        calendar_days: days[endI] - days[peakI],
        recovered: recoverI != null,
      });
    }

    let peakI = 0;
    let underwaterFrom = null;
    for (let i = 0; i < n; i++) {
      if (dd[i] >= -EPS) {
        if (underwaterFrom != null) {
          record(underwaterFrom, i);
          underwaterFrom = null;
        }
        peakI = i;
      } else if (underwaterFrom == null) {
        underwaterFrom = peakI;
      }
    }
    if (underwaterFrom != null) record(underwaterFrom, null);
    return result;
  }

  // 연도별 종가, 수익률, 연중 최대 하락률, 연말 하락률
  function yearly(days, close, dd) {
    const rows = [];
    let prevClose = null;
    let i = 0;
    while (i < days.length) {
      const year = new Date(days[i] * DAY_MS).getUTCFullYear();
      const first = i;
      let minDd = dd[i];
      while (i < days.length && new Date(days[i] * DAY_MS).getUTCFullYear() === year) {
        if (dd[i] < minDd) minDd = dd[i];
        i++;
      }
      const last = close[i - 1];
      const base = prevClose != null ? prevClose : close[first];
      rows.push({
        year,
        close: last,
        return: last / base - 1,
        min_dd: minDd,
        end_dd: dd[i - 1],
        partial: prevClose == null,
      });
      prevClose = last;
    }
    return rows;
  }

  function cleanSeries(days, close) {
    const d = [];
    const c = [];
    for (let i = 0; i < days.length; i++) {
      const v = close[i];
      if (v != null && Number.isFinite(v) && v > 0) {
        d.push(days[i]);
        c.push(v);
      }
    }
    return { days: d, close: c };
  }

  // 차트·요약·분포표·하락장 목록·연도별 요약을 한 번에 계산한다.
  function analyze(rawDays, rawClose) {
    const { days, close } = cleanSeries(rawDays, rawClose);
    if (close.length < 2) throw new Error('분석할 가격 데이터가 너무 적어요.');

    const n = close.length;
    const dd = drawdown(close);
    const eps = episodes(days, close, dd);

    // 고점 날짜 기준: 같은 최고가가 여러 날이면 그 가격을 '마지막으로' 찍은 날. 하락장 구간(episodes)이
    // 하락이 시작된 날을 고점으로 잡는 것과 같은 기준이라, 요약과 표의 고점 날짜가 늘 같다.
    let athI = 0;
    let mddI = 0;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      if (close[i] >= close[athI]) athI = i;
      if (dd[i] < dd[mddI]) mddI = i;
      sum += dd[i];
    }
    // 최대 하락의 고점은 그 저점이 속한 하락 구간의 고점을 그대로 쓴다 (한 번도 안 빠졌으면 첫날).
    const mddEpisode = eps.find((e) => e.depth === dd[mddI]);
    const mddPeakDay = mddEpisode ? mddEpisode.peak_day : days[mddI];

    const currentDd = dd[n - 1];
    let deeper = 0;
    for (let i = 0; i < n; i++) if (dd[i] < currentDd - EPS) deeper++;

    let longest = null;
    for (const e of eps) if (!longest || e.total_days > longest.total_days) longest = e;

    return {
      summary: {
        first_day: days[0],
        last_day: days[n - 1],
        days: n,
        last_close: close[n - 1],
        ath: close[athI],
        ath_day: days[athI],
        current_dd: currentDd,
        recover_needed: recoverNeeded(currentDd),
        mdd: dd[mddI],
        mdd_recover_needed: recoverNeeded(dd[mddI]),
        mdd_day: days[mddI],
        mdd_peak_day: mddPeakDay,
        avg_dd: sum / n,
        deeper_than_now_pct: deeper / n,
        longest,
      },
      series: { days, close, dd },
      distribution: distribution(dd),
      episodes: eps,
      yearly: yearly(days, close, dd),
    };
  }

  // 정렬된 일 번호 배열에서 [startDay, endDay] 범위만 잘라낸다. 비어 있는 끝은 제한 없음.
  function slice(days, values, startDay, endDay) {
    let lo = 0;
    let hi = days.length;
    if (startDay != null) lo = lowerBound(days, startDay);
    if (endDay != null) hi = lowerBound(days, endDay + 1);
    return { days: days.slice(lo, hi), values: values.slice(lo, hi) };
  }

  // 하락률(-0.5)에서 고점까지 되돌아가는 데 필요한 수익률(1.0 = +100%). 하락이 없거나 값이 없으면 0
  function recoverNeeded(dd) {
    if (dd == null || !Number.isFinite(dd) || dd >= 0) return 0;
    if (dd <= -1) return Infinity;
    return 1 / (1 + dd) - 1;
  }

  // 지금 진행 중인 하락(마지막 구간이 회복 전)이 minDepth 이하로 깊은 과거 구간들 중 몇 번째인지.
  // 진행 중인 하락이 없으면 null. 지금 하락이 minDepth보다 얕으면 순위는 null. 동률은 같은 순위
  function currentRank(episodes, minDepth) {
    const last = episodes && episodes.length ? episodes[episodes.length - 1] : null;
    if (!last || last.recovered) return null;
    const deep = episodes.filter((e) => e.depth <= minDepth + EPS);
    const isDeep = last.depth <= minDepth + EPS;
    return {
      current: last,
      count: deep.length,
      depth_rank: isDeep ? deep.filter((e) => e.depth < last.depth - EPS).length + 1 : null,
      length_rank: isDeep ? deep.filter((e) => e.total_days > last.total_days).length + 1 : null,
    };
  }

  // minDepth 이하로 깊은 구간들의 평균 통계. 구간이 없으면 null. 회복 평균은 회복된 구간만 센다
  function episodeStats(episodes, minDepth) {
    const deep = (episodes || []).filter((e) => e.depth <= minDepth + EPS);
    if (!deep.length) return null;
    const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
    const rec = deep.filter((e) => e.recovered);
    return {
      count: deep.length,
      avg_depth: avg(deep.map((e) => e.depth)),
      avg_decline_days: avg(deep.map((e) => e.trough_day - e.peak_day)),
      avg_recovery_days: avg(rec.map((e) => e.recovery_day - e.trough_day)),
      avg_total_days: avg(rec.map((e) => e.calendar_days)),
      recovered_count: rec.length,
    };
  }

  // 하락률 기준(level, 예: -0.15)에 닿은 구간 수와, dd가 기준 이하였던 마지막 날. 한 번도 없으면 last_day는 null
  function levelHits(days, dd, episodes, level) {
    const count = (episodes || []).filter((e) => e.depth <= level + EPS).length;
    let last = null;
    for (let i = dd.length - 1; i >= 0; i--) {
      if (dd[i] <= level + EPS) { last = days[i]; break; }
    }
    return { count, last_day: last };
  }

  // 계획 공유 링크의 plan 파라미터: "t1,t2,t3,base,budget,s0,s1,s2,s3" — 기준 %(3개), 저점매수 회복률 %, 투자금, 몫 %(4개)
  function formatPlan(p) {
    return [...p.levels, p.base, p.budget, ...p.shares].map((v) => Number(v)).join(',');
  }

  // 모양이 틀리면 null. 기준은 음수로 맞추고, 회복률 1~100, 투자금 0 이상, 몫 0~100 만 받는다
  function parsePlan(text) {
    const v = String(text || '').split(',').map(Number);
    if (v.length !== 9 || v.some((x) => !Number.isFinite(x))) return null;
    const levels = v.slice(0, 3).map((x) => -Math.abs(x));
    const base = v[3];
    const budget = v[4];
    const shares = v.slice(5);
    if (levels.some((l) => l < -99) || !(base >= 1 && base <= 100) || !(budget >= 0) || shares.some((s) => s < 0 || s > 100)) return null;
    return { levels, base, budget, shares };
  }

  // 내 평단가 대비 현재 위치. ratio 는 평단 대비 등락률, recover 는 원금 회복에 필요한 수익률(손실일 때만, 아니면 0),
  // vs_ath 는 평단이 최고가 대비 몇 % 인지, value·pnl 은 수량이 있을 때 평가금액·손익. 평단이나 현재가가 없으면 null
  function costStats(cost, last, ath, qty) {
    if (!(cost > 0) || !(last > 0)) return null;
    const ratio = last / cost - 1;
    return {
      ratio,
      recover: ratio < 0 ? recoverNeeded(ratio) : 0,
      vs_ath: ath > 0 ? cost / ath - 1 : null,
      value: qty > 0 ? qty * last : null,
      pnl: qty > 0 ? qty * (last - cost) : null,
    };
  }

  // 고점 기준 겹쳐 보기: minDepth 이하로 빠진 하락장마다 "고점일 = 0일"로 맞춘 경로(x 달력일, y 하락률). maxDays 까지만 자른다.
  // current 는 진행 중인 마지막 하락장(없으면 null), past 는 회복한 것들, median 은 past 의 step 일 간격 중앙값 경로
  // (각 하락장은 회복이 끝난 뒤를 0 으로 본다)
  function overlayPaths(series, episodes, opts) {
    const { minDepth = -0.10, maxDays = 365, step = 7 } = opts || {};
    const { days, dd } = series;
    const paths = [];
    for (const e of episodes || []) {
      if (e.depth > minDepth + EPS) continue;
      const i0 = lowerBound(days, e.peak_day);
      const i1 = e.recovered ? lowerBound(days, e.recovery_day) : days.length - 1;
      const pts = [];
      for (let i = i0; i <= i1; i++) {
        const x = days[i] - e.peak_day;
        if (x > maxDays) break;
        pts.push({ x, y: dd[i] });
      }
      paths.push({ peak_day: e.peak_day, depth: e.depth, recovered: e.recovered, total_days: e.calendar_days, pts });
    }
    const current = paths.length && !paths[paths.length - 1].recovered ? paths.pop() : null;
    const past = paths.filter((p) => p.recovered);
    const median = [];
    if (past.length) {
      const idx = past.map(() => 0);
      const last = past.map(() => 0);
      for (let x = 0; x <= maxDays; x += step) {
        const vals = past.map((p, k) => {
          if (x >= p.total_days) return 0;
          while (idx[k] < p.pts.length && p.pts[idx[k]].x <= x) { last[k] = p.pts[idx[k]].y; idx[k]++; }
          return last[k];
        }).sort((a, b) => a - b);
        const mid = vals.length >> 1;
        median.push({ x, y: vals.length % 2 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2 });
      }
    }
    return { past, current, median, count: past.length };
  }

  // 하락 달력: 연도 × 월 격자. rows[r][m] 은 그 달의 최저 하락률(거래일이 없으면 null), counts[r][m] 은 거래일 수. years 는 오름차순
  function calendarGrid(days, dd) {
    const byYear = new Map();
    for (let i = 0; i < days.length; i++) {
      const d = new Date(days[i] * DAY_MS);
      const y = d.getUTCFullYear();
      const m = d.getUTCMonth();
      let row = byYear.get(y);
      if (!row) {
        row = { min: new Array(12).fill(null), n: new Array(12).fill(0) };
        byYear.set(y, row);
      }
      row.n[m]++;
      if (row.min[m] == null || dd[i] < row.min[m]) row.min[m] = dd[i];
    }
    const years = [...byYear.keys()].sort((a, b) => a - b);
    return { years, rows: years.map((y) => byYear.get(y).min), counts: years.map((y) => byYear.get(y).n) };
  }

  // 데이터가 만들어진 지 며칠 지났는지. 예약 실행은 화~토 아침이라 토요일 데이터가 화요일 아침까지 3일 남짓 정상이고,
  // 그보다 오래됐으면(3.5일 이상) 자동 갱신이 멈춘 것으로 본다. 시각을 못 읽으면 days 는 null
  // 받은 JSON 이 쓸 만한 모양인지. 문제가 있으면 한글 문장, 없으면 null
  // 날짜(d)는 오름차순 숫자, 종가(close)는 같은 길이의 숫자(빠진 날은 null 허용, 하나는 있어야 한다)
  function checkSeries(p) {
    if (!p || typeof p !== 'object') return '데이터 형식이 올바르지 않아요.';
    if (!Array.isArray(p.d) || !Array.isArray(p.close)) return '가격 데이터에 날짜(d)·종가(close) 목록이 없어요.';
    if (!p.d.length) return '가격 데이터가 비어 있어요.';
    if (p.d.length !== p.close.length) return `가격 데이터의 날짜(${p.d.length}개)와 종가(${p.close.length}개) 수가 맞지 않아요.`;
    let valid = 0;
    for (let i = 0; i < p.d.length; i++) {
      if (!Number.isFinite(p.d[i]) || (i && p.d[i] <= p.d[i - 1])) return `가격 데이터 ${i + 1}번째 날짜가 이상해요.`;
      const v = p.close[i];
      if (v != null && (!Number.isFinite(v) || v <= 0)) return `가격 데이터 ${i + 1}번째 종가가 이상해요.`;
      if (v != null) valid++;
    }
    return valid ? null : '가격 데이터에 쓸 수 있는 종가가 없어요.';
  }
  function checkPrices(p) {
    const why = checkSeries(p);
    if (why) return why;
    for (const k of ['name', 'type', 'currency']) if (typeof p[k] !== 'string' || !p[k]) return `가격 데이터에 ${k} 가 없어요.`;
    return null;
  }
  function checkIndex(idx) {
    if (!idx || typeof idx !== 'object' || !Array.isArray(idx.tickers)) return '종목 목록(index.json)에 tickers 가 없어요.';
    if (!idx.tickers.length) return '종목 목록이 비어 있어요.';
    const bad = idx.tickers.findIndex((t) => !t || typeof t.code !== 'string' || typeof t.file !== 'string');
    return bad >= 0 ? `종목 목록 ${bad + 1}번째 항목에 code·file 이 없어요.` : null;
  }

  function dataAge(generatedAt, nowMs, staleDays) {
    const t = Date.parse(generatedAt || '');
    if (!Number.isFinite(t)) return { days: null, stale: false };
    const days = Math.max(0, (nowMs - t) / DAY_MS);
    return { days, stale: days >= (staleDays == null ? 3.5 : staleDays) };
  }

  // 한국거래소 호가 단위(2023-01-25 이후, 코스피·코스닥 공통)
  function krxTick(price) {
    if (price < 2000) return 1;
    if (price < 5000) return 5;
    if (price < 20000) return 10;
    if (price < 50000) return 50;
    if (price < 200000) return 100;
    if (price < 500000) return 500;
    return 1000;
  }

  // 기준가를 호가 단위로 내린 지정가 — 그 가격 이하에서 사는 게 목적이니 올리지 않는다. 가격이 없으면 null
  function krxLimitPrice(price) {
    if (!(price > 0)) return null;
    const tick = krxTick(price);
    return Math.floor(price / tick + EPS) * tick;
  }

  // 최근 windowDays 달력일 동안 지금보다 더 깊게 빠졌던 거래일의 비율. 마지막 날은 "지금"이라 비교에서 뺀다
  function recentDeeper(days, dd, windowDays) {
    const n = days.length;
    if (!n) return { days: 0, deeper: 0, share: null };
    const cur = dd[n - 1];
    const from = days[n - 1] - windowDays;
    let total = 0;
    let deeper = 0;
    for (let i = n - 2; i >= 0 && days[i] >= from; i--) {
      total++;
      if (dd[i] < cur - EPS) deeper++;
    }
    return { days: total, deeper, share: total ? deeper / total : null };
  }

  // 지금만큼(depth 이하로) 빠졌다가 회복한 과거 하락장들이 고점 회복까지 걸린 달력일의 중앙값·최장. 예측이 아니라 과거 기록이다
  function similarEpisodes(episodes, depth) {
    const days = (episodes || []).filter((e) => e.recovered && e.depth <= depth + EPS).map((e) => e.calendar_days).sort((a, b) => a - b);
    if (!days.length) return { count: 0, median_days: null, max_days: null };
    const mid = days.length >> 1;
    return {
      count: days.length,
      median_days: days.length % 2 ? days[mid] : (days[mid - 1] + days[mid]) / 2,
      max_days: days[days.length - 1],
    };
  }

  // 기준(level, 예: -0.2)에 닿은 뒤 그 하락장의 최종 저점까지 더 빠진 폭. 회복이 끝난 하락장만 센다(진행 중인 것은 저점을 모르니까).
  // 폭은 기준가 대비 저점가의 등락률((1+depth)/(1+level)-1, 0 이하). 닿은 하락장이 없으면 null. floor 는 0.5% 안에서 멈춘 횟수
  function afterLevel(episodes, level) {
    const hit = (episodes || []).filter((e) => e.recovered && e.depth <= level + EPS);
    if (!hit.length) return null;
    const drops = hit.map((e) => (1 + e.depth) / (1 + level) - 1);
    return {
      count: hit.length,
      avg: drops.reduce((a, b) => a + b, 0) / drops.length,
      worst: Math.min(...drops),
      floor: drops.filter((d) => d > -0.005).length,
    };
  }

  // 분할매수 계획(기준별 몫)대로 과거 하락장마다 샀다면 어땠는지 계산한다.
  // plan: { budget, levels: [{ name, level, share }] } (share 합이 1보다 작으면 남는 몫은 현금)
  // 비교 대상: 첫 체결일에 예산 전부를 한 번에 사기(lump), 첫 체결일부터 매달 나눠 사기(dca)
  function simulateLadder(series, episodes, plan, opts) {
    const { minDepth = -0.10, dcaMonths = 12 } = opts || {};
    const { days, close, dd } = series;
    const n = days.length;
    const levels = [...plan.levels].sort((a, b) => b.level - a.level);
    const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

    const rows = [];
    for (const e of episodes) {
      if (e.depth > minDepth + EPS) continue;
      const peakI = lowerBound(days, e.peak_day);
      const endI = e.recovered ? lowerBound(days, e.recovery_day) : n - 1;

      const fills = [];
      for (const lv of levels) {
        for (let i = peakI; i <= endI; i++) {
          if (dd[i] <= lv.level + EPS) {
            fills.push({ name: lv.name, level: lv.level, day: days[i], price: close[i], amount: plan.budget * lv.share, i });
            break;
          }
        }
      }
      const invested = fills.reduce((a, f) => a + f.amount, 0);
      const shares = fills.reduce((a, f) => a + f.amount / f.price, 0);
      const evalPrice = close[endI];
      const row = {
        peak_day: e.peak_day, trough_day: e.trough_day, recovery_day: e.recovery_day, recovered: e.recovered, depth: e.depth,
        fills: fills.map(({ i, ...f }) => f),
        invested, shares,
        avg_price: fills.length ? invested / shares : null,
        eval_day: days[endI], eval_price: evalPrice,
        ladder_return: null, lump_return: null, dca_return: null,
      };
      if (fills.length) {
        const first = Math.min(...fills.map((f) => f.i));
        row.ladder_return = (shares * evalPrice) / invested - 1;
        row.lump_return = evalPrice / close[first] - 1;
        const per = plan.budget / dcaMonths;
        let bought = 0;
        let count = 0;
        for (let k = 0; k < dcaMonths; k++) {
          const j = lowerBound(days, days[first] + Math.round(k * 30.44));
          if (j > endI) break;
          bought += per / close[j];
          count++;
        }
        row.dca_return = (bought * evalPrice) / (per * count) - 1;
      }
      rows.push(row);
    }

    const filledRows = rows.filter((r) => r.fills.length);
    return {
      rows,
      summary: {
        count: rows.length,
        filled: filledRows.length,
        avg_ladder: mean(filledRows.map((r) => r.ladder_return)),
        avg_lump: mean(filledRows.map((r) => r.lump_return)),
        avg_dca: mean(filledRows.map((r) => r.dca_return)),
        ladder_beats_lump: filledRows.filter((r) => r.ladder_return > r.lump_return).length,
        ladder_beats_dca: filledRows.filter((r) => r.ladder_return > r.dca_return).length,
      },
    };
  }

  // 오늘의 결론: 현재 하락률(dd)이 어느 기준까지 닿았고, 계획(기준별 몫 share, 0~1)대로면 얼마를 샀을지.
  // levels: [{ name, level, share }] — level 이 null 이거나 0 이상인 것은 뺀다. budget 이 없으면 금액은 null.
  // next 는 아직 닿지 않은 가장 얕은 기준, gap 은 현재가에서 그 기준가까지의 등락률(음수).
  function todayPlan(dd, levels, budget) {
    const ls = (levels || []).filter((l) => l.level != null && l.level < -EPS).sort((a, b) => b.level - a.level);
    const reached = ls.filter((l) => dd <= l.level + EPS);
    const next = ls.find((l) => dd > l.level + EPS) || null;
    const share = reached.reduce((a, l) => a + (l.share > 0 ? l.share : 0), 0);
    const hasBudget = Number.isFinite(budget) && budget > 0;
    return {
      reached,
      next,
      gap: next ? (1 + next.level) / (1 + dd) - 1 : null,
      share,
      amount: hasBudget ? budget * share : null,
      remaining: hasBudget ? budget * (1 - share) : null,
    };
  }

  // 기간별 등락(2차 디자인 5단계): 마지막 거래일 기준 최근 N일(달력일)·올해·전체의 수익률과 그 기간 안의 최대 하락.
  // 기준 종가는 창 시작 직전 거래일의 종가(올해 = 작년 마지막 종가). 자료가 창보다 짧으면 ret·mdd·startDay 는 null
  const PERIODS = [
    { key: '1m', label: '1개월', days: 30 }, { key: '3m', label: '3개월', days: 91 }, { key: 'ytd', label: '올해' },
    { key: '1y', label: '1년', days: 365, years: 1 }, { key: '3y', label: '3년', days: 1096, years: 3 },
    { key: '5y', label: '5년', days: 1826, years: 5 }, { key: '10y', label: '10년', days: 3652, years: 10 },
    { key: 'all', label: '전체', years: 0 },
  ];
  function periodStats(days, close, periods = PERIODS) {
    const n = days.length;
    const none = (p) => ({ ...p, ret: null, mdd: null, startDay: null });
    if (n < 2) return periods.map(none);
    const last = days[n - 1];
    const jan1 = isoToDay(`${dayToISO(last).slice(0, 4)}-01-01`);
    return periods.map((p) => {
      const from = p.key === 'all' ? days[0] : p.key === 'ytd' ? jan1 : last - p.days;
      const i0 = lowerBound(days, from); // 창 안의 첫 거래일
      if (i0 >= n || (p.key !== 'all' && i0 === 0)) return none(p);
      const base = p.key === 'all' ? close[0] : close[i0 - 1];
      if (!(base > 0)) return none(p);
      let peak = base;
      let mdd = 0;
      for (let i = i0; i < n; i++) {
        if (close[i] > peak) peak = close[i];
        const d = close[i] / peak - 1;
        if (d < mdd) mdd = d;
      }
      return { ...p, ret: close[n - 1] / base - 1, mdd, startDay: days[i0] };
    });
  }

  function lowerBound(arr, x) {
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid] < x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  // 가격을 같은 날(없으면 직전 날) 환율로 원화 환산한다. 환율이 없는 앞부분은 버린다.
  function toKrw(days, close, fxDays, fxClose) {
    const outDays = [];
    const outClose = [];
    let j = -1;
    for (let i = 0; i < days.length; i++) {
      while (j + 1 < fxDays.length && fxDays[j + 1] <= days[i]) j++;
      if (j < 0 || close[i] == null) continue;
      outDays.push(days[i]);
      outClose.push(close[i] * fxClose[j]);
    }
    return { days: outDays, values: outClose };
  }

  // 회복률이 기준을 처음 넘는 구간
  function buyLine(rows, base) {
    return rows.find((r) => r.cum_pct >= base - 1e-12) || null;
  }

  // ---------- 화면(app.js)에서 옮겨 온 순수 계산. app.js 는 DOM 을 읽어 넘기고 결과를 그리기만 한다 ----------
  const clampNum = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const isoDots = (day) => dayToISO(day).replaceAll('-', '.');

  // 저점매수 회복률(%)과 기준1·2·3(%) 입력 → { base: 0~1, thresholds: [{ name, level(음수 비율) }] }
  function parseSettings(baseRaw, levelsRaw) {
    const b = Number(baseRaw);
    const base = clampNum(Number.isFinite(b) && b > 0 ? b : 80, 1, 100) / 100;
    const thresholds = [0, 1, 2].map((i) => {
      const raw = Number(levelsRaw[i]);
      return { name: `기준${i + 1}`, level: clampNum(Number.isFinite(raw) ? -Math.abs(raw) : 0, -99, 0) / 100 };
    });
    return { base, thresholds };
  }

  // 기간·배당 반영·환율을 조합한 뷰 { native, krw, krwNote, adjusted }. 실패는 화면에 그대로 보일 한글 문장으로 던진다
  function buildViews(raw, { adjusted = false, start = '', end = '', fx = null } = {}) {
    const useAdj = adjusted && !!raw.adj;
    const startDay = start ? isoToDay(start) : null;
    const endDay = end ? isoToDay(end) : null;
    if (startDay != null && endDay != null && startDay > endDay) throw new Error('시작일이 종료일보다 늦어요.');
    const cut = slice(raw.d, useAdj ? raw.adj : raw.close, startDay, endDay);
    let native;
    try {
      native = analyze(cut.days, cut.values);
    } catch {
      throw new Error('선택한 기간에 데이터가 너무 적어요. 기간을 넓혀 주세요.');
    }
    native.currency = raw.currency;
    let krw = null;
    let krwNote = null;
    if (raw.currency && raw.currency !== 'KRW') {
      if (!fx) {
        krwNote = `${raw.currency}/KRW 환율 데이터가 없어서 원화 기준은 볼 수 없어요.`;
      } else {
        const k = toKrw(cut.days, cut.values, fx.d, fx.close);
        try {
          krw = analyze(k.days, k.values);
          krw.currency = 'KRW';
          if (krw.summary.first_day !== native.summary.first_day) {
            krwNote = `환율 데이터가 ${isoDots(krw.summary.first_day)}부터 있어서, 원화 기준은 그날부터 계산했어요.`;
          }
        } catch {
          krwNote = '선택한 기간에는 환율 데이터가 부족해서 원화 기준을 계산할 수 없어요.';
        }
      }
    }
    return { native, krw, krwNote, adjusted: useAdj };
  }

  // 기준 하나의 상태: 기준가, 도달 여부, 진행률(0~1)
  function levelStatus(summary, level) {
    return {
      price: summary.ath * (1 + level),
      reached: summary.current_dd <= level + 1e-12,
      progress: level < 0 ? clampNum(summary.current_dd / level, 0, 1) : 1,
    };
  }

  // 복사 단추에 넣을 숫자: 국내 주식은 호가 단위로 내린 지정가, 원화는 정수, 그 밖에는 센트까지. { text, limit }
  function levelCopyText(price, currency, krx) {
    const limit = krx ? krxLimitPrice(price) : null;
    const text = limit != null ? String(limit) : currency === 'KRW' ? String(Math.round(price)) : price.toFixed(2);
    return { text, limit };
  }

  // 기간 프리셋의 시작일(로컬 날짜 'YYYY-MM-DD'). 0년이면 ''. 2월 29일의 n년 전이 없으면 2월 28일
  function presetStart(years, now = new Date()) {
    if (!years) return '';
    const d = new Date(now.getTime());
    const month = d.getMonth();
    d.setFullYear(d.getFullYear() - years);
    if (d.getMonth() !== month) d.setDate(0);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  // 분할매수 입력 검증: 투자금과 비중(%) 4개 → { budget, shares(비율), total(%), error }
  function checkLadder(budgetRaw, sharesRaw) {
    const budget = Number(budgetRaw);
    const pcts = [0, 1, 2, 3].map((i) => Math.max(0, Number(sharesRaw[i]) || 0));
    const total = pcts.reduce((a, b) => a + b, 0);
    let error = null;
    if (!(budget > 0)) error = '투자금을 입력해 주세요.';
    else if (total > 100 + 1e-9) error = `비중 합이 ${total}%예요. 100%를 넘으면 계산할 수 없어요.`;
    return { budget: budget > 0 ? budget : 0, shares: pcts.map((v) => v / 100), total, error };
  }

  return {
    LEVELS, EPS, dayToISO, isoToDay, drawdown, distribution, episodes, yearly, cleanSeries,
    analyze, slice, toKrw, buyLine, recoverNeeded, currentRank, episodeStats, levelHits, simulateLadder, todayPlan, afterLevel, similarEpisodes, recentDeeper, krxTick, krxLimitPrice, dataAge, calendarGrid, overlayPaths, costStats, formatPlan, parsePlan,
    checkSeries, checkPrices, checkIndex,
    parseSettings, buildViews, levelStatus, levelCopyText, presetStart, checkLadder,
    periodStats, PERIODS,
  };
});
