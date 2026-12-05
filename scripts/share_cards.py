"""종목별 공유 페이지(OG 메타 + 카드 이미지)를 미리 만든다.

메신저(카카오톡·텔레그램)에 링크를 붙였을 때 요약이 보이게 site/s/<코드>/index.html 과 card.png 를 쓴다.
메신저 미리보기는 자바스크립트를 실행하지 않아서 정적 HTML 이 따로 필요하다.
"""
from __future__ import annotations

import html
import json
import re
import shutil
import sys
from datetime import date, timedelta
from pathlib import Path
from urllib.parse import quote

try:
    from PIL import Image, ImageDraw, ImageFont
except ImportError:  # Pillow 가 없으면 PNG 만 건너뛴다
    Image = ImageDraw = ImageFont = None

CARD_W, CARD_H = 1200, 630
# 사이트의 다크 토큰과 맞춘다: ground #171719, text #f2f2f3, muted #b3b3bb, 큰 숫자는 차트 파랑 chart-1 #5b93e6
BG, FG, MUTED, DOWN = (14, 15, 18), (240, 241, 243), (163, 168, 179), (45, 212, 191)  # 사이트 다크 팔레트(ground·text·muted·accent-color)
FONT_CANDIDATES = [
    "C:/Windows/Fonts/malgunbd.ttf",
    "C:/Windows/Fonts/malgun.ttf",
    "/usr/share/fonts/truetype/nanum/NanumGothicBold.ttf",
    "/usr/share/fonts/truetype/nanum/NanumGothic.ttf",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
    "/System/Library/Fonts/AppleSDGothicNeo.ttc",
]


def who(s: dict, sep: str = "") -> str:
    """라벨과 코드가 같으면 하나만 (QQQ), 다르면 둘 다 (삼성전자(005930))."""
    return s["label"] if s["label"] == s["code"] else f"{s['label']}{sep}({s['code']})"


def safe_dir(code: str) -> str:
    """코드를 폴더 이름으로 쓸 수 있게 바꾼다. 예: ^KS11 → idx-KS11, GC=F → GC_F"""
    return re.sub(r"[^A-Za-z0-9.-]", "_", code.replace("^", "idx-"))


def fmt_money(value: float, currency: str | None) -> str:
    if currency == "KRW":
        return f"{round(value):,}원"
    symbol = {"USD": "$", "EUR": "€", "JPY": "¥", "GBP": "£"}.get(currency or "", "")
    text = f"{value:,.2f}"
    return f"{symbol}{text}" if symbol else (f"{text} {currency}" if currency else text)


def fmt_pct(ratio: float) -> str:
    """−12.3% 처럼 진짜 마이너스 기호(−)로 쓴다. 0 이하만 부호를 붙인다."""
    v = round(ratio * 100, 1)
    return f"−{abs(v):.1f}%" if v < 0 else f"{v:.1f}%"


def epoch_day_to_str(day: int) -> str:
    return (date(1970, 1, 1) + timedelta(days=int(day))).isoformat()


def summarize(entry: dict, payload: dict) -> dict:
    close = payload["close"]
    peak = max(close)
    run, worst = 0.0, 0.0
    for c in close:
        run = max(run, c)
        worst = min(worst, c / run - 1)
    cur = entry.get("last_close", close[-1])
    return {
        "code": entry["code"],
        "label": entry.get("label") or entry["code"],
        "currency": entry.get("currency") or payload.get("currency"),
        "peak": peak,
        "current": cur,
        "dd": entry.get("dd", cur / peak - 1),
        "mdd": worst,
        "asof": epoch_day_to_str(payload["d"][-1]),
    }


def page_html(s: dict, page_url: str, image_url: str, code_q: str) -> str:
    e = html.escape
    title = f"{who(s)} 고점 대비 {fmt_pct(s['dd'])}"
    desc = (
        f"고점 {fmt_money(s['peak'], s['currency'])} · 현재 {fmt_money(s['current'], s['currency'])} · "
        f"최대 낙폭 {fmt_pct(s['mdd'])} · {s['asof']} 기준 — 자세한 매수 기준가는 사이트에서"
    )
    dest = f"../../?q={code_q}"  # 앱은 ?q= 로 종목을 받는다
    return f"""<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<title>{e(title)}</title>
<meta name="description" content="{e(desc)}">
<meta property="og:title" content="{e(title)}">
<meta property="og:description" content="{e(desc)}">
<meta property="og:type" content="website">
<meta property="og:url" content="{e(page_url)}">
<meta property="og:image" content="{e(image_url)}">
<meta property="og:image:width" content="{CARD_W}">
<meta property="og:image:height" content="{CARD_H}">
<meta name="twitter:card" content="summary_large_image">
<meta http-equiv="refresh" content="0; url={e(dest)}">
<script>location.replace({json.dumps(dest)});</script>
</head>
<body>
<p><a href="{e(dest)}">{e(s['label'])} 분석 보러 가기</a></p>
</body>
</html>
"""


FONT_DIR = Path(__file__).resolve().parent / "fonts"  # 사이트와 같은 글꼴(3차 5단계-1): Geist 700(라틴·숫자), Noto Sans KR 500·700(한글). scripts/make_fonts.py 로 만든다
_FONT_CACHE: dict = {}


def _load(path, size: int):
    key = (str(path), size)
    if key not in _FONT_CACHE:
        try:
            _FONT_CACHE[key] = ImageFont.truetype(str(path), size)
        except Exception:  # noqa: BLE001 — 없으면 None
            _FONT_CACHE[key] = None
    return _FONT_CACHE[key]


def _font(size: int, weight: int = 700):
    """글꼴 한 쌍(라틴·숫자용, 한글용). 번들이 없으면 시스템 글꼴 하나로 둘 다 쓴다."""
    latin = _load(FONT_DIR / "Geist-700.ttf", size)
    kr = _load(FONT_DIR / ("NotoSansKR-700.ttf" if weight >= 600 else "NotoSansKR-500.ttf"), size)
    if latin and kr:
        return latin, kr
    for path in FONT_CANDIDATES:
        f = _load(path, size)
        if f:
            return f, f
    try:
        f = ImageFont.load_default(size)  # Pillow 10.1 이상
    except Exception:  # noqa: BLE001
        f = ImageFont.load_default()
    return f, f


def _is_latin(ch: str) -> bool:
    return " " <= ch <= "~" or ch in "−·"


def draw_text(d, x: int, y: int, text: str, size: int, fill, weight: int = 700) -> int:
    """한 줄을 글자마다 글꼴을 골라(라틴·숫자는 Geist, 나머지는 Noto Sans KR) 그린다. y 는 기준선(baseline). 그린 끝의 x 를 돌려준다."""
    latin, kr = _font(size, weight)
    runs: list[list] = []
    for ch in text:
        lat = _is_latin(ch)
        if runs and runs[-1][0] == lat:
            runs[-1][1] += ch
        else:
            runs.append([lat, ch])
    for lat, run in runs:
        f = latin if lat else kr
        d.text((x, y), run, font=f, fill=fill, anchor="ls")
        x += int(round(f.getlength(run)))
    return x


def draw_card(s: dict, path: Path) -> None:
    img = Image.new("RGB", (CARD_W, CARD_H), BG)
    d = ImageDraw.Draw(img)
    draw_text(d, 60, 72, "MDD 분석기", 34, MUTED, 500)
    draw_text(d, 60, 158, "고점 대비", 40, MUTED, 500)
    draw_text(d, 60, 350, fmt_pct(s["dd"]), 190, DOWN)
    draw_text(d, 60, 458, who(s, " "), 52, FG)
    line = (
        f"고점 {fmt_money(s['peak'], s['currency'])} · 현재 {fmt_money(s['current'], s['currency'])}"
        f" · 최대 낙폭 {fmt_pct(s['mdd'])}"
    )
    draw_text(d, 60, 524, line, 36, FG, 500)
    draw_text(d, 60, 578, f"{s['asof']} 기준", 30, MUTED, 500)
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path, "PNG")


def write_share_pages(index: dict, out_site_dir: Path, site_url: str, data_dir: Path | None = None) -> int:
    """종목마다 <out_site_dir>/s/<코드>/{index.html, card.png} 를 만든다. 돌려주는 값: 만든 종목 수.

    s.tmp 에 먼저 만들고 끝에 s 와 통째로 바꾼다. 중간에 멈춰도 지난 공유 페이지가 남게.
    종목 하나가 실패해도 나머지는 계속한다.
    """
    out_site_dir = Path(out_site_dir)
    data_dir = Path(data_dir) if data_dir else out_site_dir / "data"
    base = site_url.rstrip("/") + "/"
    can_png = Image is not None
    if not can_png:
        print("⚠ Pillow 가 없어 공유 카드 이미지(PNG)는 건너뛰고 HTML 만 만들어요")
    tmp = out_site_dir / "s.tmp"
    if tmp.exists():
        shutil.rmtree(tmp)
    tmp.mkdir(parents=True)
    made = 0
    for entry in index.get("tickers", []):
        code = entry["code"]
        try:
            payload = json.loads((data_dir / entry["file"]).read_text(encoding="utf-8"))
            s = summarize(entry, payload)
            sub = safe_dir(code)
            folder = tmp / sub
            folder.mkdir(parents=True, exist_ok=True)
            image_url = f"{base}s/{quote(sub)}/card.png"
            if can_png:
                draw_card(s, folder / "card.png")
            (folder / "index.html").write_text(
                page_html(s, f"{base}s/{quote(sub)}/", image_url, quote(code, safe="")), encoding="utf-8"
            )
            made += 1
        except Exception as exc:
            print(f"⚠ 공유 페이지 {code}: {exc}")
    final = out_site_dir / "s"
    if made:
        if final.exists():
            shutil.rmtree(final)
        tmp.rename(final)
    else:
        shutil.rmtree(tmp)
    return made


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    site = Path(__file__).resolve().parents[1] / "site"
    idx = json.loads((site / "data" / "index.json").read_text(encoding="utf-8"))
    print(f"{write_share_pages(idx, site, 'https://pcw7.github.io/mdd-analyzer/')}개 만듦")
