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

  // 하락의 지형 격자: 연도(행) x ISO 주차 1~53 또는 월 1~12(열). 셀은 그 칸의 가장 깊은 하락 { v, d } 또는 null.
  // ISO 주차: 그 주 목요일이 속한 해가 ISO 연도, 목요일의 해 안 순번(1일=0)/7 + 1 이 주차(ISO 8601).
  function terrainGrid(days, dd, opts) {
    const step = opts && opts.step === 'month' ? 'month' : 'week';
    const cols = step === 'month' ? 12 : 53;
    const n = Math.min(days ? days.length : 0, dd ? dd.length : 0);
    if (!n) return { step, years: [], cols, cells: [], min: 0, minCell: null };
    const ys = new Array(n), cs = new Array(n);
    let y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < n; i++) {
      const d = days[i];
      let y, c;
      if (step === 'month') {
        const t = new Date(d * DAY_MS);
        y = t.getUTCFullYear(); c = t.getUTCMonth();
      } else {
        const thu = d - (((d + 3) % 7) + 7) % 7 + 3; // 월요일=0 으로 본 그 주 목요일
        y = new Date(thu * DAY_MS).getUTCFullYear();
        c = Math.floor((thu - Date.UTC(y, 0, 1) / DAY_MS) / 7);
      }
      ys[i] = y; cs[i] = c;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    const years = [];
    const cells = [];
    for (let y = y0; y <= y1; y++) { years.push(y); cells.push(new Array(cols).fill(null)); }
    let min = 0, minCell = null;
    for (let i = 0; i < n; i++) {
      const v = dd[i];
      if (!Number.isFinite(v)) continue;
      const row = cells[ys[i] - y0], cur = row[cs[i]];
      if (!cur || v < cur.v) row[cs[i]] = { v, d: days[i] };
    }
    for (let r = 0; r < cells.length; r++) {
      for (let c = 0; c < cols; c++) {
        const cell = cells[r][c];
        if (cell && (!minCell || cell.v < min)) { min = cell.v; minCell = { year: years[r], col: c, d: cell.d, v: cell.v }; }
      }
    }
    return { step, years, cols, cells, min, minCell };
  }

  return {
    LEVELS, EPS, terrainGrid, dayToISO, isoToDay, drawdown, distribution, episodes, yearly,
    analyze, slice, toKrw, buyLine, recoverNeeded, currentRank, episodeStats, levelHits, simulateLadder,
  };
});
