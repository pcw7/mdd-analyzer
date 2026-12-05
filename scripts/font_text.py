"""Google Fonts 요청의 text= 글자 목록 — 사이트가 실제 쓰는 글자만 담은 글꼴을 받는다(3차 폰 성능).

Noto Sans KR 전체를 요청하면 Google 이 한글을 100여 조각(unicode-range @font-face 129개)으로 나눠 주는데, 이 사이트 글자에 걸리는
조각만 14개 · 246KB 였고 조각이 도착할 때마다 화면이 다시 레이아웃됐다. text= 로 글자를 지정하면 굵기 가변 글꼴 한 파일
(Noto Sans KR 약 61KB, Geist 약 21KB)로 온다.

쓰임:
  python scripts/font_text.py          # site/index.html 의 글꼴 CSS 주소(text=)를 다시 쓴다 — UI 글자·종목 라벨이 바뀌면 다시 돌린다
  python scripts/font_text.py --check  # 저장소의 글자가 모두 index.html 의 text= 에 있는지(pytest 가 부른다)

글자 출처: site/index.html 본문(주석 제외), site/app.js · format.js · mdd.js 의 코드(주석 제외 — 한글은 문자열에만 있다), tickers.json 의
문자열, 있으면 site/data/index.json 의 종목 이름, 인쇄 가능한 ASCII 전부. 부분집합에 없는 글자(새 종목 이름의 드문 음절 등)는
시스템 글꼴로 그려진다. --check 는 데이터 없이 저장소 소스만 본다(CI 는 데이터를 만들기 전에 테스트한다).
"""
from __future__ import annotations

import json
import re
import sys
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
INDEX = ROOT / "site" / "index.html"
JS = [ROOT / "site" / "app.js", ROOT / "site" / "format.js", ROOT / "site" / "mdd.js"]
FAMILIES = "family=Geist:wght@400..700&family=Noto+Sans+KR:wght@400..700&display=swap"
URL_RE = re.compile(r"(https://fonts\.googleapis\.com/css2\?)[^\"]*")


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
    html = URL_RE.sub("", html)  # 이미 들어 있는 text= 주소는 글자 출처가 아니다
    text = html + "".join(strip_js_comments(p.read_text(encoding="utf-8")) for p in JS)
    text += _strings(json.loads((ROOT / "tickers.json").read_text(encoding="utf-8")))
    data = ROOT / "site" / "data" / "index.json"
    if include_data and data.exists():
        text += "".join((t.get("name") or "") + (t.get("label") or "") for t in json.loads(data.read_text(encoding="utf-8")).get("tickers", []))
    chars = {c for c in text if ord(c) >= 0x20 and c != "\x7f" and not c.isspace()}
    chars |= {chr(c) for c in range(0x21, 0x7F)}
    return chars


def build_url(chars: set[str]) -> str:
    return f"https://fonts.googleapis.com/css2?{FAMILIES}&text={urllib.parse.quote(''.join(sorted(chars)), safe='')}"


def current_text() -> set[str]:
    m = URL_RE.search(INDEX.read_text(encoding="utf-8"))
    if not m:
        return set()
    q = urllib.parse.parse_qs(urllib.parse.urlsplit(m.group(0)).query)
    return set((q.get("text") or [""])[0])


def main(argv: list[str]) -> int:
    if "--check" in argv:
        missing = sorted(collect(include_data=False) - current_text())
        if missing:
            print(f"index.html 의 글꼴 text= 에 없는 글자 {len(missing)}개: {''.join(missing)[:80]} — python scripts/font_text.py 를 돌려 주세요")
            return 1
        print("글꼴 text= 가 저장소의 글자를 모두 담고 있어요")
        return 0
    chars = collect(include_data=True)
    url = build_url(chars)
    html = INDEX.read_text(encoding="utf-8")
    new, n = URL_RE.subn(url, html)
    if n == 0:
        print("index.html 에 fonts.googleapis.com/css2 주소가 없어요")
        return 1
    INDEX.write_text(new, encoding="utf-8", newline="")
    hangul = sum(1 for c in chars if "\uac00" <= c <= "\ud7a3")
    print(f"글자 {len(chars)}개(한글 {hangul}) · 주소 {len(url)}자 · 바꾼 곳 {n}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
