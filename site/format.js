/*
 * 화면에 보여 줄 숫자·날짜·기간을 글자로 바꾸는 순수 함수 모음.
 *
 * DOM을 만지지 않아서 Node 테스트로 바로 검증할 수 있다.
 * 브라우저에서는 window.FMT, Node 테스트에서는 require('./format.js')로 쓴다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FMT = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MINUS = '−';
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  // 비율(-0.115) → '−11.5%'. 음수에는 진짜 빼기 기호(−)를 쓰고, 반올림해서 0이면 기호를 붙이지 않는다
  function pct(v, digits = 1) {
    if (v == null || !Number.isFinite(v)) return '–';
    const s = Math.abs(v * 100).toFixed(digits);
    return (v < 0 && Number(s) !== 0 ? MINUS : '') + s + '%';
  }
  const signedPct = (v, digits = 1) => (v > 0 && Number((v * 100).toFixed(digits)) !== 0 ? '+' : '') + pct(v, digits);

  // 금액. 원화·엔화는 소수 없이, 1 미만은 소수 4자리, 나머지는 2자리
  function money(v, cur) {
    if (v == null || !Number.isFinite(v)) return '–';
    const digits = cur === 'KRW' || cur === 'JPY' ? 0 : v < 1 ? 4 : 2;
    if (!cur) return v.toLocaleString('ko-KR', { maximumFractionDigits: digits });
    try {
      return new Intl.NumberFormat('ko-KR', {
        style: 'currency', currency: cur, currencyDisplay: 'narrowSymbol',
        minimumFractionDigits: digits, maximumFractionDigits: digits,
      }).format(v);
    } catch {
      return `${v.toLocaleString('ko-KR', { maximumFractionDigits: digits })} ${cur}`;
    }
  }

  const int = (n) => Number(n).toLocaleString('ko-KR');

  // 일수 → [[16, '년'], [5, '개월']] 처럼 숫자와 단위를 나눠 돌려준다 (단위를 작게 그리기 위해)
  function spanParts(days) {
    if (days == null) return null;
    if (days < 31) return [[days, '일']];
    const months = Math.round(days / 30.44);
    if (months < 12) return [[months, '개월']];
    const y = Math.floor(months / 12);
    const m = months % 12;
    return m ? [[y, '년'], [m, '개월']] : [[y, '년']];
  }
  const span = (days) => {
    const p = spanParts(days);
    return p ? p.map(([n, u]) => `${n}${u}`).join(' ') : '–';
  };

  // Date → 'YYYY-MM-DD' (브라우저 현지 날짜 기준. <input type="date"> 값에 쓴다)
  function localISO(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  // 차트 x축 눈금. 2년 이상이면 연 단위, 아니면 월 단위로, 폭 90px마다 하나쯤 되게 고른다
  function timeTicks(min, max, width) {
    const years = (max - min) / (365.25 * 864e5);
    const maxTicks = clamp(Math.floor(width / 90), 3, 8);
    const ticks = [];
    if (years >= 2) {
      const step = [1, 2, 5, 10, 20, 25, 50].find((st) => years / st <= maxTicks) || 50;
      const startYear = new Date(min).getUTCFullYear();
      for (let y = Math.ceil(startYear / step) * step; ; y += step) {
        const t = Date.UTC(y, 0, 1);
        if (t > max) break;
        if (t >= min) ticks.push({ value: t });
      }
      return { ticks, mode: 'year' };
    }
    const months = years * 12;
    const step = [1, 2, 3, 6].find((st) => months / st <= maxTicks) || 6;
    const d0 = new Date(min);
    for (let k = d0.getUTCFullYear() * 12 + d0.getUTCMonth(); ; k++) {
      const t = Date.UTC(Math.floor(k / 12), k % 12, 1);
      if (t > max) break;
      if (t >= min && k % step === 0) ticks.push({ value: t });
    }
    return { ticks, mode: 'month' };
  }

  return { MINUS, pct, signedPct, money, int, spanParts, span, localISO, timeTicks };
});
