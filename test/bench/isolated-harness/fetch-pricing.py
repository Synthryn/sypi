#!/usr/bin/env python3
"""
fetch-pricing.py - pull LIVE deepseek pricing from OpenRouter at the start of
every run, so cost is computed from today's numbers, not a hardcoded guess.

Reads the model id from tasks.json, GETs the single-model endpoint
https://openrouter.ai/api/v1/model/<id> (returns {"data": {..., "pricing": ...}}),
and writes results/pricing.json with per-token USD prices. aggregate.py uses
these to compute a uniform cost + cache-hit rate for every harness.

HARD FAIL: if the fetch fails or prompt/completion pricing is missing, this
exits non-zero so run-all.sh aborts the whole run. Cost is required - we never
proceed to spend credits producing a report with no cost.
"""

import json
import sys
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent


def as_float(value):
    try:
        return float(value) if value is not None else None
    except (TypeError, ValueError):
        return None


def main() -> int:
    model = json.loads((HERE / "tasks.json").read_text())["model"]["openrouterId"]
    url = f"https://openrouter.ai/api/v1/model/{model}"
    req = urllib.request.Request(url, headers={"User-Agent": "jardopi-bench"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = json.load(resp)
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as e:
        print(f"pricing fetch failed ({e})", file=sys.stderr)
        return 1

    entry = data.get("data")
    if not isinstance(entry, dict):
        print(f"no model data for {model!r} at {url}", file=sys.stderr)
        return 1

    p = entry.get("pricing") or {}
    out = {
        "model": model,
        "name": entry.get("name"),
        "prompt": as_float(p.get("prompt")),                 # uncached input, $/token
        "completion": as_float(p.get("completion")),         # output, $/token
        "cacheRead": as_float(p.get("input_cache_read")),    # cache hit, $/token
        "cacheWrite": as_float(p.get("input_cache_write")),  # cache write, $/token (may be absent)
        "request": as_float(p.get("request")),
        "contextLength": entry.get("context_length"),
        "source": url,
    }
    if out["prompt"] is None or out["completion"] is None:
        print(f"pricing missing prompt/completion for {model!r} - cannot compute cost", file=sys.stderr)
        return 1

    (HERE / "results").mkdir(exist_ok=True)
    (HERE / "results" / "pricing.json").write_text(json.dumps(out, indent=2))
    print(f"pricing: {json.dumps(out)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
