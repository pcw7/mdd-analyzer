/*
 * AI 브리핑용 SEC EDGAR 사실: 미국 회사 한 곳의 최근 공시(8-K · 10-Q · 10-K)와 최근 분기 실적을 사실(facts)로 바꾼다.
 *
 * 공시 제목은 고정 문구(ITEM_LABELS 등)만 쓴다 — SEC 에서 받은 글을 그대로 담지 않는다.
 * 429 · 403 은 'blocked' 로 돌려주고, 호출한 쪽이 이번 실행의 남은 SEC 요청을 멈춘다. 절대 던지지 않는다.
 * 요청마다 User-Agent(연락처 포함)가 필요하고, 같은 호출의 요청 사이에 120ms 이상 쉰다(SEC 한도 초당 10회).
 */
'use strict';

const TIMEOUT_MS = 10000;
const GAP_MS = 120;
const MAX_FILINGS = 2;
const DAY_MS = 86400e3;

// 8-K 항목 번호 → 한글 이름(우선순위 순서)
const ITEM_LABELS = {
  '2.02': '실적 발표',
  '5.02': '임원 변동',
  '1.01': '주요 계약 체결',
  '2.01': '인수·매각 완료',
  '5.07': '주주총회 결과',
  '2.05': '구조조정',
  '2.06': '자산 손상',
  '1.02': '계약 해지',
  '3.01': '상장 관련 통지',
  '5.03': '정관 변경',
  '7.01': '공정 공시 자료',
  '8.01': '기타 주요 사항',
};
const FORM_LABELS = { '10-Q': '분기 보고서', '10-K': '연간 보고서' };
const REVENUE_CONCEPTS = ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'SalesRevenueNet'];

const kst = (d) => new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 10);

// 'YYYY-MM-DD' 두 날짜의 일 수 차(b - a)
function dayDiff(a, b) {
  return Math.round((Date.parse(b) - Date.parse(a)) / DAY_MS);
}

// 8-K 항목 문자열("2.02,9.01") → 고정 한글 이름. 못 찾으면 '수시 공시'
function itemLabel(items) {
  const set = new Set(String(items || '').split(',').map((s) => s.trim()).filter(Boolean));
  for (const code of Object.keys(ITEM_LABELS)) if (set.has(code)) return ITEM_LABELS[code];
  return '수시 공시';
}

// submissions 의 filings.recent(나란한 배열) → 기간 안 · 형식 맞는 공시, 최신순 최대 2건
function pickFilings(submissions, from, to, limit = MAX_FILINGS) {
  const r = submissions && submissions.filings && submissions.filings.recent;
  if (!r || !Array.isArray(r.accessionNumber)) return [];
  const out = [];
  for (let i = 0; i < r.accessionNumber.length; i++) {
    const form = r.form && r.form[i];
    const date = r.filingDate && r.filingDate[i];
    if (!(form in { '8-K': 1, '10-Q': 1, '10-K': 1 })) continue;
    if (typeof date !== 'string' || date < from || date > to) continue;
    out.push({
      accession: String(r.accessionNumber[i]),
      filingDate: date,
      reportDate: (r.reportDate && r.reportDate[i]) || '',
      form,
      items: (r.items && r.items[i]) || '',
      doc: (r.primaryDocument && r.primaryDocument[i]) || '',
    });
  }
  out.sort((a, b) => (a.filingDate === b.filingDate ? (a.accession < b.accession ? 1 : -1) : (a.filingDate < b.filingDate ? 1 : -1)));
  return out.slice(0, limit);
}

// 개념 하나의 USD 항목 → (start,end) 중복 제거(가장 늦게 제출한 것), 숫자 값만
function usdEntries(facts, concept) {
  const list = facts && facts.facts && facts.facts['us-gaap'] && facts.facts['us-gaap'][concept]
    && facts.facts['us-gaap'][concept].units && facts.facts['us-gaap'][concept].units.USD;
  if (!Array.isArray(list)) return [];
  const map = new Map();
  for (const e of list) {
    if (!e || typeof e.start !== 'string' || typeof e.end !== 'string' || typeof e.val !== 'number' || !Number.isFinite(e.val)) continue;
    const key = e.start + '|' + e.end;
    const old = map.get(key);
    if (!old || String(e.filed || '') >= String(old.filed || '')) map.set(key, e);
  }
  return [...map.values()];
}

const isQuarter = (e) => { const d = dayDiff(e.start, e.end); return d >= 80 && d <= 100; };
const isYear = (e) => { const d = dayDiff(e.start, e.end); return d >= 350 && d <= 380; };

// 개념의 가장 새 분기(또는 연간) 끝 날짜 — 개념 고르기용. 연간도 세는 건 10-K 의 4분기를 파생하기 위해서다
function newestEnd(entries) {
  let best = '';
  for (const e of entries) if ((isQuarter(e) || isYear(e)) && e.end > best) best = e.end;
  return best;
}

// 끝 날짜가 end 인 분기 값: 보고된 분기가 있으면 그것, 없으면 연간 − 같은 해 안의 세 분기. 못 만들면 null
function quarterAt(entries, end) {
  const q = entries.find((e) => isQuarter(e) && e.end === end);
  if (q) return q.val;
  const y = entries.find((e) => isYear(e) && e.end === end);
  if (!y) return null;
  const inside = entries.filter((e) => isQuarter(e) && e.end > y.start && e.end < y.end);
  const ends = new Set(inside.map((e) => e.end));
  if (inside.length !== 3 || ends.size !== 3) return null;
  return y.val - inside.reduce((s, e) => s + e.val, 0);
}

// 직전 해 같은 분기 값: 끝 날짜가 355~375일 앞선 분기
function priorYear(entries, end) {
  const ends = new Set(entries.filter((e) => isQuarter(e) || isYear(e)).map((e) => e.end));
  for (const c of ends) {
    const d = dayDiff(c, end);
    if (d < 355 || d > 375) continue;
    const v = quarterAt(entries, c);
    if (v !== null) return v;
  }
  return null;
}

// 지표 하나(rev/op) → 사실 목록. 분기 끝이 공시의 reportDate 와 다르면 오래된 숫자라 비운다
function metricFacts(prefix, entries, reportDate) {
  if (!reportDate) return [];
  const cur = quarterAt(entries, reportDate);
  if (cur === null) return [];
  const facts = [{ id: prefix, kind: 'earnings', value: cur, unit: 'big', currency: 'USD', date: reportDate }];
  const prev = priorYear(entries, reportDate);
  if (prev !== null && prev > 0) {
    facts.push({ id: prefix + '_yoy', kind: 'earnings', value: (cur - prev) / prev, unit: 'pct', date: reportDate });
  }
  return facts;
}

// companyfacts → 실적 사실(매출 · 영업이익)
function earningsFacts(companyFacts, reportDate) {
  let revEntries = [];
  let bestEnd = '';
  for (const c of REVENUE_CONCEPTS) {
    const es = usdEntries(companyFacts, c);
    const end = newestEnd(es);
    if (end > bestEnd) { bestEnd = end; revEntries = es; }
  }
  return [
    ...metricFacts('sec.rev', revEntries, reportDate),
    ...metricFacts('sec.op', usdEntries(companyFacts, 'OperatingIncomeLoss'), reportDate),
  ];
}

async function secFacts({ cik, userAgent, now = new Date(), fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), days = 7 } = {}) {
  const ua = typeof userAgent === 'string' ? userAgent.trim() : '';
  const cikStr = cik === undefined || cik === null ? '' : String(cik).trim();
  if (!ua || !/^\d{1,10}$/.test(cikStr)) return { status: 'skipped', facts: [], sources: [] };
  const padded = cikStr.padStart(10, '0');
  const cikInt = cikStr.replace(/^0+/, '') || '0';

  let requests = 0;
  // 성공이면 { json }, 실패면 { status: 'blocked' | 'error', note }
  async function getJson(url) {
    if (requests++ > 0) await sleep(GAP_MS);
    try {
      const res = await fetchImpl(url, {
        headers: { 'User-Agent': ua, Accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.status === 403 || res.status === 429) return { status: 'blocked', note: 'SEC HTTP ' + res.status };
      if (!res.ok) return { status: 'error', note: 'SEC HTTP ' + res.status };
      return { json: await res.json() };
    } catch (e) {
      return { status: 'error', note: 'SEC 요청 실패: ' + (e && e.name ? e.name : 'error') };
    }
  }

  try {
    const sub = await getJson(`https://data.sec.gov/submissions/CIK${padded}.json`);
    if (!sub.json) return { status: sub.status, facts: [], sources: [], note: sub.note };

    const to = kst(now);
    const from = kst(new Date(now.getTime() - (days - 1) * DAY_MS));
    const kept = pickFilings(sub.json, from, to);
    if (!kept.length) return { status: 'none', facts: [], sources: [] };

    const facts = [];
    const sources = [];
    kept.forEach((f, idx) => {
      const n = idx + 1;
      const label = FORM_LABELS[f.form] || itemLabel(f.items);
      facts.push({ id: `sec.f${n}`, kind: 'filing', value: label, unit: 'label', date: f.filingDate });
      facts.push({ id: `sec.f${n}.date`, kind: 'filing', value: f.filingDate, unit: 'date', date: f.filingDate });
      const folder = `https://www.sec.gov/Archives/edgar/data/${cikInt}/${f.accession.replace(/-/g, '')}`;
      sources.push({ id: `sec.f${n}`, title: `SEC ${f.form} ${f.filingDate}`, url: f.doc ? `${folder}/${String(f.doc).split("/").map(encodeURIComponent).join("/")}` : folder });
    });

    const result = { status: 'ok', facts, sources };
    // 실적은 화면에 보일 2건이 아니라 창 안의 모든 공시에서 찾는다 — 실적 주간에 8-K 가 여럿이면 10-Q 가 잘려 나가지 않게
    const periodic = pickFilings(sub.json, from, to, Infinity).find((f) => f.form === '10-Q' || f.form === '10-K');
    if (periodic) {
      const cf = await getJson(`https://data.sec.gov/api/xbrl/companyfacts/CIK${padded}.json`);
      if (cf.json) facts.push(...earningsFacts(cf.json, periodic.reportDate));
      else {
        if (cf.status === 'blocked') result.status = 'blocked';
        result.note = cf.note;
      }
    }
    return result;
  } catch (e) {
    return { status: 'error', facts: [], sources: [], note: 'SEC 처리 실패' };
  }
}

module.exports = { secFacts, ITEM_LABELS, itemLabel, pickFilings, earningsFacts, kst };
