#!/usr/bin/env python3
"""
fetch-pricing.py - pull LIVE deepseek pricing from OpenRouter at the start of
every run, so cost is computed from today's numbers, not a hardcoded guess.

Reads the model id from tasks.json, GETs https://openrouter.ai/api/v1/models,
and writes results/pricing.json with per-token USD prices (prompt, completion,
cache-read, cache-write). aggregate.py uses these to compute a uniform cost +
cache-hit rate for every harness - not each CLI's own (often absent) cost field.
"""

import json
import sys
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
MODELS_URL = "https://openrouter.ai/api/v1/models"


def as_float(value):
    try:
        return float(value) if value is not None else None
    except (TypeError, ValueError):
        return None


def main() -> int:
    model = json.loads((HERE / "tasks.json").read_text())["model"]["openrouterId"]
    req = urllib.request.Request(MODELS_URL, headers={"User-Agent": "jardopi-bench"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = json.load(resp)
    except (urllib.error.URLError, TimeoutError) as e:
        print(f"pricing fetch failed ({e}); cost columns will be '-'", file=sys.stderr)
        return 1

    entry = next((m for m in data.get("data", []) if m.get("id") == model), None)
    if entry is None:
        print(f"model {model!r} not found in OpenRouter /models", file=sys.stderr)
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
        "source": MODELS_URL,
    }
    (HERE / "results").mkdir(exist_ok=True)
    (HERE / "results" / "pricing.json").write_text(json.dumps(out, indent=2))
    print(f"pricing: {json.dumps(out)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
