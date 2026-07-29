#!/usr/bin/env python3
"""
aggregate.py - fold the N cold-run files under results/<harness>/run-*.json into
one report: per (harness x metric) median, p95, and stddev, plus accuracy rate.
Absent numbers stay "-" (never invented). Writes results/report.md and prints it.
"""

import hashlib
import json
import os
import statistics as stats
from pathlib import Path

HERE = Path(__file__).resolve().parent
# Overridable for the same reason as bench.py's BENCH_WORK_DIR: the staleness
# gate below is logic worth failing in seconds, and selftest.py can only
# exercise it against a throwaway results dir.
RESULTS = Path(os.environ.get("BENCH_RESULTS_DIR", str(HERE / "results")))


def harness_rev(entry):
    """Fingerprint of one roster entry; bench.py stamps it into every run it
    writes (see the mirrored copy there - it cannot be imported off-image).
    A run folds into the report only while its recorded fingerprint matches
    the current entry, so redefining a harness invalidates its old numbers
    instead of silently carrying them forward."""
    return hashlib.sha256(json.dumps(entry, sort_keys=True).encode()).hexdigest()[:12]


def load_roster():
    try:
        data = json.loads((HERE / "harnesses.json").read_text())
    except (OSError, json.JSONDecodeError):
        return {}
    return {h["id"]: harness_rev(h) for h in data.get("harnesses", [])}


def pct(values, p):
    if not values:
        return None
    s = sorted(values)
    k = (len(s) - 1) * p
    lo = int(k)
    hi = min(lo + 1, len(s) - 1)
    return s[lo] + (s[hi] - s[lo]) * (k - lo)


def summ(values):
    vals = [v for v in values if isinstance(v, (int, float))]
    if not vals:
        return {"median": None, "p95": None, "sd": None, "n": 0}
    # 6 dp so sub-cent DeepSeek costs survive; ms/token values just carry a .0.
    return {
        "median": round(stats.median(vals), 6),
        "p95": round(pct(vals, 0.95), 6),
        "sd": round(stats.pstdev(vals), 6) if len(vals) > 1 else 0.0,
        "n": len(vals),
    }


def load(harness_dir):
    runs = []
    for f in sorted(harness_dir.glob("run-*.json")):
        try:
            runs.append(json.loads(f.read_text()))
        except json.JSONDecodeError:
            pass
    return runs


def num(x):
    """Format a number without scientific notation (0.000042, not 4.2e-05)."""
    if isinstance(x, bool) or isinstance(x, int):
        return str(x)
    if isinstance(x, float):
        if x == int(x):
            return str(int(x))
        s = f"{x:.10f}".rstrip("0").rstrip(".")
        return s if s else "0"
    return str(x)


def cell(s):
    if s["median"] is None:
        return "-"
    return f"{num(s['median'])} (p95 {num(s['p95'])}, sd {num(s['sd'])}, n{s['n']})"


def load_pricing():
    p = RESULTS / "pricing.json"
    if not p.exists():
        return None
    try:
        return json.loads(p.read_text())
    except json.JSONDecodeError:
        return None


def task_cost(t, pr):
    """Cost of one task run from live pricing: uncached + cache-read + output."""
    if pr is None:
        return None
    inp, out = t.get("inputTokens"), t.get("outputTokens")
    prompt, completion = pr.get("prompt"), pr.get("completion")
    if not isinstance(inp, (int, float)) or not isinstance(out, (int, float)):
        return None
    if prompt is None or completion is None:
        return None
    cached = t.get("cachedTokens") or 0
    cache_price = pr.get("cacheRead") if pr.get("cacheRead") is not None else prompt
    uncached = max(inp - cached, 0)
    return uncached * prompt + cached * cache_price + out * completion


def main():
    if not RESULTS.exists():
        print("no results/ dir - run ./run-all.sh first")
        return
    # Fold only runs recorded under the CURRENT definition of their harness.
    # Anything else is reported as stale, never averaged in: a redefined row
    # (e.g. sypi moving from a published-host install to a from-source build)
    # measures a different product, and mixing the two would publish a number
    # about nothing.
    roster = load_roster()
    per_harness = {}
    stale = []
    for d in sorted(d for d in RESULTS.iterdir() if d.is_dir()):
        runs = load(d)
        rev = roster.get(d.name)
        if rev is None:
            stale.append(f"`results/{d.name}`: no harness with this id in the current roster - ignored")
            continue
        kept = [r for r in runs if r.get("harnessRev") == rev]
        if len(kept) < len(runs):
            stale.append(
                f"`results/{d.name}`: {len(runs) - len(kept)} of {len(runs)} runs were recorded "
                f"under a different definition of this harness - excluded; re-run `./run-all.sh {d.name}`")
        if kept:
            per_harness[d.name] = kept
    lines = []
    lines.append("# isolated-harness benchmark report\n")
    lines.append("Model: deepseek/deepseek-v4-flash (via OpenRouter), same for every harness. "
                 "Each container: identical --cpus/--memory. Every row is N cold runs; "
                 "cell = median (p95, stddev, sample size). `-` = the CLI didn't surface it.\n")
    lines.append("`usage src` says where a row's token counts came from. `proxy` = the shared "
                 "capture proxy, the only source that measures every harness the same way. "
                 "A `!` means some or all of the numbers are the CLI's own self-report because "
                 "that harness reached the provider directly - treat its token, cost and cache "
                 "columns as not comparable with the rest until its routing is fixed.\n")

    if stale:
        lines.append("\n## Stale results (excluded)\n")
        lines.append("These result files no longer match the harness definitions in "
                     "harnesses.json and are NOT folded into any table below.\n")
        for note in stale:
            lines.append(f"- {note}")
        lines.append("")

    # ---- launch weight -----------------------------------------------------
    lines.append("\n## App launch (type the CLI, it opens)\n")
    lines.append("Readiness uses ONE signal for every harness (fair, same ruler): CPU going idle "
                 "(the app stops working and waits) - no per-harness banner/regex. `boot CPU (s)` "
                 "is user+sys CPU to reach ready (what `time <cli>` shows), throttle-independent, "
                 "unlike wall-clock `cold open` which inflates under the --cpus cap.\n")
    lines.append("| harness | verified | usage src | cold open (ms) | boot CPU (s) | warm open (ms) | TUI RSS (MB) | disk (MB) | reliability |")
    lines.append("|---|---|---|---|---|---|---|---|---|")
    for name, runs in per_harness.items():
        label = runs[0]["label"]
        verified = "yes" if runs[0].get("verified") else "prov"
        cold = summ([r["open"]["coldMs"] for r in runs])
        boot_cpu = summ([r["open"].get("cpuS") for r in runs])
        warm = summ([r["open"]["warmMs"] for r in runs])
        rss = summ([r["open"]["rssMb"] for r in runs])
        # disk footprint (image size, MB), written by run-all.sh
        disk = "-"
        img = RESULTS / name / "image.json"
        if img.exists():
            try:
                b = json.loads(img.read_text()).get("imageBytes")
                if isinstance(b, (int, float)) and b > 0:
                    disk = str(round(b / (1024 * 1024)))
            except json.JSONDecodeError:
                pass
        # Where this harness's token numbers came from. The capture proxy is the
        # only source that is identical across harnesses; a harness that reached
        # the provider directly falls back to its own self-report, whose numbers
        # do not mean the same thing (aider once showed ~600 input tokens against
        # everyone else's 20k-150k). Mark it rather than print it as comparable.
        srcs = {t.get("usageSource") for r in runs for t in r["tasks"]}
        if srcs == {"proxy"}:
            usage_src = "proxy"
        elif "proxy" in srcs:
            usage_src = "mixed !"
        else:
            usage_src = "cli !"
        # reliability: task-invocations that exited ok, across all runs
        oks = [t["ok"] for r in runs for t in r["tasks"]]
        rel = f"{sum(1 for o in oks if o)}/{len(oks)}" if oks else "-"
        n_to = sum(1 for r in runs for t in r["tasks"] if t.get("timedOut"))
        if n_to:
            rel += f" ({n_to} timeout)"
        lines.append(f"| {label} | {verified} | {usage_src} | {cell(cold)} | {cell(boot_cpu)} | {cell(warm)} | {cell(rss)} | {disk} | {rel} |")

    # ---- per-task query metrics -------------------------------------------
    task_ids = []
    for runs in per_harness.values():
        for t in runs[0]["tasks"]:
            if t["id"] not in task_ids:
                task_ids.append(t["id"])

    for metric, key, unit in [
        ("Time to first output (first byte the CLI prints)", "ttftMs", "ms"),
        ("Total response time", "totalMs", "ms"),
        ("Output speed (output tokens / total response time)", "tokPerSec", "tok/s"),
        ("Context sent (input tokens = how much each harness stuffs the model)", "inputTokens", "tok"),
        ("Total tokens", "tokens", "tok"),
        ("Cache-read tokens (hits)", "cachedTokens", "tok"),
        ("Peak query RAM", "peakRssMb", "MB"),
    ]:
        lines.append(f"\n## {metric} ({unit})\n")
        header = "| harness | " + " | ".join(task_ids) + " |"
        lines.append(header)
        lines.append("|" + "---|" * (len(task_ids) + 1))
        for name, runs in per_harness.items():
            label = runs[0]["label"]
            cells = []
            for tid in task_ids:
                vals = [next((t[key] for t in r["tasks"] if t["id"] == tid), None) for r in runs]
                cells.append(cell(summ(vals)))
            lines.append(f"| {label} | " + " | ".join(cells) + " |")

    # ---- cost computed from live OpenRouter pricing ------------------------
    pr = load_pricing()
    if pr:
        note = (f"live OpenRouter pricing for {pr.get('model')}: prompt "
                f"${num(pr.get('prompt'))}/tok, completion ${num(pr.get('completion'))}/tok, "
                f"cache-read ${num(pr.get('cacheRead'))}/tok")
    else:
        note = "no results/pricing.json - run fetch-pricing.py (or ./run-all.sh); costs show '-'"
    lines.append(f"\n## Cost per task ($, computed - {note})\n")
    lines.append("| harness | " + " | ".join(task_ids) + " |")
    lines.append("|" + "---|" * (len(task_ids) + 1))
    for name, runs in per_harness.items():
        label = runs[0]["label"]
        cells = []
        for tid in task_ids:
            vals = [task_cost(next((t for t in r["tasks"] if t["id"] == tid), {}), pr) for r in runs]
            cells.append(cell(summ(vals)))
        lines.append(f"| {label} | " + " | ".join(cells) + " |")

    # ---- cache hit rate ----------------------------------------------------
    lines.append("\n## Cache hit rate (cache-read / input tokens, %)\n")
    lines.append("| harness | " + " | ".join(task_ids) + " |")
    lines.append("|" + "---|" * (len(task_ids) + 1))
    for name, runs in per_harness.items():
        label = runs[0]["label"]
        cells = []
        for tid in task_ids:
            rates = []
            for r in runs:
                t = next((t for t in r["tasks"] if t["id"] == tid), None)
                if t and isinstance(t.get("inputTokens"), (int, float)) and t["inputTokens"] > 0:
                    rates.append(100.0 * (t.get("cachedTokens") or 0) / t["inputTokens"])
            cells.append(cell(summ(rates)))
        lines.append(f"| {label} | " + " | ".join(cells) + " |")

    # ---- accuracy ----------------------------------------------------------
    graded = [t for t in task_ids if t != "warmup"]
    lines.append("\n## Accuracy (correct answers / graded runs)\n")
    lines.append("| harness | " + " | ".join(graded) + " |")
    lines.append("|" + "---|" * (len(graded) + 1))
    for name, runs in per_harness.items():
        label = runs[0]["label"]
        cells = []
        for tid in graded:
            flags = [next((t["correct"] for t in r["tasks"] if t["id"] == tid), None) for r in runs]
            graded_flags = [f for f in flags if f is not None]
            if not graded_flags:
                cells.append("-")
            else:
                cells.append(f"{sum(1 for f in graded_flags if f)}/{len(graded_flags)}")
        lines.append(f"| {label} | " + " | ".join(cells) + " |")

    report = "\n".join(lines) + "\n"
    (RESULTS / "report.md").write_text(report)
    print(report)
    print(f"(written to {RESULTS / 'report.md'})")


if __name__ == "__main__":
    main()
