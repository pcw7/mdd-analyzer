"""공유 카드용 글꼴을 받아 부분집합(subset)으로 줄여 scripts/fonts/ 에 둔다. (개발자가 가끔 돌리는 스크립트 — 빌드에서는 안 쓴다)

사이트와 같은 글꼴(Geist 숫자·라틴, Noto Sans KR 한글)로 카드를 그리려고 한다. 글꼴을 저장소에 넣지 않으면 로컬(맑은 고딕)과
CI(나눔고딕)에서 카드가 다르게 나오고, 맑은 고딕에는 진짜 마이너스(−)가 없다.

  .venv/Scripts/python scripts/make_fonts.py        # 필요: pip install fonttools (Pillow 는 빌드에도 필요)

- Geist 700: ASCII 글자·숫자·기호 + − · ₩ → 수 KB
- Noto Sans KR 500·700: KS X 1001 한글 2,350자(euc_kr 로 인코딩되는 음절) + ASCII + 기호 → 수백 KB
둘 다 SIL Open Font License 1.1 이고 라이선스 본문을 같이 둔다.
"""
from __future__ import annotations

import io
import sys
import urllib.request
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

OUT = Path(__file__).resolve().parent / "fonts"
UA = {"User-Agent": "curl"}  # 브라우저가 아니면 Google Fonts 가 TTF 를 준다

FONTS = [
    # (저장 이름, Google Fonts css2 질의, 굵기, 라틴만?)
    ("Geist-700.ttf", "family=Geist:wght@700", 700, True),
    ("NotoSansKR-500.ttf", "family=Noto+Sans+KR:wght@500", 500, False),
    ("NotoSansKR-700.ttf", "family=Noto+Sans+KR:wght@700", 700, False),
]
LICENSES = [
    # (저장 이름, 후보 주소들 — 앞에서부터 되는 것을 쓴다)
    ("OFL-Geist.txt", [
        "https://raw.githubusercontent.com/vercel/geist-font/main/LICENSE.TXT",
        "https://raw.githubusercontent.com/vercel/geist-font/main/LICENSE.txt",
        "https://raw.githubusercontent.com/vercel/geist-font/main/LICENSE",
        "https://raw.githubusercontent.com/google/fonts/main/ofl/geist/OFL.txt",
    ]),
    ("OFL-NotoSansKR.txt", [
        "https://raw.githubusercontent.com/notofonts/noto-cjk/main/Sans/LICENSE",
        "https://raw.githubusercontent.com/notofonts/noto-cjk/main/LICENSE",
        "https://raw.githubusercontent.com/google/fonts/main/ofl/notosanskr/OFL.txt",
    ]),
]

SYMBOLS = " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~"
EXTRA = "−·₩→←↑↓％‘’“”…–—"  # 진짜 마이너스, 가운뎃점, 원 기호, 화살표, 따옴표, 줄표


def fetch(url: str) -> bytes:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def ttf_url(query: str) -> str:
    css = fetch(f"https://fonts.googleapis.com/css2?{query}").decode("utf-8")
    i = css.index("url(") + 4
    return css[i:css.index(")", i)]


def hangul_ksx1001() -> str:
    # KS X 1001 의 2,350 음절은 EUC-KR 에서 2바이트(앞 바이트 0xB0~0xC8)로 인코딩된다. 나머지 음절은 파이썬 euc_kr 코덱이
    # 8바이트 자모 조합으로 인코딩하므로(예외가 아니라) 길이로 가른다
    out = []
    for cp in range(0xAC00, 0xD7A4):
        ch = chr(cp)
        try:
            b = ch.encode("euc_kr")
        except UnicodeEncodeError:
            continue
        if len(b) == 2 and 0xB0 <= b[0] <= 0xC8:
            out.append(ch)
    assert len(out) == 2350, len(out)
    return "".join(out)


def make(name: str, query: str, weight: int, latin_only: bool) -> None:
    url = ttf_url(query)
    raw = fetch(url)
    font = TTFont(io.BytesIO(raw))
    if "fvar" in font:  # 가변 글꼴이면 그 굵기 하나로 고정한다
        font = instancer.instantiateVariableFont(font, {"wght": weight})
    text = SYMBOLS + EXTRA + ("" if latin_only else hangul_ksx1001())
    opts = subset.Options()
    opts.layout_features = ["*"]
    opts.name_IDs = ["*"]
    opts.notdef_outline = True
    opts.recalc_bounds = True
    sub = subset.Subsetter(opts)
    sub.populate(text=text)
    sub.subset(font)
    OUT.mkdir(parents=True, exist_ok=True)
    font.save(OUT / name)
    print(f"{name}: 원본 {len(raw) / 1024:.0f} KB → {(OUT / name).stat().st_size / 1024:.0f} KB ({'가변→고정' if 'fvar' in TTFont(io.BytesIO(raw)) else '고정'}) ← {url}")


def main() -> int:
    for name, query, weight, latin_only in FONTS:
        make(name, query, weight, latin_only)
    for name, urls in LICENSES:
        for url in urls:
            try:
                (OUT / name).write_bytes(fetch(url))
                print(f"{name}: {(OUT / name).stat().st_size} B ← {url}")
                break
            except Exception as e:  # noqa: BLE001 — 다음 후보로
                print(f"  {url}: {e}")
        else:
            print(f"⚠ {name}: 라이선스 본문을 못 받았어요", file=sys.stderr)
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
