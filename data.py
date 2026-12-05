"""야후 파이낸스(yfinance)에서 가격과 환율을 받아와 사이트용 JSON으로 만든다."""

from __future__ import annotations

import logging
import math
import re
import threading
import time

import pandas as pd
import yfinance as yf

# 없는 종목을 조회할 때 yfinance가 콘솔에 남기는 오류 로그를 숨긴다.
logging.getLogger("yfinance").setLevel(logging.CRITICAL)

# 구글 시트(GOOGLEFINANCE) 식 코드나 자주 쓰는 이름을 야후 코드로 바꾼다.
ALIASES = {
    "BTCUSD": "BTC-USD",
    "ETHUSD": "ETH-USD",
    "GCW00": "GC=F",  # 금 선물
    "SIW00": "SI=F",  # 은 선물
    "CLW00": "CL=F",  # WTI 원유 선물
    "KOSPI": "^KS11",
    "KOSDAQ": "^KQ11",
    "SPX": "^GSPC",
    "NDX": "^NDX",
    "USDKRW": "KRW=X",
}

# 국내 종목코드: 숫자 6자리, 또는 숫자로 시작하는 6자리 영숫자(신규 ETF 등)
KR_CODE = re.compile(r"^[0-9][0-9A-Z]{5}$")

# 없는 코드면 yfinance가 빈 표 대신 이런 오류를 낼 때가 있다. 다만 야후가 잠시 이상한 응답(429, 비JSON)을
# 줄 때도 같은 오류가 나오므로, 후보를 하나라도 더 볼 수 있으면 넘어가고 끝까지 오류뿐이면 그대로 올려보낸다.
# (그래야 호출한 쪽이 "없는 종목"이 아니라 일시 장애로 보고 다시 시도한다.)
LOOKUP_ERRORS = (KeyError, ValueError, TypeError, IndexError)

CACHE_TTL = 15 * 60  # 초
_cache: dict[str, tuple[float, pd.DataFrame | None, dict]] = {}
_lock = threading.Lock()

EPOCH = pd.Timestamp("1970-01-01")


class NotFound(Exception):
    pass


def candidates(query: str) -> list[str]:
    """사용자가 입력한 코드를 시도해볼 야후 코드 목록으로 바꾼다."""
    code = re.sub(r"\s+", "", query).upper()
    if not code:
        return []
    code = ALIASES.get(code, code)
    if KR_CODE.match(code):
        return [f"{code}.KS", f"{code}.KQ"]
    return [code]


def fx_symbol(currency: str) -> str | None:
    """해당 통화를 원화로 바꿀 환율 코드. 원화면 None."""
    if not currency or currency == "KRW":
        return None
    if currency == "USD":
        return "KRW=X"
    return f"{currency}KRW=X"


# 마감 뒤 이 시간까지는 그날 종가가 아직 확정되지 않은 것으로 본다
# (야후는 코스피 마감을 15:00으로 적지만 실제 종가는 15:30에 나온다)
SETTLE_MARGIN = pd.Timedelta(minutes=30)
# 한국거래소 정규장 마감 시각 (FDR 예비 경로는 세션 정보가 없어 이 값으로 판단한다)
KRX_CLOSE = pd.Timedelta(hours=15, minutes=30)
# 마지막 거래가 이보다 오래됐으면 지금은 거래 중이 아닌 것으로 본다
# (선물·환율은 야후가 정규장을 00:00~23:59로 적어서, 실제 마감 여부는 거래가 멈췄는지로 판단한다)
QUIET_AFTER = pd.Timedelta(minutes=15)


def _now() -> pd.Timestamp:
    return pd.Timestamp.now(tz="UTC")


def _as_ts(value, tzname: str | None) -> pd.Timestamp | None:
    """야후 메타데이터의 시각(epoch 초 또는 Timestamp)을 tz 있는 Timestamp로."""
    if value is None:
        return None
    ts = pd.Timestamp(value, unit="s", tz="UTC") if isinstance(value, (int, float)) else pd.Timestamp(value)
    if ts.tzinfo is None:
        ts = ts.tz_localize("UTC")
    return ts.tz_convert(tzname or "UTC")


def drop_unfinished_last_bar(df: pd.DataFrame, meta: dict) -> pd.DataFrame:
    """아직 끝나지 않은 거래일의 봉(장중 임시 종가)을 뺀다.

    비트코인처럼 24시간 거래되는 자산은 받는 시점의 당일 봉이 늘 미완성이고, 주식도 장중에 받으면 같다.
    야후 메타데이터로 판단한다: 마지막 봉이 지금 정규장 날짜(또는 그 뒤)의 것이고, 아직 마감 뒤
    SETTLE_MARGIN이 지나지 않았으며, 마지막 거래가 QUIET_AFTER 안에 있어 실제로 거래 중이면 뺀다.
    df 인덱스는 거래소 현지 날짜(시간대 없음)여야 한다.
    """
    if df.empty:
        return df
    tzname = meta.get("exchangeTimezoneName")
    regular = (meta.get("currentTradingPeriod") or {}).get("regular") or {}
    start = _as_ts(regular.get("start"), tzname)
    end = _as_ts(regular.get("end"), tzname)
    last_trade = _as_ts(meta.get("regularMarketTime"), tzname)
    last_day = df.index[-1]
    now = _now()
    if start is not None and end is not None:
        session_day = start.normalize().tz_localize(None)
        trading_now = last_trade is None or now - last_trade < QUIET_AFTER
        unfinished = last_day >= session_day and now < end + SETTLE_MARGIN and trading_now
    else:
        # 정규장 정보가 없으면 24시간 자산만 UTC 기준 오늘 봉을 뺀다
        today = now.tz_convert(tzname or "UTC").normalize().tz_localize(None)
        unfinished = meta.get("instrumentType") == "CRYPTOCURRENCY" and last_day == today
    return df.iloc[:-1] if unfinished else df


def _download(symbol: str) -> tuple[pd.DataFrame | None, dict]:
    with _lock:
        hit = _cache.get(symbol)
        if hit and time.time() - hit[0] < CACHE_TTL:
            return hit[1], hit[2]

    ticker = yf.Ticker(symbol)
    df = ticker.history(period="max", auto_adjust=False, actions=False)
    meta = dict(ticker.history_metadata or {})
    if df is None or df.empty or "Close" not in df:
        df = None
    else:
        df = df[["Close", "Adj Close"]].copy()
        # 거래소 현지 날짜만 남긴다(시간대 제거).
        if df.index.tz is not None:
            df.index = df.index.tz_localize(None)
        df.index = df.index.normalize()
        df = df[~df.index.duplicated(keep="last")].sort_index()
        df = df.dropna(subset=["Close"])
        df = drop_unfinished_last_bar(df, meta)
        # 영국 주식은 펜스(GBp)로 나온다 → 파운드로 바꾼다.
        if meta.get("currency") == "GBp":
            df = df / 100
            meta["currency"] = "GBP"
        if df.empty:
            df = None

    # 빈 응답은 캐시하지 않는다. 일시 장애였다면 다음 요청에서 바로 다시 받을 수 있게.
    if df is not None:
        with _lock:
            _cache[symbol] = (time.time(), df, meta)
    return df, meta


def load_fdr(code: str) -> tuple[pd.DataFrame, dict] | None:
    """야후가 국내 종목을 못 받을 때의 예비 경로: FinanceDataReader(네이버 금융).

    선택 의존성이라 라이브러리가 없거나 받기에 실패하거나 결과가 비면 None을 돌려준다.
    FDR 종가는 액면분할이 반영된 값이고 배당은 반영되지 않으므로, 야후의 Close와 같은 성격이다.
    그래서 Adj Close도 Close와 같게 둔다. (한 번에 최근 약 3000거래일까지만 준다.)
    """
    try:
        import FinanceDataReader as fdr
    except ImportError:
        return None
    try:
        raw = fdr.DataReader(code)
    except Exception as exc:  # 네트워크·사이트 변경 등 무엇이든 예비 경로는 조용히 포기한다
        logging.getLogger(__name__).warning("FDR 조회 실패 %s: %r", code, exc)
        return None
    if raw is None or raw.empty or "Close" not in raw:
        return None
    df = pd.DataFrame({"Close": pd.to_numeric(raw["Close"], errors="coerce")})
    df.index = pd.DatetimeIndex(raw.index)
    if df.index.tz is not None:
        df.index = df.index.tz_localize(None)
    df.index = df.index.normalize()
    df = df[~df.index.duplicated(keep="last")].sort_index()
    # 네이버는 거래정지일에 종가 0을 주기도 한다 → 값이 없는 날로 본다
    df = df[df["Close"] > 0].dropna(subset=["Close"])
    if df.empty:
        return None
    df["Adj Close"] = df["Close"]
    # 네이버는 장중에도 오늘 봉(임시 종가)을 주므로, 서울 날짜로 오늘 봉은 마감 뒤 SETTLE_MARGIN이 지나기 전까지 뺀다
    now_kst = _now().tz_convert("Asia/Seoul")
    today = now_kst.normalize().tz_localize(None)
    if df.index[-1] >= today and now_kst < now_kst.normalize() + KRX_CLOSE + SETTLE_MARGIN:
        df = df.iloc[:-1]
        if df.empty:
            return None
    meta = {
        "currency": "KRW",
        "instrumentType": "EQUITY",
        "source": "fdr",
        "shortName": code,
        "exchangeTimezoneName": "Asia/Seoul",
    }
    return df, meta


def _load_fdr_cached(code: str) -> tuple[pd.DataFrame, dict] | None:
    key = f"fdr:{code}"
    with _lock:
        hit = _cache.get(key)
        if hit and time.time() - hit[0] < CACHE_TTL:
            return hit[1], hit[2]
    got = load_fdr(code)
    if got is None:
        return None  # 빈 응답은 캐시하지 않는다
    df, meta = got
    df = drop_unfinished_last_bar(df, meta)
    if df.empty:
        return None
    with _lock:
        _cache[key] = (time.time(), df, meta)
    return df, meta


def load(query: str) -> tuple[str, pd.DataFrame, dict]:
    """입력한 코드로 종목을 찾아 (야후 코드, 가격표, 메타데이터)를 돌려준다."""
    tried = candidates(query)
    if not tried:
        raise NotFound("종목코드를 입력해 주세요.")
    last_error: Exception | None = None
    for symbol in tried:
        try:
            df, meta = _download(symbol)
        except LOOKUP_ERRORS as exc:
            last_error = exc
            continue
        if df is not None:
            return symbol, df, meta
    code = tried[0].split(".")[0]
    if len(tried) == 2 and KR_CODE.match(code):  # 국내 코드이고 야후가 모두 실패했을 때만
        got = _load_fdr_cached(code)
        if got is not None:
            return f"{code}.KS", got[0], got[1]
    if last_error is not None:
        raise RuntimeError(f"'{query.strip()}' 조회 중 오류: {last_error!r}") from last_error
    raise NotFound(f"'{query.strip()}' 종목을 찾지 못했어요. 코드를 다시 확인해 주세요.")


def load_fx(currency: str) -> pd.Series | None:
    """통화 → 원화 환율 종가. 구할 수 없으면 None."""
    symbol = fx_symbol(currency)
    if symbol is None:
        return None
    try:
        df, _ = _download(symbol)
    except LOOKUP_ERRORS:
        return None
    if df is None:
        return None
    return df["Close"]


def _days(index: pd.DatetimeIndex) -> list[int]:
    return [int(d) for d in (index - EPOCH) // pd.Timedelta(days=1)]


def _sig(value: float, digits: int = 7) -> float | None:
    """유효숫자 digits자리로 줄여 파일 크기를 줄인다(하락률 계산에는 영향 없는 수준)."""
    value = float(value)
    if not math.isfinite(value):
        return None
    return float(f"{value:.{digits}g}")


# 데이터 품질 검사: 최근 이 기간 안의 빠진 날과 급변만 본다 (옛날 공백은 늘 같아서 알릴 가치가 없다)
QUALITY_WINDOW_DAYS = 400
JUMP_LIMIT = {"CRYPTOCURRENCY": 0.5}  # 그 밖은 0.4
GAP_LIMIT = {"CRYPTOCURRENCY": 2}  # 24시간 자산은 하루만 비어도 이상. 그 밖은 연휴를 감안해 7일


def quality_warnings(days: list[int], close: list[float], kind: str) -> list[str]:
    """빠진 날(공백)과 하루 급변(분할 미반영 의심)을 찾아 한글 경고 문장 목록으로 돌려준다."""
    if len(days) < 2:
        return []
    date = lambda n: (EPOCH + pd.Timedelta(days=n)).date().isoformat()  # noqa: E731
    gap_limit = GAP_LIMIT.get(kind, 7)
    jump_limit = JUMP_LIMIT.get(kind, 0.4)
    start = days[-1] - QUALITY_WINDOW_DAYS
    out: list[str] = []
    for i in range(1, len(days)):
        if days[i] < start:
            continue
        gap = days[i] - days[i - 1]
        if gap >= gap_limit:
            out.append(f"{date(days[i - 1])} ~ {date(days[i])} 사이 {gap - 1}일이 비어 있어요")
        prev, cur = close[i - 1], close[i]
        if prev and cur and abs(cur / prev - 1) >= jump_limit:
            out.append(f"{date(days[i])} 하루에 {cur / prev - 1:+.0%} 움직였어요 (분할 미반영 의심)")
    return out


def spark_points(days: list[int], close: list[float], n: int = 52, window_days: int = 365) -> list[float]:
    """사이드바 스파크라인용: 각 날의 '그날까지 최고가 대비 하락률'(분수, 0 이하)을 최근 window_days 일 안에서 n 개로 고르게 뽑는다."""
    peak = 0.0
    pts: list[tuple[int, float]] = []
    for d, c in zip(days, close):
        if c is None or not math.isfinite(c) or c <= 0:
            continue
        peak = max(peak, c)
        pts.append((d, c / peak - 1))
    if not pts:
        return []
    start = pts[-1][0] - window_days
    vals = [v for d, v in pts if d >= start]
    if len(vals) > n:
        m = len(vals)
        vals = [vals[round(i * (m - 1) / (n - 1))] for i in range(n)] if n > 1 else [vals[-1]]
    return [round(v, 4) + 0.0 for v in vals]


def terrain_grid(days: list[int], close: list[float], step: str = "month") -> dict:
    """지형(3D 산맥)용 격자: 연도 × 월(1~12). 셀 = 그 달의 가장 깊은 '최고가 대비 하락률'(분수, 0 이하), 없는 달은 None.

    사이트의 MDD.terrainGrid 와 같은 규칙(달력 연도·월). step 은 현재 'month' 만 지원한다.
    반환: {'years': [오름차순], 'cols': 12, 'cells': [연도별 12칸], 'min': 가장 깊은 값}
    """
    from datetime import date, timedelta

    base = date(1970, 1, 1)
    peak = 0.0
    cells: dict[int, list] = {}
    low = 0.0
    for d, c in zip(days, close):
        if c is None or not math.isfinite(c) or c <= 0:
            continue
        peak = max(peak, c)
        v = c / peak - 1
        dt = base + timedelta(days=int(d))
        row = cells.setdefault(dt.year, [None] * 12)
        cur = row[dt.month - 1]
        row[dt.month - 1] = v if cur is None else min(cur, v)
        low = min(low, v)
    years = sorted(cells)
    return {"years": years, "cols": 12, "cells": [cells[y] for y in years], "min": low}


def payload(symbol: str, df: pd.DataFrame, meta: dict) -> dict:
    """사이트와 로컬 서버가 함께 쓰는 종목 가격 JSON."""
    close = df["Close"]
    adj = df["Adj Close"].fillna(close)
    same = bool(((adj - close).abs() <= close.abs() * 1e-9).all())
    return {
        "symbol": symbol,
        "name": meta.get("longName") or meta.get("shortName") or symbol,
        "type": meta.get("instrumentType") or "",
        "currency": meta.get("currency") or "",
        "exchange": meta.get("exchangeName") or "",
        "d": _days(df.index),
        "close": [_sig(v) for v in close],
        # 배당 반영 가격이 종가와 같으면(암호화폐 등) 생략한다.
        "adj": None if same else [_sig(v) for v in adj],
    }


def fx_payload(currency: str, series: pd.Series) -> dict:
    """원화 환율 JSON."""
    series = series.dropna()
    return {
        "currency": currency,
        "symbol": fx_symbol(currency),
        "d": _days(series.index),
        "close": [_sig(v) for v in series],
    }
