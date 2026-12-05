import json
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
    assert "og:description" in h and "자세한 매수 기준가는 사이트에서" in h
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


def test_one_bad_ticker_does_not_stop_others(tmp_path):
    index = make_site(tmp_path)
    index["tickers"].insert(0, {"code": "BAD", "file": "missing.json"})
    assert share_cards.write_share_pages(index, tmp_path, "https://x.github.io/mdd/") == 2


def test_terrain_keeps_card_size_and_background(tmp_path):
    from PIL import Image

    from data import terrain_grid

    days = [20000 + i * 20 for i in range(60)]
    close = [100 + (i % 7) * 5 - i * 0.5 for i in range(60)]
    img = Image.new("RGB", (share_cards.CARD_W, share_cards.CARD_H), share_cards.BG)
    assert share_cards.draw_terrain(img, terrain_grid(days, close)) is True
    assert img.size == (1200, 630)
    assert img.getpixel((5, 5)) == share_cards.BG and img.getpixel((1190, 620)) == share_cards.BG
    assert img.getpixel((60, 600)) == share_cards.BG  # 글자 영역은 건드리지 않는다
    one_year = terrain_grid([20000, 20010], [100, 90])
    assert share_cards.draw_terrain(img, one_year) is False
