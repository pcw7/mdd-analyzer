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
FAINT, TRACK = (110, 115, 128), (38, 41, 48)  # 마크의 최고가 선(faint), 자의 바탕 트랙
MARGIN = 60  # 가장자리 5% 안전 영역(1200 의 5%). 카카오·X 는 가장자리를 자르거나 모서리를 둥글게 만든다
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


def fmt_pct(ratio: float, digits: int = 1) -> str:
    """−12.3% 처럼 진짜 마이너스 기호(−)로 쓴다. 0 이하만 부호를 붙인다. digits=0 이면 −15% (자 눈금)."""
    v = round(ratio * 100, digits)
    return f"−{abs(v):.{digits}f}%" if v < 0 else f"{v:.{digits}f}%"


def epoch_day_to_str(day: int) -> str:
    return (date(1970, 1, 1) + timedelta(days=int(day))).isoformat()


# ---------- mdd.js 의 분포·저점매수·오늘의 계획을 파이썬으로 (같은 정의 — tests/test_share.py 가 node 로 대조한다) ----------
LEVELS = [0] + [-x for x in range(5, 101, 5)]  # 분포표 구간 0%, −5%, … −100%
EPS = 1e-9
LOW_BASE_TYPES = {"ETF", "INDEX", "MUTUALFUND"}  # 회복률 80% (개별 종목은 90%) — alerts.js·app.js 와 같다
DEFAULT_LEVELS = [-15, -20, -35]


def drawdowns(close: list) -> list:
    run, out = 0.0, []
    for c in close:
        run = max(run, c)
        out.append(c / run - 1)
    return out


def distribution(dd: list) -> list:
    n = len(dd)
    rows = []
    for level in LEVELS:
        floor = level / 100 - EPS
        days = sum(1 for v in dd if v >= floor)
        rows.append({"level": level, "days": days, "cum_pct": days / n})
    return rows


def buy_line(rows: list, base: float):
    return next((r for r in rows if r["cum_pct"] >= base - 1e-12), None)


def levels_for(ticker_type, dd: list, custom) -> list:
    """기준1~3(tickers.json 의 levels 또는 기본값) + 저점매수 구간. level 은 음수 비율."""
    base = 0.8 if ticker_type in LOW_BASE_TYPES else 0.9
    buy = buy_line(distribution(dd), base)
    ok = isinstance(custom, list) and len(custom) == 3 and all(isinstance(v, (int, float)) and v == v for v in custom)
    levels = [{"name": f"기준{i + 1}", "level": -abs(v) / 100} for i, v in enumerate(custom if ok else DEFAULT_LEVELS)]
    if buy:
        levels.append({"name": "저점매수", "level": buy["level"] / 100})
    return levels


def today_plan(dd: float, levels: list) -> dict:
    ls = sorted((l for l in levels if l["level"] is not None and l["level"] < -EPS), key=lambda l: -l["level"])
    reached = [l for l in ls if dd <= l["level"] + EPS]
    nxt = next((l for l in ls if dd > l["level"] + EPS), None)
    return {"reached": reached, "next": nxt, "gap": (1 + nxt["level"]) / (1 + dd) - 1 if nxt else None}


def fill_names(fills: list) -> str:
    nums = [f["name"][2:] for f in fills if f["name"].startswith("기준")]
    out = [f"기준{'·'.join(nums)}"] if nums else []
    if any(f["name"] == "저점매수" for f in fills):
        out.append("저점매수")
    return "·".join(out) or "–"


def verdict(dd: float, levels: list) -> str:
    """사이트 히어로의 결론과 같은 상태 넷(최고가·아직 아님·도달·저점매수 구간)을 30자 안에. 투자금 계획은 사용자 기기 값이라 뺀다."""
    p = today_plan(dd, levels)
    more = f" · {p['next']['name']}까지 {fmt_pct(-p['gap'])} 더" if p["next"] else ""
    if not p["reached"]:
        return ("지금이 최고가예요" if dd >= -EPS else "아직 매수 구간이 아니에요") + more
    return f"{fill_names(p['reached'])} 도달{more}"


def summarize(entry: dict, payload: dict) -> dict:
    close = payload["close"]
    peak = max(close)
    dd_series = drawdowns(close)
    cur = entry.get("last_close", close[-1])
    dd = entry.get("dd", cur / peak - 1)
    levels = levels_for(entry.get("type"), dd_series, entry.get("levels"))
    return {
        "code": entry["code"],
        "label": entry.get("label") or entry["code"],
        "name": entry.get("name") or "",
        "currency": entry.get("currency") or payload.get("currency"),
        "peak": peak,
        "current": cur,
        "dd": dd,
        "mdd": min(dd_series),
        "asof": epoch_day_to_str(payload["d"][-1]),
        "levels": levels,
        "verdict": verdict(dd, levels),
    }


def page_html(s: dict, page_url: str, image_url: str, code_q: str) -> str:
    """공유 페이지. OG 태그를 <head> 맨 앞에 둔다 — 슬랙 등은 앞 32KB 만 읽고, 카카오는 og:description 을 두 줄만 보여 주니 결론을 먼저."""
    e = html.escape
    title = f"{who(s)} 고점 대비 {fmt_pct(s['dd'])}"
    desc = (
        f"{s['verdict']} · 고점 {fmt_money(s['peak'], s['currency'])} · 현재 {fmt_money(s['current'], s['currency'])} · "
        f"최대 낙폭 {fmt_pct(s['mdd'])} · {s['asof']} 기준"
    )
    dest = f"../../?q={code_q}"  # 앱은 ?q= 로 종목을 받는다
    return f"""<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta property="og:title" content="{e(title)}">
<meta property="og:description" content="{e(desc)}">
<meta property="og:image" content="{e(image_url)}">
<meta property="og:image:width" content="{CARD_W}">
<meta property="og:image:height" content="{CARD_H}">
<meta property="og:image:alt" content="{e(title)} — {e(s['verdict'])}">
<meta property="og:type" content="website">
<meta property="og:url" content="{e(page_url)}">
<meta property="og:site_name" content="MDD 분석기">
<meta property="og:locale" content="ko_KR">
<meta name="twitter:card" content="summary_large_image">
<title>{e(title)}</title>
<meta name="description" content="{e(desc)}">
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


def _runs(text: str) -> list:
    runs: list[list] = []
    for ch in text:
        lat = _is_latin(ch)
        if runs and runs[-1][0] == lat:
            runs[-1][1] += ch
        else:
            runs.append([lat, ch])
    return runs


def text_width(text: str, size: int, weight: int = 700) -> int:
    latin, kr = _font(size, weight)
    return int(round(sum((latin if lat else kr).getlength(run) for lat, run in _runs(text))))


def fit_text(text: str, size: int, max_w: int, min_size: int, weight: int = 700) -> tuple:
    """max_w 에 들어갈 때까지 글자 크기를 2씩 줄이고(min_size 까지), 그래도 넘치면 … 으로 자른다. (크기, 글)"""
    while size > min_size and text_width(text, size, weight) > max_w:
        size -= 2
    while len(text) > 1 and text_width(text, size, weight) > max_w:
        text = text[:-2].rstrip() + "…"
    return size, text


def draw_text(d, x: int, y: int, text: str, size: int, fill, weight: int = 700) -> tuple:
    """한 줄을 글자마다 글꼴을 골라(라틴·숫자는 Geist, 나머지는 Noto Sans KR) 그린다. y 는 기준선(baseline).
    그린 글의 상자 (x0, y0, x1, y1) 를 돌려준다 — [2] 가 다음 글의 x."""
    latin, kr = _font(size, weight)
    x0, top, bottom = x, y, y
    for lat, run in _runs(text):
        f = latin if lat else kr
        d.text((x, y), run, font=f, fill=fill, anchor="ls")
        b = d.textbbox((x, y), run, font=f, anchor="ls")
        top, bottom = min(top, b[1]), max(bottom, b[3])
        x += int(round(f.getlength(run)))
    return (x0, top, x, bottom)


def draw_mark(d, x: int, y: int, size: int) -> tuple:
    """사이드바·파비콘과 같은 마크: 최고가 선 + V 낙폭 + "지금" 점 (viewBox 24 를 size 로)."""
    k = size / 24
    pt = lambda px, py: (x + px * k, y + py * k)  # noqa: E731
    d.line([pt(3, 5), pt(21, 5)], fill=FAINT, width=max(2, round(1.5 * k)))
    d.line([pt(3, 5), pt(6, 5), pt(12, 18), pt(19, 5), pt(21, 5)], fill=FG, width=max(2, round(2 * k)), joint="curve")
    r = 1.6 * k
    cx, cy = pt(12, 18)
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=DOWN)
    return (x, y, x + size, y + size)


def draw_ruler(d, s: dict, x0: int, x1: int, y: int) -> tuple:
    """낙폭 자 미니: 0% → 바닥(최대 낙폭·지금·기준 중 가장 깊은 값) 트랙, 지금까지 청록 채움, 기준1~3·저점매수 눈금과 이름·값."""
    floor = min(-0.05, s["mdd"], s["dd"], *(l["level"] for l in s["levels"]))
    at = lambda v: x0 + (x1 - x0) * min(1.0, max(0.0, v / floor))  # noqa: E731
    h = 10
    d.rounded_rectangle([x0, y, x1, y + h], radius=h // 2, fill=TRACK)
    nx = at(s["dd"])
    if nx - x0 >= h:
        d.rounded_rectangle([x0, y, nx, y + h], radius=h // 2, fill=DOWN)
    # 눈금 + 이름·값 라벨(겹치면 오른쪽으로 밀고, 끝을 넘으면 왼쪽으로 되민다)
    labels = []
    for l in s["levels"]:
        tx = at(l["level"])
        d.line([(tx, y - 6), (tx, y + h + 6)], fill=FG, width=2)
        text = f"{l['name']} {fmt_pct(l['level'], 0)}"
        w = text_width(text, 22, 500)
        labels.append([max(x0, min(x1 - w, tx - w / 2)), w, text])
    labels.sort(key=lambda a: a[0])
    for i in range(1, len(labels)):
        labels[i][0] = max(labels[i][0], labels[i - 1][0] + labels[i - 1][1] + 14)
    for i in range(len(labels) - 1, 0, -1):
        if labels[i][0] + labels[i][1] > x1:
            labels[i][0] = x1 - labels[i][1]
        labels[i - 1][0] = min(labels[i - 1][0], labels[i][0] - labels[i - 1][1] - 14)
    for lx, w, text in labels:
        draw_text(d, int(round(lx)), y + h + 34, text, 22, MUTED, 500)
    # "지금" 점: 트랙 위 라벨 + 바탕색 테두리의 청록 점
    r = 10
    d.ellipse([nx - r - 3, y + h / 2 - r - 3, nx + r + 3, y + h / 2 + r + 3], fill=BG)
    d.ellipse([nx - r, y + h / 2 - r, nx + r, y + h / 2 + r], fill=DOWN)
    w = text_width("지금", 22, 700)
    draw_text(d, int(round(max(x0, min(x1 - w, nx - w / 2)))), y - 16, "지금", 22, DOWN, 700)
    return (x0, y - 40, x1, y + h + 40)


def draw_card(s: dict, path: Path) -> dict:
    """1200×630 공유 카드. 돌려주는 상자들로 테스트가 2:1 크롭(y 15~615)·안전 영역을 확인한다."""
    img = Image.new("RGB", (CARD_W, CARD_H), BG)
    d = ImageDraw.Draw(img)
    L, R = MARGIN, CARD_W - MARGIN
    boxes = {}
    # 1줄: 마크 + 서비스 이름, 오른쪽에 날짜
    boxes["mark"] = draw_mark(d, L, 40, 34)
    boxes["brand"] = draw_text(d, L + 46, 70, "MDD 분석기", 30, MUTED, 500)
    date = f"{s['asof']} 기준"
    boxes["date"] = draw_text(d, R - text_width(date, 26, 500), 70, date, 26, MUTED, 500)
    # 2줄: 종목명 · 코드 (라벨 없으면 영문 이름)
    title = s["label"] if s["label"] != s["code"] else (s["name"] or s["code"])
    if title != s["code"]:
        title = f"{title} · {s['code']}"
    size, title = fit_text(title, 44, R - L, 32)
    boxes["name"] = draw_text(d, L, 146, title, size, FG, 700)
    # 3줄: "고점 대비" + 큰 숫자
    boxes["label"] = draw_text(d, L, 206, "고점 대비", 28, MUTED, 500)
    boxes["number"] = draw_text(d, L - 6, 348, fmt_pct(s["dd"]), 160, DOWN, 700)
    # 4줄: 결론 한 줄
    size, text = fit_text(s["verdict"], 34, R - L, 26, 500)
    boxes["verdict"] = draw_text(d, L, 410, text, size, FG, 500)
    # 5줄: 낙폭 자 미니
    boxes["ruler"] = draw_ruler(d, s, L, R, 466)
    # 6줄: 고점 · 현재 · 최대 낙폭
    line = (
        f"고점 {fmt_money(s['peak'], s['currency'])} · 현재 {fmt_money(s['current'], s['currency'])}"
        f" · 최대 낙폭 {fmt_pct(s['mdd'])}"
    )
    size, line = fit_text(line, 26, R - L, 20, 500)
    boxes["stats"] = draw_text(d, L, 588, line, size, MUTED, 500)
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path, "PNG", optimize=True)
    return boxes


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
