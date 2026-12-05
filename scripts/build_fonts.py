"""사이트 글꼴 만들기 — 사이트가 쓰는 글자만 담은 Geist · Noto Sans KR 부분집합(굵기 가변) 2파일을 Google Fonts 에서 받아 site/fonts/ 에 둔다 (3차 폰 성능).

Noto Sans KR 을 Google Fonts 에서 그대로 쓰면 한글이 100여 조각(unicode-range @font-face 129개)으로 와 이 사이트 글자에 걸리는 조각만 14개 · 246KB 였고,
Google 서버 두 곳(CSS → 파일)을 거쳐 첫 그림이 늦었다. 글자를 지정한(text=) 요청은 가족마다 가변 글꼴 한 파일(Noto Sans KR 약 61KB, Geist 약 21KB)을
주고, 그 파일을 같은 origin 에 두고 preload 하면 데이터와 함께 온다. 라이선스는 둘 다 OFL(site/fonts/OFL-Geist.txt · OFL-NotoSansKR.txt).

쓰임:
  python scripts/build_fonts.py          # 글자 목록을 뽑아 Google Fonts 에서 부분집합 woff2 2개를 받아 site/fonts/ 에 쓴다(인터넷 필요).
                                         # UI 글자·종목 라벨이 바뀌면 다시 돌린다. 담긴 글자는 site/fonts/subset-chars.txt 에 함께 쓴다
  python scripts/build_fonts.py --check  # 저장소의 글자가 모두 subset-chars.txt 에 있고 woff2 두 파일이 있는지(pytest 가 부른다, 인터넷 불필요)

글자 출처: site/index.html 본문(주석 제외), site/app.js · format.js · mdd.js 의 코드(주석 제외 — 한글은 문자열에만 있다), tickers.json 의 문자열,
있으면 site/data/index.json 의 종목 이름, 인쇄 가능한 ASCII 전부. 부분집합에 없는 글자(새 종목 이름의 드문 음절 등)는 시스템 글꼴로 그려진다.
--check 는 데이터 없이 저장소 소스만 본다(CI 는 데이터를 만들기 전에 테스트한다).
"""
from __future__ import annotations

import json
import re
import sys
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
INDEX = ROOT / "site" / "index.html"
JS = [ROOT / "site" / "app.js", ROOT / "site" / "format.js", ROOT / "site" / "mdd.js"]
FONT_DIR = ROOT / "site" / "fonts"
CHARS_FILE = FONT_DIR / "subset-chars.txt"
FAMILIES = {"Geist": "Geist-sub.woff2", "Noto Sans KR": "NotoSansKR-sub.woff2"}
CSS2 = "https://fonts.googleapis.com/css2?family=Geist:wght@400..700&family=Noto+Sans+KR:wght@400..700&display=swap&text="
# 최신 Chrome 으로 요청해야 woff2 가변 글꼴로 준다
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"}


def strip_js_comments(src: str) -> str:
    src = re.sub(r"/\*.*?\*/", "", src, flags=re.S)
    src = re.sub(r"(?m)^\s*//.*$", "", src)
    return re.sub(r"(?m)\s//\s.*$", "", src)  # 줄 끝 주석. 문자열 속 'https://' 는 양옆에 공백이 없어 남는다


def _strings(obj) -> str:
    if isinstance(obj, str):
        return obj
    if isinstance(obj, dict):
        return "".join(_strings(v) for v in obj.values())
    if isinstance(obj, list):
        return "".join(_strings(v) for v in obj)
    return ""


def collect(include_data: bool) -> set[str]:
    html = re.sub(r"<!--.*?-->", "", INDEX.read_text(encoding="utf-8"), flags=re.S)
    text = html + "".join(strip_js_comments(p.read_text(encoding="utf-8")) for p in JS)
    text += _strings(json.loads((ROOT / "tickers.json").read_text(encoding="utf-8")))
    data = ROOT / "site" / "data" / "index.json"
    if include_data and data.exists():
        text += "".join((t.get("name") or "") + (t.get("label") or "") for t in json.loads(data.read_text(encoding="utf-8")).get("tickers", []))
    chars = {c for c in text if ord(c) >= 0x20 and c != "\x7f" and not c.isspace()}
    chars |= {chr(c) for c in range(0x21, 0x7F)}
    return chars


def fetch(url: str) -> bytes:
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
        return r.read()


def build(chars: set[str]) -> int:
    css = fetch(CSS2 + urllib.parse.quote("".join(sorted(chars)), safe="")).decode("utf-8")
    faces = re.findall(r"@font-face\s*{(.*?)}", css, flags=re.S)
    got = {}
    for f in faces:
        fam = re.search(r"font-family:\s*'([^']+)'", f)
        url = re.search(r"url\(([^)]+)\)", f)
        if fam and url:
            got.setdefault(fam.group(1), []).append(url.group(1))
    for fam, name in FAMILIES.items():
        urls = got.get(fam) or []
        if len(urls) != 1:
            print(f"{fam}: @font-face 가 {len(urls)}개예요(가변 글꼴 한 파일을 기대). 응답을 확인해 주세요")
            return 1
        data = fetch(urls[0])
        if data[:4] != b"wOF2" or not 5_000 < len(data) < 400_000:
            print(f"{fam}: woff2 가 아니거나 크기가 이상해요({len(data)}B)")
            return 1
        (FONT_DIR / name).write_bytes(data)
        print(f"{name}: {len(data) / 1024:.1f}KB")
    CHARS_FILE.write_text("".join(sorted(chars)) + "\n", encoding="utf-8")
    hangul = sum(1 for c in chars if "가" <= c <= "힣")
    print(f"글자 {len(chars)}개(한글 {hangul}) → {CHARS_FILE.relative_to(ROOT)}")
    return 0


def check() -> int:
    have = set(CHARS_FILE.read_text(encoding="utf-8").rstrip("\n")) if CHARS_FILE.exists() else set()
    missing = sorted(collect(include_data=False) - have)
    absent = [n for n in FAMILIES.values() if not (FONT_DIR / n).exists()]
    if missing or absent:
        if missing:
            print(f"글꼴 부분집합에 없는 글자 {len(missing)}개: {''.join(missing)[:80]}")
        if absent:
            print(f"글꼴 파일이 없어요: {', '.join(absent)}")
        print("python scripts/build_fonts.py 를 돌려 주세요")
        return 1
    print("글꼴 부분집합이 저장소의 글자를 모두 담고 있어요")
    return 0


def main(argv: list[str]) -> int:
    if "--check" in argv:
        return check()
    return build(collect(include_data=True))


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
