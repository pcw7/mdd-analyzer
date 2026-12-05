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
        "days": payload["d"],
        "close": close,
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


TERRAIN_BOX = (700, 110, 1150, 470)  # 카드 오른쪽 위 — 큰 숫자 오른쪽, 종목 줄 위
TEAL, BLUE, WALL = (45, 212, 191), (110, 163, 255), (58, 64, 80)


def draw_terrain(img, grid: dict, box=TERRAIN_BOX) -> bool:
    """작은 등각 산맥 메시(장식). 높이=|하락률|, 앞=최근 연도, 라벨 없음. 연도가 2개 미만이면 그리지 않고 False."""
    years, cells = grid["years"], grid["cells"]
    if len(years) < 2:
        return False
    K, C = len(years), grid["cols"]
    # 없는 달은 직전 값(없으면 0)으로 메워 면이 끊기지 않게 한다
    val = [[0.0] * C for _ in range(K)]
    for k in range(K):
        last = 0.0
        for c in range(C):
            v = cells[k][c]
            last = abs(v) if v is not None else last
            val[k][c] = last
    deep = max(abs(grid["min"]), 0.25)
    bx0, by0, bx1, by1 = box
    bw, bh = bx1 - bx0, by1 - by0
    A, B = 1.0, 0.5  # 등각 기울기
    ground_h = (K - 1 + C - 1) * B
    hz = 0.35 * (ground_h + 0.35 * ground_h) / 0.65 / deep  # 가장 깊은 곳이 전체 높이의 약 35%
    z = lambda k, c: val[k][c] * hz  # noqa: E731
    P = lambda k, c, h: ((c + k) * A, (k - c) * B - h)  # noqa: E731  앞(최근) = 화면 아래, 왼쪽(c=0) 가장자리 보임
    pts = [P(k, c, z(k, c)) for k in range(K) for c in range(C)] + [P(k, c, 0) for k in range(K) for c in range(C)]
    x0, x1 = min(p[0] for p in pts), max(p[0] for p in pts)
    y0, y1 = min(p[1] for p in pts), max(p[1] for p in pts)
    sc = min(bw / (x1 - x0), bh / (y1 - y0))
    ox = bx0 + (bw - (x1 - x0) * sc) / 2 - x0 * sc
    oy = by0 + (bh - (y1 - y0) * sc) / 2 - y0 * sc
    S = lambda k, c, h: tuple(round(v) for v in (ox + P(k, c, h)[0] * sc, oy + P(k, c, h)[1] * sc))  # noqa: E731
    g = ImageDraw.Draw(img)
    mix = lambda a, b, t: tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))  # noqa: E731
    shade = lambda col, f: tuple(round(v * f) for v in col)  # noqa: E731
    # 벽: 앞(k=K-1) 가장자리와 왼쪽(c=0) 가장자리를 바닥까지
    for c in range(C - 1):
        g.polygon([S(K - 1, c, z(K - 1, c)), S(K - 1, c + 1, z(K - 1, c + 1)), S(K - 1, c + 1, 0), S(K - 1, c, 0)], fill=shade(WALL, 0.85))
    for k in range(K - 1):
        g.polygon([S(k, 0, z(k, 0)), S(k + 1, 0, z(k + 1, 0)), S(k + 1, 0, 0), S(k, 0, 0)], fill=WALL)
    # 윗면: 먼 것부터(k - c 가 작은 것이 뒤)
    quads = sorted(((k, c) for k in range(K - 1) for c in range(C - 1)), key=lambda q: (q[0] - q[1], q[0]))
    for k, c in quads:
        h = [z(k, c), z(k, c + 1), z(k + 1, c + 1), z(k + 1, c)]
        t = min(1.0, (sum(val[k][c : c + 2]) + sum(val[k + 1][c : c + 2])) / 4 / 0.5)
        # 법선 x 성분: 서쪽(c 방향) 기울기가 클수록 어둡게 → 0.6~1.0
        slope = ((h[1] + h[2]) - (h[0] + h[3])) / 2 / hz
        f = max(0.6, min(1.0, 0.85 - slope * 0.9))
        poly = [S(k, c, h[0]), S(k, c + 1, h[1]), S(k + 1, c + 1, h[2]), S(k + 1, c, h[3])]
        col = shade(mix(TEAL, BLUE, t), f)
        g.polygon(poly, fill=col, outline=shade(col, 0.8))
    return True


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
    try:
        sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
        from data import terrain_grid

        draw_terrain(img, terrain_grid(s["days"], s["close"]))
    except Exception as exc:  # 지형은 장식이라 실패해도 카드는 만든다
        print(f"⚠ 지형 생략: {exc}")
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
