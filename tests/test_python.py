import json
import sys
from pathlib import Path

import pandas as pd
import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import app as app_module  # noqa: E402
import data  # noqa: E402
from scripts import build_data  # noqa: E402


def frame(values, start="2010-01-01", adj_factor=None):
    idx = pd.bdate_range(start, periods=len(values))
    close = pd.Series(values, index=idx, dtype=float)
    adj = close * adj_factor if adj_factor else close.copy()
    return pd.DataFrame({"Close": close, "Adj Close": adj})


def strict_json(text):
    def reject(constant):
        raise AssertionError(f"JSON에 {constant} 값이 있어요")

    return json.loads(text, parse_constant=reject)


# ---------- data.py ----------


@pytest.mark.parametrize(
    "query, expected",
    [
        ("qqq", ["QQQ"]),
        (" 005930 ", ["005930.KS", "005930.KQ"]),
        ("0091P0", ["0091P0.KS", "0091P0.KQ"]),
        ("BTCUSD", ["BTC-USD"]),
        ("GCW00", ["GC=F"]),
        ("KOSPI", ["^KS11"]),
        ("7203.T", ["7203.T"]),
        ("", []),
    ],
)
def test_candidates(query, expected):
    assert data.candidates(query) == expected


def test_load_reraises_lookup_error_so_caller_can_retry(monkeypatch):
    # 야후가 잠시 이상한 응답을 주면 KeyError 같은 조회 오류가 난다. 이를 "없는 종목"으로 보면
    # 재시도를 건너뛰므로, 후보를 다 써도 오류뿐이면 NotFound가 아닌 오류를 올려보낸다.
    def broken(symbol):
        raise KeyError("tradingPeriods")

    monkeypatch.setattr(data, "_download", broken)
    with pytest.raises(RuntimeError, match="ZZZZQ"):
        data.load("ZZZZQ")


def test_load_skips_lookup_error_when_another_candidate_has_data(monkeypatch):
    df = frame([1.0, 2.0])

    def download(symbol):
        if symbol.endswith(".KS"):
            raise KeyError("tradingPeriods")
        return df, {"currency": "KRW"}

    monkeypatch.setattr(data, "_download", download)
    symbol, _, _ = data.load("247540")
    assert symbol == "247540.KQ"


def test_download_does_not_cache_empty_result(monkeypatch):
    calls = {"n": 0}

    class FakeTicker:
        history_metadata = {}

        def __init__(self, symbol):
            pass

        def history(self, **kwargs):
            calls["n"] += 1
            return pd.DataFrame()

    monkeypatch.setattr(data.yf, "Ticker", FakeTicker)
    data._cache.clear()
    assert data._download("EMPTY1")[0] is None
    assert data._download("EMPTY1")[0] is None
    assert calls["n"] == 2  # 빈 응답은 캐시하지 않으므로 두 번 다 요청한다


def test_load_falls_back_to_kosdaq(monkeypatch):
    df = frame([1.0, 2.0])
    monkeypatch.setattr(data, "_download", lambda s: (df, {"currency": "KRW"}) if s.endswith(".KQ") else (None, {}))
    symbol, _, _ = data.load("247540")
    assert symbol == "247540.KQ"


def _fake_fdr(monkeypatch, result=None, error=None):
    import sys
    import types

    mod = types.ModuleType("FinanceDataReader")
    calls = []

    def reader(code, *a, **k):
        calls.append(code)
        if error:
            raise error
        return result

    mod.DataReader = reader
    monkeypatch.setitem(sys.modules, "FinanceDataReader", mod)
    data._cache.clear()
    return calls


def _fdr_frame():
    idx = pd.bdate_range("2020-01-01", periods=3)
    return pd.DataFrame({"Close": [100, 110, 120], "Change": [0.0, 0.1, 0.09]}, index=idx)


def test_load_falls_back_to_fdr_when_yahoo_fails(monkeypatch):
    monkeypatch.setattr(data, "_download", lambda s: (None, {}))
    calls = _fake_fdr(monkeypatch, result=_fdr_frame())
    symbol, df, meta = data.load("005930")
    assert symbol == "005930.KS" and calls == ["005930"]
    assert list(df.columns) == ["Close", "Adj Close"] and (df["Close"] == df["Adj Close"]).all()
    assert meta["source"] == "fdr" and meta["currency"] == "KRW"


def test_load_keeps_original_errors_when_fdr_fails(monkeypatch):
    monkeypatch.setattr(data, "_download", lambda s: (None, {}))
    _fake_fdr(monkeypatch, error=ConnectionError("x"))
    with pytest.raises(data.NotFound):
        data.load("005930")

    def broken(symbol):
        raise KeyError("tradingPeriods")

    monkeypatch.setattr(data, "_download", broken)
    _fake_fdr(monkeypatch, result=pd.DataFrame())
    with pytest.raises(RuntimeError):
        data.load("005930")
    # 라이브러리가 없을 때도 같다
    import sys

    monkeypatch.setitem(sys.modules, "FinanceDataReader", None)
    assert data.load_fdr("005930") is None


def test_load_does_not_try_fdr_for_non_korean(monkeypatch):
    monkeypatch.setattr(data, "_download", lambda s: (None, {}))
    calls = _fake_fdr(monkeypatch, result=_fdr_frame())
    with pytest.raises(data.NotFound):
        data.load("AAPL")
    assert calls == []


def test_payload_uses_day_numbers_and_rounds():
    df = frame([709.8012345678, 759.66], start="2026-10-15", adj_factor=0.99)
    p = data.payload("QQQ", df, {"longName": "Invesco QQQ Trust", "currency": "USD", "instrumentType": "ETF"})
    assert p["d"] == [20741, 20742]  # 1970-01-01부터 센 날 수: 2026-10-15, 2026-10-16
    assert p["close"] == [709.8012, 759.66]  # 유효숫자 7자리
    assert p["adj"] is not None
    assert p["name"] == "Invesco QQQ Trust"
    assert p["type"] == "ETF"
    strict_json(json.dumps(p))


def test_payload_drops_adj_when_same_as_close():
    p = data.payload("BTC-USD", frame([1.0, 2.0]), {"currency": "USD"})
    assert p["adj"] is None
    assert p["name"] == "BTC-USD"


def test_fx_payload():
    s = pd.Series([1300.0, None, 1310.5], index=pd.to_datetime(["2026-01-01", "2026-01-02", "2026-01-05"]))
    p = data.fx_payload("USD", s)
    assert p["symbol"] == "KRW=X"
    assert p["close"] == [1300.0, 1310.5]
    assert len(p["d"]) == 2


# ---------- app.py (로컬 서버) ----------


@pytest.fixture
def client(monkeypatch):
    df = frame([100, 120, 90, 60, 130, 117])
    fx = pd.Series(1300.0, index=df.index[3:])

    def fake_load(query):
        if query.strip().upper() != "TEST":
            raise data.NotFound("없음")
        return "TEST", df, {"currency": "USD", "longName": "Test Corp", "instrumentType": "ETF"}

    monkeypatch.setattr(data, "load", fake_load)
    monkeypatch.setattr(data, "load_fx", lambda currency: fx if currency == "USD" else None)
    return app_module.app.test_client()


def test_mode_js_switches_site_to_api_mode(client):
    resp = client.get("/mode.js")
    assert resp.status_code == 200
    assert "'api'" in resp.get_data(as_text=True)


def test_serves_site_files(client):
    assert "MDD 분석기" in client.get("/").get_data(as_text=True)
    assert client.get("/mdd.js").status_code == 200
    assert client.get("/no-such-file.js").status_code == 404


def test_api_prices(client):
    resp = client.get("/api/prices?q=test")
    assert resp.status_code == 200
    body = strict_json(resp.get_data(as_text=True))
    assert body["symbol"] == "TEST"
    assert body["close"] == [100, 120, 90, 60, 130, 117]
    assert client.get("/api/prices?q=NOPE").status_code == 404


def test_api_fx(client):
    body = strict_json(client.get("/api/fx?currency=USD").get_data(as_text=True))
    assert body["close"] == [1300.0, 1300.0, 1300.0]
    assert client.get("/api/fx?currency=JPY").status_code == 404
    assert client.get("/api/fx?currency=usd!").status_code == 400


# ---------- scripts/build_data.py ----------


def test_file_name():
    assert build_data.file_name("^KS11") == "idx-KS11.json"
    assert build_data.file_name("GC=F") == "GC_F.json"
    assert build_data.file_name("005930.KS") == "005930.KS.json"


def test_build_writes_index_prices_and_fx(monkeypatch, tmp_path):
    frames = {
        "QQQ": ("QQQ", frame([1.0, 2.0, 1.5]), {"currency": "USD", "longName": "Invesco QQQ Trust", "instrumentType": "ETF"}),
        "005930": ("005930.KS", frame([5.0, 6.0]), {"currency": "KRW", "longName": "Samsung", "instrumentType": "EQUITY"}),
    }
    calls = {"flaky": 0}

    def fake_load(code):
        if code == "FLAKY":
            calls["flaky"] += 1
            if calls["flaky"] < 2:
                raise ConnectionError("잠깐 끊김")
            return frames["QQQ"]  # 같은 종목이 또 나오면 한 번만 저장
        if code not in frames:
            raise data.NotFound("없음")
        return frames[code]

    monkeypatch.setattr(data, "load", fake_load)
    monkeypatch.setattr(data, "load_fx", lambda cur: pd.Series([1300.0], index=pd.to_datetime(["2010-01-01"])))

    (tmp_path / "data").mkdir()
    (tmp_path / "data" / "stale.json").write_text("{}")
    result = build_data.build(
        [{"code": "QQQ"}, {"code": "005930", "label": "삼성전자", "levels": [10, -20, 30]}, {"code": "NOPE"}, {"code": "FLAKY"}],
        out_dir=tmp_path / "data",
        sleep=lambda s: None,
    )

    assert result["ok"] == 2
    assert [code for code, _ in result["failures"]] == ["NOPE"]
    assert calls["flaky"] == 2
    assert not (tmp_path / "data" / "stale.json").exists()

    index = strict_json((tmp_path / "data" / "index.json").read_text(encoding="utf-8"))
    assert [t["label"] for t in index["tickers"]] == [None, "삼성전자"]
    assert index["tickers"][0]["name"] == "Invesco QQQ Trust"
    assert index["tickers"][0]["levels"] is None
    assert index["tickers"][1]["levels"] == [-10.0, -20.0, -30.0]  # 부호는 음수로 맞춘다
    assert build_data.custom_levels([1, 2]) is None and build_data.custom_levels(["a", 1, 2]) is None
    # 종목 목록용 요약: 1.0 → 2.0(고점) → 1.5 이면 현재 -25%
    assert index["tickers"][0]["last_close"] == 1.5
    assert index["tickers"][0]["dd"] == -0.25
    assert index["fx"] == {"USD": "fx/USD.json"}
    assert (tmp_path / "data" / "QQQ.json").exists()
    assert (tmp_path / "data" / "005930.KS.json").exists()
    assert (tmp_path / "data" / "fx" / "USD.json").exists()


def test_build_keeps_old_data_when_everything_fails(monkeypatch, tmp_path):
    monkeypatch.setattr(data, "load", lambda code: (_ for _ in ()).throw(data.NotFound("없음")))
    out = tmp_path / "data"
    out.mkdir()
    (out / "stale.json").write_text("{}")

    result = build_data.build([{"code": "NOPE"}], out_dir=out, sleep=lambda s: None)

    assert result["ok"] == 0
    assert (out / "stale.json").exists()  # 전부 실패하면 지난번 데이터를 그대로 둔다
    assert not (tmp_path / "data.tmp").exists()


def test_build_records_processing_error_and_continues(monkeypatch, tmp_path):
    good = ("QQQ", frame([1.0, 2.0]), {"currency": "USD"})
    monkeypatch.setattr(data, "load", lambda code: good if code == "QQQ" else ("BAD", frame([1.0]), {"currency": "USD"}))
    real_payload = data.payload

    def payload(symbol, df, meta):
        if symbol == "BAD":
            raise TypeError("이상한 데이터")
        return real_payload(symbol, df, meta)

    monkeypatch.setattr(data, "payload", payload)
    monkeypatch.setattr(data, "load_fx", lambda cur: pd.Series([1300.0], index=pd.to_datetime(["2010-01-01"])))

    result = build_data.build([{"code": "BAD"}, {"code": "QQQ"}], out_dir=tmp_path / "data", sleep=lambda s: None)

    assert result["ok"] == 1
    assert [code for code, _ in result["failures"]] == ["BAD"]
    assert (tmp_path / "data" / "QQQ.json").exists()


def test_main_exit_code_is_1_when_any_ticker_fails(monkeypatch, capsys):
    monkeypatch.setattr(build_data, "build", lambda tickers, **kw: {"ok": 14, "failures": [("GCW00", "없음")]})
    assert build_data.main() == 1
    assert "GCW00" in capsys.readouterr().out

    monkeypatch.setattr(build_data, "build", lambda tickers, **kw: {"ok": 15, "failures": [], "kept": ["QQQ"]})
    assert build_data.main() == 0  # 지난 배포 데이터로 유지한 종목은 실패가 아니다
    assert "QQQ" in capsys.readouterr().out


def test_with_retry_backs_off_and_gives_up(monkeypatch):
    waits = []
    calls = {"n": 0}

    def flaky():
        calls["n"] += 1
        raise ConnectionError("끊김")

    with pytest.raises(ConnectionError):
        build_data.with_retry(flaky, "X", sleep=waits.append)
    assert calls["n"] == build_data.RETRIES + 1
    assert waits == [5, 10, 20]

    def gone():
        raise data.NotFound("없음")

    with pytest.raises(data.NotFound):
        build_data.with_retry(gone, "X", sleep=waits.append)
    assert waits == [5, 10, 20]  # 없는 종목은 재시도하지 않는다


# ---------- 미완성 당일 봉 ----------


def _bars(*dates):
    idx = pd.to_datetime(list(dates))
    return pd.DataFrame({"Close": [1.0] * len(idx), "Adj Close": [1.0] * len(idx)}, index=idx)


def _session(start, end, tz):
    regular = {"start": pd.Timestamp(start, tz=tz), "end": pd.Timestamp(end, tz=tz)}
    return {"exchangeTimezoneName": tz, "currentTradingPeriod": {"regular": regular}}


@pytest.mark.parametrize(
    "now_utc, kept",
    [
        ("2026-12-05 03:13", 2),  # 오늘(UTC) 봉이 아직 진행 중 → 뺀다
        ("2026-12-06 00:40", 3),  # 마감 뒤 30분이 지남 → 둔다
    ],
)
def test_drop_unfinished_last_bar_crypto(monkeypatch, now_utc, kept):
    monkeypatch.setattr(data, "_now", lambda: pd.Timestamp(now_utc, tz="UTC"))
    df = _bars("2026-12-03", "2026-12-04", "2026-12-05")
    meta = _session("2026-12-05 00:00", "2026-12-05 23:59", "UTC")
    assert len(data.drop_unfinished_last_bar(df, meta)) == kept


@pytest.mark.parametrize(
    "now_utc, kept",
    [
        ("2026-12-04 15:00", 1),  # 미국 장중(10:00 ET) → 당일 봉을 뺀다
        ("2026-12-04 21:10", 1),  # 마감 10분 뒤 → 아직 확정 전으로 본다
        ("2026-12-04 22:17", 2),  # 배포 시각(17:17 ET) → 둔다
        ("2026-12-07 14:00", 2),  # 다른 날 → 둔다
    ],
)
def test_drop_unfinished_last_bar_stock(monkeypatch, now_utc, kept):
    monkeypatch.setattr(data, "_now", lambda: pd.Timestamp(now_utc, tz="UTC"))
    df = _bars("2026-12-03", "2026-12-04")
    meta = _session("2026-12-04 09:30", "2026-12-04 16:00", "America/New_York")
    assert len(data.drop_unfinished_last_bar(df, meta)) == kept


def test_drop_unfinished_last_bar_without_session_info(monkeypatch):
    monkeypatch.setattr(data, "_now", lambda: pd.Timestamp("2026-12-05 03:13", tz="UTC"))
    df = _bars("2026-12-04", "2026-12-05")
    # 정규장 정보가 없으면 24시간 자산만 오늘 봉을 뺀다
    assert len(data.drop_unfinished_last_bar(df, {"instrumentType": "CRYPTOCURRENCY"})) == 1
    assert len(data.drop_unfinished_last_bar(df, {"instrumentType": "EQUITY"})) == 2
    # epoch 초로 와도 된다 (예전 yfinance)
    epoch = lambda t: int(pd.Timestamp(t, tz="UTC").timestamp())  # noqa: E731
    regular = {"start": epoch("2026-12-05 00:00"), "end": epoch("2026-12-05 23:59")}
    meta = {"exchangeTimezoneName": "UTC", "currentTradingPeriod": {"regular": regular}}
    assert len(data.drop_unfinished_last_bar(df, meta)) == 1


def test_download_drops_unfinished_bar(monkeypatch):
    monkeypatch.setattr(data, "_now", lambda: pd.Timestamp("2026-12-05 03:13", tz="UTC"))
    idx = pd.to_datetime(["2026-12-04", "2026-12-05"]).tz_localize("UTC")
    df = pd.DataFrame({"Close": [1.0, 2.0], "Adj Close": [1.0, 2.0]}, index=idx)

    class FakeTicker:
        history_metadata = {**_session("2026-12-05 00:00", "2026-12-05 23:59", "UTC"), "currency": "USD"}

        def __init__(self, symbol):
            pass

        def history(self, **kwargs):
            return df

    monkeypatch.setattr(data.yf, "Ticker", FakeTicker)
    data._cache.clear()
    out, _ = data._download("BTC-TEST")
    assert list(out.index.strftime("%Y-%m-%d")) == ["2026-12-04"]


@pytest.mark.parametrize(
    "now_et, last_trade_et, kept",
    [
        ("2026-12-04 17:17", "2026-12-04 16:59:58", 2),  # 17:00 마감 뒤 조용함 → 그날 봉은 끝난 것 (배포 시각)
        ("2026-12-04 10:00", "2026-12-04 09:59:50", 1),  # 장중, 방금 거래됨 → 뺀다
        ("2026-12-04 22:40", "2026-12-04 22:39:00", 1),  # 야후가 18:00 이후 거래를 같은 날로 적어도 거래 중이면 뺀다
    ],
)
def test_drop_unfinished_last_bar_futures_use_last_trade(monkeypatch, now_et, last_trade_et, kept):
    # 선물·환율은 야후가 정규장을 00:00~23:59로 적는다. 실제 마감은 거래가 멈췄는지로 본다.
    tz = "America/New_York"
    monkeypatch.setattr(data, "_now", lambda: pd.Timestamp(now_et, tz=tz))
    df = _bars("2026-12-03", "2026-12-04")
    meta = {**_session("2026-12-04 00:00", "2026-12-04 23:59", tz), "regularMarketTime": pd.Timestamp(last_trade_et, tz=tz)}
    assert len(data.drop_unfinished_last_bar(df, meta)) == kept


def test_drop_unfinished_last_bar_when_bar_is_ahead_of_session(monkeypatch):
    # 야후의 정규장 날짜가 아직 전날인데 다음 거래일 봉이 이미 시작된 경우(선물 18:00 개장)도 뺀다
    tz = "America/New_York"
    monkeypatch.setattr(data, "_now", lambda: pd.Timestamp("2026-12-03 18:30", tz=tz))
    df = _bars("2026-12-03", "2026-12-04")
    meta = {**_session("2026-12-03 00:00", "2026-12-03 23:59", tz), "regularMarketTime": pd.Timestamp("2026-12-03 18:29", tz=tz)}
    assert len(data.drop_unfinished_last_bar(df, meta)) == 1


# ---------- 데이터 품질 검사 ----------


def _day(iso):
    return int((pd.Timestamp(iso) - data.EPOCH) // pd.Timedelta(days=1))


def test_quality_warnings_gap_depends_on_asset_kind():
    days = [_day("2026-11-27"), _day("2026-11-28"), _day("2026-12-04")]  # 5일 공백
    close = [1.0, 1.0, 1.0]
    assert data.quality_warnings(days, close, "EQUITY") == []  # 주식은 연휴일 수 있어 7일 미만은 넘어간다
    crypto = data.quality_warnings(days, close, "CRYPTOCURRENCY")
    assert len(crypto) == 1 and "2026-11-28 ~ 2026-12-04 사이 5일이 비어 있어요" in crypto[0]
    days = [_day("2026-11-20"), _day("2026-11-28")]  # 7일 공백
    assert len(data.quality_warnings(days, [1.0, 1.0], "ETF")) == 1


def test_quality_warnings_jump_and_window():
    days = [_day("2026-12-01"), _day("2026-12-02"), _day("2026-12-03")]
    out = data.quality_warnings(days, [100.0, 55.0, 56.0], "EQUITY")
    assert len(out) == 1 and out[0].startswith("2026-12-02 하루에 -45%")
    assert data.quality_warnings(days, [100.0, 55.0, 56.0], "CRYPTOCURRENCY") == []  # 코인은 50%부터
    # 400일보다 오래된 급변·공백은 보지 않는다
    old = [_day("2020-01-01"), _day("2020-01-02"), _day("2026-12-02"), _day("2026-12-03")]
    out = data.quality_warnings(old, [100.0, 50.0, 50.0, 50.0], "EQUITY")
    assert all("하루에" not in w for w in out)  # 2020년 급변은 무시
    assert len(out) == 1 and out[0].startswith("2020-01-02 ~ 2026-12-02")  # 창 안에서 끝나는 공백은 알린다


def test_build_puts_warnings_in_index(monkeypatch, tmp_path):
    idx = pd.to_datetime(["2026-11-20", "2026-11-28"])  # 7일 공백
    df = pd.DataFrame({"Close": [1.0, 1.0], "Adj Close": [1.0, 1.0]}, index=idx)
    monkeypatch.setattr(data, "load", lambda code: ("QQQ", df, {"currency": "USD", "instrumentType": "ETF"}))
    monkeypatch.setattr(data, "load_fx", lambda cur: pd.Series([1300.0], index=pd.to_datetime(["2010-01-01"])))
    build_data.build([{"code": "QQQ"}], out_dir=tmp_path / "data", sleep=lambda s: None)
    index = strict_json((tmp_path / "data" / "index.json").read_text(encoding="utf-8"))
    assert index["tickers"][0]["warnings"] == ["2026-11-20 ~ 2026-11-28 사이 7일이 비어 있어요"]


def test_load_fdr_drops_todays_bar_during_krx_session(monkeypatch):
    today = pd.Timestamp("2026-12-04")  # 금요일
    idx = pd.DatetimeIndex([today - pd.Timedelta(days=1), today])
    _fake_fdr(monkeypatch, result=pd.DataFrame({"Close": [100, 101]}, index=idx))
    # 10:17 장중 → 오늘 봉은 임시 종가라 뺀다
    monkeypatch.setattr(data, "_now", lambda: pd.Timestamp("2026-12-04 10:17", tz="Asia/Seoul").tz_convert("UTC"))
    df, _ = data.load_fdr("005930")
    assert list(df.index) == [idx[0]]
    # 마감(15:30) 뒤 30분이 지나면 그대로 둔다
    monkeypatch.setattr(data, "_now", lambda: pd.Timestamp("2026-12-04 16:05", tz="Asia/Seoul").tz_convert("UTC"))
    df, _ = data.load_fdr("005930")
    assert len(df) == 2


def _spark_series(n_days=800):
    days = list(range(20000, 20000 + n_days))
    close = [100 + 30 * ((i * 37) % 17) / 17 + i * 0.05 for i in range(n_days)]
    close[-1] = close[-1] * 0.8
    return days, close


def test_spark_points_length_and_last_matches_dd():
    days, close = _spark_series()
    pts = data.spark_points(days, close)
    assert len(pts) == 52
    dd = round(close[-1] / max(close) - 1, 6)
    assert pts[-1] == round(dd, 4)


def test_spark_points_all_non_positive():
    days, close = _spark_series()
    assert all(v <= 0 for v in data.spark_points(days, close))


def test_spark_points_running_max():
    assert data.spark_points([1, 2, 3], [100, 120, 90]) == [0.0, 0.0, -0.25]


def test_spark_points_short_and_empty():
    days = list(range(10))
    assert len(data.spark_points(days, [1.0 + i for i in days])) == 10
    assert data.spark_points([], []) == []
    assert data.spark_points([1, 2], [float("nan"), 0]) == []


def test_build_keeps_live_data_for_a_failed_ticker(monkeypatch, tmp_path):
    good = ("QQQ", frame([1.0, 2.0]), {"currency": "USD"})

    def load(code):
        if code == "QQQ":
            return good
        raise data.NotFound("상장폐지")

    monkeypatch.setattr(data, "load", load)
    monkeypatch.setattr(data, "load_fx", lambda cur: pd.Series([1300.0], index=pd.to_datetime(["2010-01-01"])))
    live_files = {
        "index.json": json.dumps({
            "generated_at": "2026-12-01T22:30:00+00:00",
            "tickers": [{"code": "GCW00", "label": "옛 이름", "symbol": "GC=F", "file": "GC_F.json", "currency": "USD",
                         "dd": -0.1, "warnings": ["최근 거래일 1일 빠짐"]}],
        }).encode(),
        "GC_F.json": b'{"d":[1,2],"close":[1.0,2.0]}',
    }
    asked = []

    def live(rel):
        asked.append(rel)
        return live_files.get(rel)

    tickers = [{"code": "QQQ"}, {"code": "GCW00", "label": "금", "levels": [10, 20, 30]}, {"code": "NEW"}]
    result = build_data.build(tickers, out_dir=tmp_path / "data", sleep=lambda s: None, live=live)

    assert result["ok"] == 2 and result["kept"] == ["GCW00"]
    assert [c for c, _ in result["failures"]] == ["NEW"]  # 지난 배포에도 없던 종목은 실패로 남는다
    assert (tmp_path / "data" / "GC_F.json").read_bytes() == live_files["GC_F.json"]
    index = json.loads((tmp_path / "data" / "index.json").read_text(encoding="utf-8"))
    assert [t["code"] for t in index["tickers"]] == ["QQQ", "GCW00"]  # 순서는 tickers.json 그대로
    kept = index["tickers"][1]
    assert kept["stale_since"] == "2026-12-01" and kept["label"] == "금" and kept["levels"] == [-10.0, -20.0, -30.0]
    assert kept["warnings"] == ["최근 거래일 1일 빠짐", "야후에서 받지 못해 2026-12-01 배포 데이터를 유지했어요 (상장폐지)"]
    assert asked.count("index.json") == 1  # 라이브 index 는 한 번만 받는다
    assert "stale_since" not in index["tickers"][0]


def test_build_recover_keeps_first_stale_date(monkeypatch, tmp_path):
    monkeypatch.setattr(data, "load", lambda code: (_ for _ in ()).throw(data.NotFound("없음")))
    note = "야후에서 받지 못해 2026-12-01 배포 데이터를 유지했어요 (없음)"
    live_files = {
        "index.json": json.dumps({"generated_at": "2026-12-03T22:30:00+00:00", "tickers": [
            {"code": "X", "symbol": "X", "file": "X.json", "currency": "KRW", "stale_since": "2026-12-01", "warnings": [note]}]}).encode(),
        "X.json": b'{"d":[1],"close":[1.0]}',
    }
    result = build_data.build([{"code": "X"}], out_dir=tmp_path / "data", sleep=lambda s: None, live=live_files.get)
    entry = json.loads((tmp_path / "data" / "index.json").read_text(encoding="utf-8"))["tickers"][0]
    assert result["kept"] == ["X"] and result["failures"] == []
    assert entry["stale_since"] == "2026-12-01"  # 처음 못 받은 날을 유지
    assert entry["warnings"] == [note]  # 같은 문장이라 알림은 다시 가지 않는다

    # 라이브 사이트가 없으면(첫 배포) 그대로 실패
    result = build_data.build([{"code": "X"}], out_dir=tmp_path / "data2", sleep=lambda s: None, live=lambda rel: None)
    assert result["ok"] == 0 and [c for c, _ in result["failures"]] == ["X"]
