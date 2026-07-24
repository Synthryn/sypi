#!/usr/bin/env python3
"""
doctor-summary.py - fold the per-harness results/<id>/doctor.json (written by
`bench.py --doctor`, driven by `run-all.sh -c`) into one matrix, and surface the
signal we're hunting: what state/wchan every harness settles into when it's
"open and waiting". If they share one (e.g. all block in ep_poll / n_tty_read),
that's a universal, CPU-threshold-free ready detector.
"""

import json
from pathlib import Path

HERE = Path(__file__).resolve().parent


def main() -> None:
    rows = []
    for f in sorted((HERE / "results").glob("*/doctor.json")):
        try:
            d = json.loads(f.read_text())
        except json.JSONDecodeError:
            continue
        o = d.get("open", {})
        q = d.get("query", {})
        tr = o.get("trace", [])
        settled = tr[-4:]  # last samples = the settled region
        wch, st = set(), set()
        for s in settled:
            wch |= set(s.get("wchans", []))
            st |= set(s.get("states", []))
        rows.append({
            "h": d.get("harness", "?"),
            "openMs": o.get("openMs"),
            "ok": q.get("ok"),
            "qMs": q.get("totalMs"),
            "src": q.get("usageSource", "-"),
            "tok": q.get("tokens"),
            "st": ",".join(sorted(st)) or "-",
            "wch": ",".join(sorted(wch)) or "-",
        })

    if not rows:
        print("no results/*/doctor.json - run ./run-all.sh -c first")
        return

    w = max(len(r["h"]) for r in rows)
    print(f"{'harness':{w}}  {'openMs':>7} {'query':>5} {'qMs':>6} {'src':>6} {'tok':>6}  settled state | wchan")
    for r in rows:
        print(f"{r['h']:{w}}  {str(r['openMs']):>7} {('OK' if r['ok'] else 'FAIL'):>5} "
              f"{str(r['qMs']):>6} {str(r['src']):>6} {str(r['tok']):>6}  {r['st']} | {r['wch']}")
    print("\nsrc=proxy means token/cost came from the capture proxy (uniform, exact); "
          "src=cli means the harness bypassed the proxy (fell back to its self-report).")

    # Intersect the settled wchans across every harness that produced a trace.
    common = None
    for r in rows:
        s = set(r["wch"].split(","))
        common = s if common is None else (common & s)
    print()
    print(f"wchan common to ALL harnesses' settled region: {sorted(common) if common else 'none'}")
    print("(if there's a shared blocking syscall, that - not a CPU threshold - is the "
          "universal ready signal.)")


if __name__ == "__main__":
    main()
