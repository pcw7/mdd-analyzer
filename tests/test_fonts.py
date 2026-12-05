"""글꼴 부분집합(site/fonts/*-sub.woff2 · subset-chars.txt)이 저장소의 글자를 모두 담는지(scripts/build_fonts.py --check). UI 글자를 바꾸고 생성기를 안 돌리면 여기서 걸린다."""
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_font_subset_covers_repo_strings():
    r = subprocess.run([sys.executable, str(ROOT / "scripts" / "build_fonts.py"), "--check"], capture_output=True, encoding="utf-8")
    assert r.returncode == 0, r.stdout + r.stderr
