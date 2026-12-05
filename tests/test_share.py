import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from scripts import share_cards  # noqa: E402

# 20800 = 2026-12-14 쯤의 에포크 일수. 날짜 계산만 확인하면 돼서 값 자체는 중요하지 않다.
DAYS = [20790, 20791, 20792]


def make_site(tmp_path):
    data = tmp_path / "data"
    data.mkdir()
    (data / "A.json").write_text(
        json.dumps({"currency": "KRW", "d": DAYS, "close": [100000.0, 120000.0, 105000.0]}), encoding="utf-8"
    )
    (data / "B.json").write_text(
        json.dumps({"currency": "USD", "d": DAYS, "close": [10.0, 20.0, 17.5]}), encoding="utf-8"
    )
    index = {
        "tickers": [
            {"code": "005930.KS", "label": "삼성전자", "currency": "KRW", "file": "A.json", "last_close": 105000.0, "dd": -0.125},
            {"code": "QQQ", "label": None, "currency": "USD", "file": "B.json", "last_close": 17.5, "dd": -0.125},
        ]
    }
    return index


def test_html_has_og_tags_and_redirect(tmp_path):
    index = make_site(tmp_path)
    n = share_cards.write_share_pages(index, tmp_path, "https://x.github.io/mdd/")
    assert n == 2
    h = (tmp_path / "s" / "005930.KS" / "index.html").read_text(encoding="utf-8")
    assert '<html lang="ko">' in h
    assert 'og:title" content="삼성전자(005930.KS) 고점 대비 −12.5%"' in h
    assert 'og:description" content="아직 매수 구간이 아니에요 · 기준1까지 2.9% 더 · 고점 120,000원' in h  # 결론이 먼저(카카오는 두 줄만 보여 준다)
    assert h.index('property="og:title"') < h.index("<title>")  # OG 가 <head> 맨 앞(슬랙은 앞 32KB 만 읽는다)
    assert 'og:site_name" content="MDD 분석기"' in h and 'og:locale" content="ko_KR"' in h
    assert 'og:image" content="https://x.github.io/mdd/s/005930.KS/card.png"' in h
    assert 'og:url" content="https://x.github.io/mdd/s/005930.KS/"' in h
    assert 'http-equiv="refresh" content="0; url=../../?q=005930.KS"' in h
    assert "twitter:card" in h
    assert not (tmp_path / "s.tmp").exists()


def test_money_format_krw_and_usd(tmp_path):
    assert share_cards.fmt_money(120000.4, "KRW") == "120,000원"
    assert share_cards.fmt_money(1234.5, "USD") == "$1,234.50"
    index = make_site(tmp_path)
    share_cards.write_share_pages(index, tmp_path, "https://x.github.io/mdd/")
    krw = (tmp_path / "s" / "005930.KS" / "index.html").read_text(encoding="utf-8")
    usd = (tmp_path / "s" / "QQQ" / "index.html").read_text(encoding="utf-8")
    assert "고점 120,000원 · 현재 105,000원" in krw
    assert "고점 $20.00 · 현재 $17.50" in usd
    assert "최대 낙폭 −12.5%" in usd
    assert "2026-12-05 기준" in usd  # 에포크 20792


def test_png_is_1200x630(tmp_path):
    pil = pytest.importorskip("PIL.Image")
    index = make_site(tmp_path)
    share_cards.write_share_pages(index, tmp_path, "https://x.github.io/mdd/")
    with pil.open(tmp_path / "s" / "QQQ" / "card.png") as img:
        assert img.size == (1200, 630)


# ---------- 3차 5단계-2: 분포·저점매수·결론 포트와 카드 레이아웃 ----------
CLOSE = [100, 110, 99, 93, 88, 95, 120, 102, 84, 78, 90, 125, 118, 100, 81, 70, 77, 130, 126]


def test_distribution_and_buy_line_match_mdd_js():
    node = shutil.which("node")
    if not node:
        pytest.skip("node 없음")
    js = (
        "const M=require(process.argv[1]);const close=JSON.parse(process.argv[2]);"
        "let run=0;const dd=close.map(c=>{run=Math.max(run,c);return c/run-1});"
        "const rows=M.distribution(dd);const b8=M.buyLine(rows,0.8),b9=M.buyLine(rows,0.9);"
        "const lv=[{name:'기준1',level:-0.15},{name:'기준2',level:-0.2},{name:'기준3',level:-0.35},{name:'저점매수',level:b9.level/100}];"
        "const plans=[0,-0.137,-0.22,-0.5].map(d=>{const p=M.todayPlan(d,lv,null);return {reached:p.reached.map(l=>l.name),next:p.next&&p.next.name,gap:p.gap}});"
        "console.log(JSON.stringify({rows:rows.map(r=>[r.level,r.cum_pct]),b8:b8.level,b9:b9.level,plans}))"
    )
    out = subprocess.run([node, "-e", js, str(ROOT / "site" / "mdd.js"), json.dumps(CLOSE)], capture_output=True, encoding="utf-8", check=True).stdout
    ref = json.loads(out)
    dd = share_cards.drawdowns(CLOSE)
    rows = share_cards.distribution(dd)
    assert [[r["level"], r["cum_pct"]] for r in rows] == [[lv, pytest.approx(c)] for lv, c in ref["rows"]]
    assert share_cards.buy_line(rows, 0.8)["level"] == ref["b8"]
    assert share_cards.buy_line(rows, 0.9)["level"] == ref["b9"]
    levels = share_cards.levels_for("EQUITY", dd, None)
    assert [l["name"] for l in levels] == ["기준1", "기준2", "기준3", "저점매수"]
    assert levels[3]["level"] == ref["b9"] / 100
    for d_, want in zip([0, -0.137, -0.22, -0.5], ref["plans"]):
        p = share_cards.today_plan(d_, levels)
        assert [l["name"] for l in p["reached"]] == want["reached"]
        assert (p["next"] or {}).get("name") == want["next"]
        assert p["gap"] == (pytest.approx(want["gap"]) if want["gap"] is not None else None)


def test_levels_for_base_and_custom():
    dd = share_cards.drawdowns(CLOSE)
    etf = share_cards.levels_for("ETF", dd, None)[3]["level"]
    stock = share_cards.levels_for("EQUITY", dd, None)[3]["level"]
    assert etf >= stock  # 80% 회복률은 90% 보다 얕은 구간에서 끊긴다
    custom = share_cards.levels_for("ETF", dd, [10, 20, 30])
    assert [l["level"] for l in custom[:3]] == [-0.1, -0.2, -0.3]
    assert [l["level"] for l in share_cards.levels_for("ETF", dd, [10, 20])[:3]] == [-0.15, -0.2, -0.35]  # 셋이 아니면 기본값


def test_verdict_templates():
    lv = [{"name": "기준1", "level": -0.15}, {"name": "기준2", "level": -0.2}, {"name": "기준3", "level": -0.35}, {"name": "저점매수", "level": -0.4}]
    assert share_cards.verdict(0.0, lv) == "지금이 최고가예요 · 기준1까지 15.0% 더"
    assert share_cards.verdict(-0.137, lv) == "아직 매수 구간이 아니에요 · 기준1까지 1.5% 더"
    assert share_cards.verdict(-0.22, lv) == "기준1·2 도달 · 기준3까지 16.7% 더"
    assert share_cards.verdict(-0.5, lv) == "기준1·2·3·저점매수 도달"
    assert all(len(share_cards.verdict(d, lv)) <= 30 for d in (0.0, -0.137, -0.22, -0.5))
    assert share_cards.verdict(-0.1, lv[:3]) == "아직 매수 구간이 아니에요 · 기준1까지 5.6% 더"


def test_card_boxes_survive_2_to_1_crop_and_size(tmp_path):
    pytest.importorskip("PIL.Image")
    s = share_cards.summarize(
        {"code": "QQQ", "label": None, "name": "Invesco QQQ Trust", "type": "ETF", "currency": "USD", "last_close": 126.0, "dd": 126 / 130 - 1},
        {"d": [20700 + i for i in range(len(CLOSE))], "close": [float(c) for c in CLOSE]},
    )
    assert s["verdict"].startswith("아직 매수 구간이 아니에요")
    boxes = share_cards.draw_card(s, tmp_path / "card.png")
    # 카카오·X 의 2:1 크롭은 위아래 15px 를 자르고, 5% 가장자리는 둥근 모서리에 가려질 수 있다
    for key in ("number", "name", "verdict", "ruler", "stats", "brand", "date"):
        x0, y0, x1, y1 = boxes[key]
        assert 15 <= y0 and y1 <= 615, (key, boxes[key])
        assert 50 <= x0 and x1 <= 1150, (key, boxes[key])
    assert boxes["number"][3] - boxes["number"][1] >= 100  # 큰 숫자는 폰 썸네일(1/3 축소)에서도 읽히게 100px 이상
    assert (tmp_path / "card.png").stat().st_size < 5 * 1024 * 1024
    # 아주 긴 이름과 결론도 줄이거나 잘라서 한 줄에
    s["label"], s["code"] = "아주 긴 종목 이름 " * 6, "LONGCODE"
    boxes = share_cards.draw_card(s, tmp_path / "card2.png")
    assert boxes["name"][2] <= 1150


def test_one_bad_ticker_does_not_stop_others(tmp_path):
    index = make_site(tmp_path)
    index["tickers"].insert(0, {"code": "BAD", "file": "missing.json"})
    assert share_cards.write_share_pages(index, tmp_path, "https://x.github.io/mdd/") == 2
