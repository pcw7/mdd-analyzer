#!/usr/bin/env node
/*
 * AI 브리핑 DART 단계: 한국 종목의 최근 공시 목록(OpenDART list.json)에서 '사실(facts)'을 뽑는다.
 *
 * 공시 제목은 정해진 라벨로만 바꾼다(DART 원문 문장은 브리핑에 들어가지 않는다). 소음 공시는 버린다.
 * 최신순 최대 2건, 같은 라벨은 한 번만. 실패해도 던지지 않고 status 로 알린다. API 키는 어디에도 남기지 않는다.
 *
 * 이 단계에는 재무 숫자가 없다. 단일회사 주요계정(fnlttSinglAcnt)은 실제 키로 응답을 확인한 뒤에 붙이기로 미뤘다.
 */
'use strict';

const LIST_URL = 'https://opendart.fss.or.kr/api/list.json';
const VIEW_URL = 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=';
const TIMEOUT_MS = 10000;
const MAX_FILINGS = 2;

// [부분 문자열, 라벨] — 앞에서부터 처음 맞는 것. 가운뎃점은 'ㆍ' 로 통일해서 비교한다
const REPORT_LABELS = [
  ['영업(잠정)실적', '잠정 실적'],
  ['분기보고서', '분기 보고서'],
  ['반기보고서', '반기 보고서'],
  ['사업보고서', '사업 보고서'],
  ['현금ㆍ현물배당결정', '배당 결정'],
  ['주식소각결정', '주식 소각 결정'],
  ['자기주식취득결정', '자사주 취득 결정'],
  ['자기주식처분결정', '자사주 처분 결정'],
  ['단일판매ㆍ공급계약체결', '공급 계약 체결'],
  ['타법인주식및출자증권취득결정', '다른 회사 지분 취득'],
  ['유상증자결정', '유상증자 결정'],
  ['기업설명회(IR)개최', '기업 설명회 안내'],
  ['합병', '합병 관련 공시'],
  // 거래소 조회공시: 풍문 · 보도나 주가 급변에 대한 회사의 답(2026-12-08 실제 목록에서 확인). 답변을 요구보다 먼저 본다
  ['조회공시요구(풍문또는보도)에대한답변(부인)', '풍문 부인 답변'],
  ['조회공시요구(풍문또는보도)에대한답변(미확정)', '풍문 답변(미확정)'],
  ['조회공시요구(풍문또는보도)에대한답변', '풍문 답변'],
  ['조회공시요구(현저한시황변동)에대한답변', '주가 급변 조회 답변'],
  ['조회공시요구', '거래소 조회 요구'],
];

const KEY_ERRORS = new Set(['010', '011', '012', '021', '100', '101', '800', '900', '901']);

const kst = d => new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 10);

// 공시 제목 → 라벨(없으면 null). 공백과 앞의 [기재정정] 같은 꼬리표를 떼고 본다
function labelOf(reportNm) {
  if (typeof reportNm !== 'string') return null;
  const s = reportNm.replace(/\s+/g, '').replace(/^\[[^\]]*\]/, '').replace(/[·・･]/g, 'ㆍ');
  for (const [sub, label] of REPORT_LABELS) if (s.includes(sub)) return label;
  return null;
}

// 'YYYYMMDD' → 'YYYY-MM-DD'(아니면 null)
function isoDate(s) {
  return typeof s === 'string' && /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}` : null;
}

// 목록 → 최신순 최대 2건(라벨 중복 없음)
function pickFilings(list) {
  const rows = [];
  for (const r of Array.isArray(list) ? list : []) {
    if (!r || typeof r !== 'object') continue;
    const label = labelOf(r.report_nm);
    const date = isoDate(r.rcept_dt);
    const no = typeof r.rcept_no === 'string' ? r.rcept_no : '';
    if (!label || !date || !/^\d{14}$/.test(no)) continue;
    rows.push({ label, date, no });
  }
  rows.sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? 1 : -1) || (a.no < b.no ? 1 : a.no > b.no ? -1 : 0));
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    if (seen.has(r.label)) continue;
    seen.add(r.label);
    out.push(r);
    if (out.length >= MAX_FILINGS) break;
  }
  return out;
}

function toFactsSources(filings) {
  const facts = [];
  const sources = [];
  filings.forEach((f, k) => {
    const id = `dart.f${k + 1}`;
    facts.push({ id, kind: 'filing', value: f.label, unit: 'label', date: f.date });
    facts.push({ id: `${id}.date`, kind: 'filing', value: f.date, unit: 'date', date: f.date });
    sources.push({ id, title: `DART ${f.label} ${f.date}`, url: VIEW_URL + f.no });
  });
  return { facts, sources };
}

// corpName: 기대하는 회사 이름(tickers.json 의 dart_name). 응답의 corp_name 이 다르면 고유번호가 다른 회사를 가리키는 것이라
// 공시를 하나도 쓰지 않고 error 로 돌려준다 — 고유번호를 키 없이 확인하지 못해서 두는 안전장치
const normName = (s) => String(s || '').replace(/\s+/g, '').replace(/^\(주\)|\(주\)$|주식회사/g, '').toUpperCase();

async function dartFacts({ corpCode, corpName, apiKey, now = new Date(), fetchImpl = fetch, days = 7 } = {}) {
  const key = typeof apiKey === 'string' ? apiKey.trim() : '';
  const corp = typeof corpCode === 'string' ? corpCode.trim() : '';
  const res = (status, note) => ({ status, facts: [], sources: [], ...(note ? { note } : {}) });
  if (!key || !corp) return res('skipped', 'DART 키 또는 고유번호 없음');
  // 오류 문구에서 키를 지운다
  const scrub = s => String(s).split(key).join('***');
  try {
    const params = new URLSearchParams({
      crtfc_key: key,
      corp_code: corp,
      bgn_de: kst(new Date(now.getTime() - (days - 1) * 86400e3)).replace(/-/g, ''),
      end_de: kst(now).replace(/-/g, ''),
      page_count: '20',
    });
    const r = await fetchImpl(`${LIST_URL}?${params}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!r.ok) return res('error', `DART HTTP ${r.status}`);
    const j = await r.json();
    const st = String(j && j.status);
    if (st === '013') return res('none');
    if (st === '020') return res('blocked', 'DART 요청 한도 초과(020)');
    if (st !== '000') {
      const known = KEY_ERRORS.has(st) ? '' : ' (알 수 없는 응답)';
      return res('error', scrub(`DART ${st}: ${j && j.message ? j.message : ''}${known}`));
    }
    const list = Array.isArray(j.list) ? j.list : [];
    const other = corpName ? list.find((row) => normName(row && row.corp_name) !== normName(corpName)) : null;
    if (other) return res('error', `고유번호 ${corp} 가 다른 회사(${String(other.corp_name).slice(0, 30)})를 가리켜요 — tickers.json 의 dart 를 확인해 주세요`);
    const { facts, sources } = toFactsSources(pickFilings(list));
    return facts.length ? { status: 'ok', facts, sources } : res('none');
  } catch (e) {
    return res('error', scrub(`DART 호출 실패: ${e && e.message ? e.message : e}`));
  }
}

module.exports = { dartFacts, REPORT_LABELS, labelOf, pickFilings, kst, normName };
