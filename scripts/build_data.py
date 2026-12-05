"""GitHub Pages 사이트에 올릴 가격 데이터를 만든다.

tickers.json에 적힌 종목을 야후 파이낸스에서 받아 site/data/에 JSON으로 저장한다.
GitHub Actions가 매일 실행하며, 직접 실행해도 된다:

    python scripts/build_data.py
"""

from __future__ import annotations

import json
import os
import re
import shutil
import sys
import time
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import data  # noqa: E402
from scripts import share_cards  # noqa: E402

SITE_URL = os.environ.get("SITE_URL") or "https://pcw7.github.io/mdd-analyzer/"
TICKERS_FILE = ROOT / "tickers.json"
OUT_DIR = ROOT / "site" / "data"
RETRIES = 3  # 야후가 잠시 막으면(429) 몇 초 뒤 다시 시도한다: 5초 → 10초 → 20초
STALE_PREFIX = "야후에서 받지 못해"  # 지난 배포 데이터를 유지한 종목의 경고 문장 머리. 알림은 새 문장만 보내므로 하루 한 번만 간다


def custom_levels(raw):
    """tickers.json 의 levels(숫자 3개, %)를 음수 목록으로 정리한다. 모양이 틀리면 None."""
    if not isinstance(raw, list) or len(raw) != 3:
        return None
    try:
        vals = [-abs(float(v)) for v in raw]
    except (TypeError, ValueError):
        return None
    return vals if all(-99 <= v < 0 for v in vals) else None


def file_name(symbol: str) -> str:
    """야후 코드를 파일 이름으로 쓸 수 있게 바꾼다. 예: ^KS11 → idx-KS11, GC=F → GC_F

    GitHub Pages는 밑줄(_)로 시작하는 파일을 무시할 수 있어서 지수(^)는 idx-로 바꾼다.
    """
    return re.sub(r"[^A-Za-z0-9.-]", "_", symbol.replace("^", "idx-")) + ".json"


def write_json(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")


def with_retry(fn, label: str, sleep=time.sleep):
    """일시적인 네트워크 오류는 몇 번 더 시도한다. 없는 종목(NotFound)은 바로 넘긴다."""
    for attempt in range(RETRIES + 1):
        try:
            return fn()
        except data.NotFound:
            raise
        except Exception as exc:
            if attempt == RETRIES:
                raise
            print(f"  {label}: {exc} → {attempt + 1}번째 재시도")
            sleep(5 * 2**attempt)


def fetch_live(rel: str, timeout: float = 15.0):
    """라이브 사이트의 data/<rel> 을 받아 bytes 로 돌려준다. 못 받으면 None (빌드는 계속한다)."""
    url = SITE_URL.rstrip("/") + "/data/" + rel
    try:
        req = urllib.request.Request(url, headers={"cache-control": "no-cache", "user-agent": "mdd-analyzer-build"})
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return res.read()
    except Exception as exc:
        print(f"  라이브 {rel} 받기 실패: {exc}")
        return None


def _recover(code: str, item: dict, why: str, out_dir: Path, live, cache: dict):
    """야후에서 못 받은 종목은 라이브 사이트의 지난 배포 JSON 을 그대로 가져와 유지한다.

    index 항목에 stale_since(처음 못 받은 날의 배포 날짜)와 경고 문장을 넣어 화면과 알림이 알 수 있게 한다.
    live 가 없거나(테스트·첫 배포) 지난 배포에 그 종목이 없으면 None → 실패로 남긴다.
    """
    if live is None:
        return None
    if "index" not in cache:  # 라이브 index 는 한 번만 받는다 (못 받았으면 None 을 기억해 되묻지 않는다)
        blob = live("index.json")
        try:
            cache["index"] = json.loads(blob) if blob else None
        except ValueError:
            cache["index"] = None
    index = cache["index"]
    if not index:
        return None
    prev = next((t for t in index.get("tickers", []) if t.get("code") == code), None)
    if not prev or not prev.get("file"):
        return None
    blob = live(prev["file"])
    if not blob:
        return None
    try:
        json.loads(blob)  # 깨진 파일은 쓰지 않는다
    except ValueError:
        return None
    path = out_dir / prev["file"]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(blob)
    since = str(prev.get("stale_since") or index.get("generated_at") or "")[:10]
    reason = re.sub(r"\s+", " ", why).strip()[:60]
    entry = dict(prev)
    entry.update(
        {
            "label": item.get("label") or None,  # 이름·기준은 지금 tickers.json 을 따른다
            "levels": custom_levels(item.get("levels")),
            "stale_since": since,
            "warnings": [w for w in prev.get("warnings") or [] if not w.startswith(STALE_PREFIX)]
            + [f"{STALE_PREFIX} {since} 배포 데이터를 유지했어요 ({reason})"],
        }
    )
    return entry


def build(tickers: list[dict], out_dir: Path = OUT_DIR, sleep=time.sleep, live=None) -> dict:
    """종목 데이터를 받아 out_dir에 쓴다. 돌려주는 값: {"ok": 저장 수, "failures": [(코드, 이유), ...], "kept": [코드, ...]}

    새 파일은 임시 폴더에 만들고 끝에 한 번에 바꿔 넣는다. 중간에 멈춰도 지난번 데이터가 남아 있게.
    live(rel) 가 있으면 못 받은 종목은 지난 배포의 JSON 을 그 함수로 받아 유지한다(kept). 없으면 실패로 남긴다.
    """
    tmp_dir = out_dir.with_name(out_dir.name + ".tmp")
    if tmp_dir.exists():
        shutil.rmtree(tmp_dir)
    tmp_dir.mkdir(parents=True)
    result = _build_into(tickers, tmp_dir, sleep, live)
    if result["ok"]:
        if out_dir.exists():
            shutil.rmtree(out_dir)
        tmp_dir.rename(out_dir)
        try:  # 공유 페이지(OG)는 덤이라 실패해도 빌드는 멈추지 않는다
            index = json.loads((out_dir / "index.json").read_text(encoding="utf-8"))
            n = share_cards.write_share_pages(index, out_dir.parent, SITE_URL, data_dir=out_dir)
            print(f"공유 페이지 {n}개 → {out_dir.parent / 's'}")
        except Exception as exc:
            print(f"⚠ 공유 페이지 만들기 실패(무시): {exc}")
    else:
        shutil.rmtree(tmp_dir)
    return result


def _build_into(tickers: list[dict], out_dir: Path, sleep, live=None) -> dict:

    entries: list[dict] = []
    failures: list[tuple[str, str]] = []
    kept: list[str] = []
    currencies: set[str] = set()
    seen: set[str] = set()
    cache: dict = {}

    for item in tickers:
        code = str(item["code"]).strip()
        try:
            symbol, df, meta = with_retry(lambda: data.load(code), code, sleep)
            if symbol in seen:
                continue
            seen.add(symbol)
            # 받은 뒤의 가공도 같은 try 안에서 한다. 한 종목의 이상한 데이터가 전체 빌드를 멈추지 않게.
            p = data.payload(symbol, df, meta)
            name = file_name(symbol)
            write_json(out_dir / name, p)
            last_close = p["close"][-1]
            warnings = data.quality_warnings(p["d"], p["close"], p["type"])
            for w in warnings:
                print(f"⚠ {code}: {w}")
        except Exception as exc:
            entry = _recover(code, item, str(exc), out_dir, live, cache)
            if entry is None:
                failures.append((code, str(exc)))
                print(f"✗ {code}: {exc}")
                continue
            seen.add(entry.get("symbol"))
            entries.append(entry)
            kept.append(code)
            if entry.get("currency") and entry["currency"] != "KRW":
                currencies.add(entry["currency"])
            print(f"↺ {code}: {exc} → {entry['stale_since']} 배포 데이터를 유지")
            continue
        entries.append(
            {
                "code": code,
                "label": item.get("label") or None,  # 없으면 화면에서 코드를 보여준다
                # 종목별 기준1·2·3 기본값(%). 화면의 기본값과 알림이 같이 쓴다. 없거나 모양이 틀리면 None
                "levels": custom_levels(item.get("levels")),
                "symbol": symbol,
                "name": p["name"],
                "type": p["type"],
                "currency": p["currency"],
                "file": name,
                "first": p["d"][0],
                "last": p["d"][-1],
                # 종목 목록에 보여줄 요약: 전체 기간 최고가 대비 현재 하락률
                "last_close": last_close,
                "dd": round(last_close / max(p["close"]) - 1, 6),
                # 사이드바 스파크라인: 최근 1년의 '고점 대비 하락률' 52점
                "spark": data.spark_points(p["d"], p["close"]),
                # 최근 데이터의 빠진 날·급변 경고 (없으면 빈 목록). 알림 스크립트가 새 경고만 골라 보낸다
                "warnings": warnings,
            }
        )
        if p["currency"] and p["currency"] != "KRW":
            currencies.add(p["currency"])
        # 마지막 날짜를 로그에 남긴다: 국내 종목의 당일 종가가 아침 실행에 들어오는지 재 보기 위해 (ROADMAP_2 5단계 "국내 당일 종가")
        last_day = (date(1970, 1, 1) + timedelta(days=int(p["d"][-1]))).isoformat()
        print(f"✓ {code} → {symbol} ({len(p['d'])}일, 마지막 {last_day})")

    fx_files: dict[str, str] = {}
    for currency in sorted(currencies):
        try:
            series = with_retry(lambda: data.load_fx(currency), f"{currency}/KRW", sleep)
        except Exception as exc:
            series = None
            print(f"✗ {currency}/KRW 환율: {exc}")
        if series is None:
            failures.append((f"{currency}/KRW", "환율을 찾지 못했어요"))
            continue
        rel = f"fx/{currency}.json"
        write_json(out_dir / rel, data.fx_payload(currency, series))
        fx_files[currency] = rel
        print(f"✓ {currency}/KRW 환율")

    write_json(
        out_dir / "index.json",
        {
            "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "source": "Yahoo Finance (yfinance)",
            "tickers": entries,
            "fx": fx_files,
        },
    )
    return {"ok": len(entries), "failures": failures, "kept": kept}


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    tickers = json.loads(TICKERS_FILE.read_text(encoding="utf-8"))
    result = build(tickers, live=fetch_live)
    print(f"\n완료: {result['ok']}개 종목 저장 → {OUT_DIR}")
    kept = result.get("kept") or []
    if kept:
        print(f"지난 배포 데이터 유지 {len(kept)}건: " + ", ".join(kept))
    if result["failures"]:
        # 지난 배포에서도 가져올 수 없는 종목(새 종목, 라이브 사이트 없음)이 실패하면 1을 돌려준다. 배포 워크플로는 여기서 멈추고
        # 이전 사이트를 그대로 둔 채 notify-failure job 이 텔레그램으로 알린다. (일부만 빠진 사이트보다 하루 늦은 사이트가 낫다.)
        print(f"실패 {len(result['failures'])}건: " + ", ".join(f"{code} ({why})" for code, why in result["failures"]))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
