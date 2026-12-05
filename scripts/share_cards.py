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


def _font(size: int):
    for path in FONT_CANDIDATES:
        try:
            return ImageFont.truetype(path, size)
        except Exception:
            continue
    try:
        return ImageFont.load_default(size)  # Pillow 10.1 이상
    except Exception:
        return ImageFont.load_default()


def draw_card(s: dict, path: Path) -> None:
    # 맑은 고딕에는 진짜 마이너스(−)가 없어서 이미지에서는 하이픈(-)으로 그린다
    fmt_pct = lambda r: globals()["fmt_pct"](r).replace("−", "-")  # noqa: E731
    img = Image.new("RGB", (CARD_W, CARD_H), BG)
    d = ImageDraw.Draw(img)
    d.text((60, 40), "MDD 분석기", font=_font(34), fill=MUTED)
    d.text((60, 120), "고점 대비", font=_font(40), fill=MUTED)
    d.text((60, 175), fmt_pct(s["dd"]), font=_font(190), fill=DOWN)
    d.text((60, 410), who(s, " "), font=_font(52), fill=FG)
    line = (
        f"고점 {fmt_money(s['peak'], s['currency'])}  ·  현재 {fmt_money(s['current'], s['currency'])}"
        f"  ·  최대 낙폭 {fmt_pct(s['mdd'])}"
    )
    d.text((60, 490), line, font=_font(36), fill=FG)
    d.text((60, 550), f"{s['asof']} 기준", font=_font(30), fill=MUTED)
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
