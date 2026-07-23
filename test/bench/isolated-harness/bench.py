#!/usr/bin/env python3
"""
bench.py - in-container benchmark runner for ONE agent CLI.

Fully driven by an entry in harnesses.json (selected by $HARNESS_ID). Measures,
for a single cold container run:

  * open.coldMs  - spawn the interactive TUI, time until it is ready for input
                   ("type `claude`, it opens"). Real pty via pexpect, because
                   these TUIs render differently (or refuse) without a tty.
  * open.warmMs  - a second spawn in the same (now warm) container, for contrast.
  * open.rssMb   - resident memory of the TUI process tree right after ready
                   (the "heaviness" of just launching).
  * per task: ttftMs (time to first streamed token), totalMs, tokPerSec,
              tokens, outputTokens, cost (from the CLI's own usage output),
              correct (answer contains the task's factual anchor), ok/exitCode.

Writes /out/run-<repeat>.json. run-all.sh spins N cold containers; aggregate.py
turns the N files into median/p95/stddev. Every absent number is null, never a
fabricated 0.

Deps (baked into the shared base image): pexpect, psutil.
"""

import argparse
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

import pexpect
import psutil

HERE = Path(__file__).resolve().parent
OPEN_TIMEOUT_S = 60
TASK_TIMEOUT_S = 180
PROXY_TIMEOUT_S = 40
POLL_S = 0.15  # open-probe poll interval
IDLE_WINDOW_S = 0.8  # CPU must stay idle this long to count as "booted + waiting"
IDLE_CPU_FRAC = 0.05  # < 5% of one core = idle (a blinking cursor is ~0)


def log(msg: str) -> None:
    print(f"[bench] {msg}", flush=True)


def expand(value: str) -> str:
    """Substitute ${VAR} from the environment (used in env values and argv)."""
    return re.sub(r"\$\{(\w+)\}", lambda m: os.environ.get(m.group(1), ""), value)


def build_env(entry: dict) -> dict:
    env = dict(os.environ)
    env["TERM"] = "xterm-256color"
    for key, val in (entry.get("env") or {}).items():
        env[key] = expand(str(val))
    return env


def dotget(obj, path: str):
    """Resolve a dotted path against nested dicts; None if any hop is missing."""
    cur = obj
    for part in path.split("."):
        if not isinstance(cur, dict) or part not in cur:
            return None
        cur = cur[part]
    return cur


def clone_repo(tasks: dict) -> Path:
    repo = Path("/work/repo")
    url = tasks["targetRepo"]["url"]
    ref = tasks["targetRepo"]["ref"]
    log(f"cloning {url} @ {ref}")
    subprocess.run(
        ["git", "clone", "--quiet", "--depth", "1", "--branch", ref, url, str(repo)],
        check=True,
    )
    return repo


def start_proxy(entry: dict, env: dict):
    """Claude Code path: bring up the LiteLLM Anthropic->OpenRouter proxy."""
    cmd = entry.get("startProxy")
    if not cmd:
        return None
    log("starting translation proxy")
    logf = open("/work/proxy.log", "w")
    proc = subprocess.Popen(expand(cmd).split(), stdout=logf, stderr=subprocess.STDOUT, env=env)
    deadline = time.monotonic() + PROXY_TIMEOUT_S
    while time.monotonic() < deadline:
        try:
            r = subprocess.run(
                ["curl", "-fsS", "http://localhost:4000/health/liveliness"],
                capture_output=True,
                timeout=3,
            )
            if r.returncode == 0:
                log("proxy healthy")
                return proc
        except subprocess.SubprocessError:
            pass
        time.sleep(1)
    log("WARNING: proxy never became healthy (see /work/proxy.log)")
    return proc


def cpu_s(pid: int) -> float | None:
    """
    User+system CPU seconds burned by a process tree - the throttle-independent
    'startup work' number, matching `time <cli>` (user+sys). Unlike wall-clock,
    this doesn't inflate under a --cpus cap or idle waiting.
    """
    try:
        proc = psutil.Process(pid)
        t = proc.cpu_times()
        total = t.user + t.system
        for child in proc.children(recursive=True):
            try:
                ct = child.cpu_times()
                total += ct.user + ct.system
            except psutil.Error:
                pass
        return round(total, 3)
    except psutil.Error:
        return None


def rss_mb(pid: int) -> float | None:
    """Resident memory of a process tree, in MB (the TUI's launch footprint)."""
    try:
        proc = psutil.Process(pid)
        total = proc.memory_info().rss
        for child in proc.children(recursive=True):
            try:
                total += child.memory_info().rss
            except psutil.Error:
                pass
        return round(total / (1024 * 1024), 1)
    except psutil.Error:
        return None


def time_open(entry: dict, env: dict, cwd: Path):
    """
    Spawn the interactive TUI and time spawn -> ready with ONE signal used
    IDENTICALLY for every harness (fairness: same ruler for all): CPU going idle.
    An app is "open and waiting for input" when it stops burning CPU (boot work
    done, sitting at the prompt). No regex, no banner, no per-harness pattern -
    every TUI paints something different, but they all stop working once they
    wait on you.

    CPU-idle (not stream-silence) is the uniform signal precisely because it is
    the only one that works for ALL of them: a byte-silence "finished drawing"
    heuristic hangs on any animated TUI (a blinking cursor or redraw loop keeps
    emitting bytes but ~no CPU - observed: pi in a fresh container spams cursor
    escapes forever). Using silence for the quiet ones and CPU for the animated
    ones would measure different harnesses with different rulers - unfair. So
    CPU-idle for everyone. It also matches `time <cli>` (user+sys boot work).

    Method: sample process-tree CPU each POLL_S; once it has been busy and then
    stays under IDLE_CPU_FRAC of a core for IDLE_WINDOW_S, ready = the moment it
    went idle. Returns (open_ms, rss_mb, cpu_s, method="cpu-idle"). open_ms is
    None only if it never settled within the timeout (stuck) - an honest null.
    """
    argv = [expand(a) for a in entry["interactive"]]
    log(f"open probe: {' '.join(argv)}")
    t0 = time.monotonic()
    child = pexpect.spawn(
        argv[0], argv[1:], cwd=str(cwd), env=env, encoding="utf-8",
        dimensions=(40, 120), timeout=OPEN_TIMEOUT_S,
    )
    open_ms = rss = cpu = method = None
    busy_seen = False
    idle_since = None
    prev_cpu = cpu_s(child.pid) or 0.0
    prev_t = t0
    try:
        while time.monotonic() - t0 < OPEN_TIMEOUT_S:
            # Drain the pty so the child never blocks on a full buffer; the
            # bytes are ignored - only CPU decides readiness, the same for all.
            try:
                child.read_nonblocking(size=4096, timeout=POLL_S)
            except pexpect.TIMEOUT:
                pass
            except pexpect.EOF:
                break
            now = time.monotonic()
            cur = cpu_s(child.pid)
            if cur is not None and now > prev_t:
                rate = (cur - prev_cpu) / (now - prev_t)
                prev_cpu, prev_t = cur, now
                if rate > IDLE_CPU_FRAC:
                    busy_seen, idle_since = True, None
                elif busy_seen:
                    if idle_since is None:
                        idle_since = now
                    elif now - idle_since >= IDLE_WINDOW_S:
                        open_ms = round((idle_since - t0) * 1000)  # when it went idle
                        rss, cpu, method = rss_mb(child.pid), cur, "cpu-idle"
                        log(f"  ready (cpu-idle) ~{open_ms}ms, cpu {cpu}s, rss {rss}MB")
                        break
        if open_ms is None:
            log(f"  never settled within {OPEN_TIMEOUT_S}s (still busy or never booted)")
    finally:
        try:
            child.terminate(force=True)
        except Exception:  # noqa: BLE001 - teardown must never mask the result
            pass
    return open_ms, rss, cpu, method


def parse_usage(entry: dict, raw_lines: list, line_ts: list, start: float):
    """
    Pull ttft/tokens/outputTokens/cost from captured stdout per the usage spec.
    Returns a dict; every field is None when the CLI didn't surface it.
    """
    usage = entry.get("usage") or {}
    mode = usage.get("mode")
    out = {"ttftMs": None, "tokens": None, "inputTokens": None, "outputTokens": None,
           "cachedTokens": None, "cost": None}

    # TTFT: first streamed line that looks like a content token.
    if entry.get("stream") and usage.get("firstTokenMatch"):
        ftm = re.compile(usage["firstTokenMatch"])
        for raw, ts in zip(raw_lines, line_ts):
            if ftm.search(raw):
                out["ttftMs"] = round((ts - start) * 1000)
                break

    if mode in ("ndjson", "json"):
        objs = []
        if mode == "json":
            try:
                objs = [json.loads("".join(raw_lines))]
            except json.JSONDecodeError:
                objs = []
        else:
            for raw in raw_lines:
                s = raw.strip()
                if not s:
                    continue
                try:
                    objs.append(json.loads(s))
                except json.JSONDecodeError:
                    continue
        event = usage.get("event")
        for obj in objs:
            if event and event not in json.dumps(obj):
                continue
            for field, spec in (("tokens", "tokenPaths"), ("inputTokens", "inputTokenPaths"),
                                ("outputTokens", "outputTokenPaths"),
                                ("cachedTokens", "cachedTokenPaths")):
                paths = usage.get(spec) or []
                vals = [dotget(obj, p) for p in paths]
                nums = [v for v in vals if isinstance(v, (int, float))]
                if nums:
                    out[field] = sum(nums)
            cp = usage.get("costPath")
            if cp:
                cv = dotget(obj, cp)
                if isinstance(cv, (int, float)):
                    out["cost"] = cv
    elif mode == "regex":
        text = "".join(raw_lines)
        tr = usage.get("tokensRe")
        if tr:
            m = re.search(tr, text, re.IGNORECASE | re.DOTALL)
            if m:
                nums = [float(g.replace(",", "")) for g in m.groups() if g]
                if nums:
                    out["tokens"] = round(sum(nums))
                    out["outputTokens"] = round(nums[-1])  # last group = received/output
                    if len(nums) >= 2:
                        out["inputTokens"] = round(nums[0])  # first group = sent/input
        cr = usage.get("costRe")
        if cr:
            m = re.search(cr, text)
            if m:
                out["cost"] = float(m.group(1))
    return out


def run_task(entry: dict, env: dict, cwd: Path, task: dict, repeat: int):
    argv = [expand(a).replace("{prompt}", task["prompt"]) for a in entry["headless"]]
    log(f"task {task['id']}: {entry['bin']} headless")
    raw_lines: list = []
    line_ts: list = []
    start = time.monotonic()
    first_token_ts = None
    last_token_ts = None
    peak_rss = None
    last_sample = 0.0
    proc = subprocess.Popen(
        argv, cwd=str(cwd), env=env, stdout=subprocess.PIPE,
        stderr=open("/work/stderr.log", "w"), text=True, bufsize=1,
    )
    try:
        assert proc.stdout is not None
        for line in proc.stdout:
            ts = time.monotonic()
            raw_lines.append(line)
            line_ts.append(ts)
            if first_token_ts is None:
                first_token_ts = ts
            last_token_ts = ts
            # Peak memory of the query process tree (heaviness under load),
            # throttled so a chatty stream doesn't flood psutil calls.
            if ts - last_sample > 0.2:
                last_sample = ts
                r = rss_mb(proc.pid)
                if r is not None and (peak_rss is None or r > peak_rss):
                    peak_rss = r
            if time.monotonic() - start > TASK_TIMEOUT_S:
                proc.kill()
                break
        code = proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        proc.kill()
        code = -1
    total_ms = round((time.monotonic() - start) * 1000)

    u = parse_usage(entry, raw_lines, line_ts, start)
    # tok/s over the generation window when we have output tokens + a span.
    tok_per_sec = None
    if u["outputTokens"] and first_token_ts and last_token_ts and last_token_ts > first_token_ts:
        tok_per_sec = round(u["outputTokens"] / (last_token_ts - first_token_ts), 1)

    correct = None
    if task.get("expect"):
        correct = bool(re.search(task["expect"], "".join(raw_lines), re.IGNORECASE))

    # Persist raw stdout so token-field / ready-regex calibration is possible
    # from a real run without re-invoking the model.
    try:
        Path("/out").mkdir(parents=True, exist_ok=True)
        (Path("/out") / f"raw-{repeat}-{task['id']}.log").write_text("".join(raw_lines)[:200000])
    except OSError:
        pass

    return {
        "id": task["id"],
        "ttftMs": u["ttftMs"] if u["ttftMs"] is not None else (total_ms if code == 0 else None),
        "totalMs": total_ms,
        "tokPerSec": tok_per_sec,
        "tokens": u["tokens"],
        "inputTokens": u["inputTokens"],
        "outputTokens": u["outputTokens"],
        "cachedTokens": u["cachedTokens"],
        "peakRssMb": peak_rss,
        "cost": u["cost"],
        "correct": correct,
        "exitCode": code,
        "ok": code == 0,
    }


def calibrate(entry: dict, env: dict, cwd: Path) -> None:
    """Dump the raw TUI paint so a human can fix the ready-regex."""
    argv = [expand(a) for a in entry["interactive"]]
    child = pexpect.spawn(argv[0], argv[1:], cwd=str(cwd), env=env, encoding="utf-8", dimensions=(40, 120))
    time.sleep(8)
    try:
        child.read_nonblocking(size=100000, timeout=1)
    except Exception:  # noqa: BLE001
        pass
    print("=== RAW TUI PAINT (find the ready marker, set it as `ready` in harnesses.json) ===")
    print(child.before or "")
    child.terminate(force=True)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repeat", type=int, default=0)
    ap.add_argument("--calibrate", action="store_true")
    args = ap.parse_args()

    harness_id = os.environ.get("HARNESS_ID")
    roster = json.loads((HERE / "harnesses.json").read_text())
    entry = next((h for h in roster["harnesses"] if h["id"] == harness_id), None)
    if entry is None:
        log(f"no harness entry for HARNESS_ID={harness_id!r}")
        return 2
    tasks = json.loads((HERE / "tasks.json").read_text())

    Path("/work").mkdir(exist_ok=True)
    env = build_env(entry)
    repo = clone_repo(tasks)
    proxy = start_proxy(entry, env)

    try:
        if args.calibrate:
            calibrate(entry, env, repo)
            return 0

        cold_ms, rss, cold_cpu, cold_method = time_open(entry, env, repo)
        warm_ms, _, warm_cpu, _ = time_open(entry, env, repo)

        results = [run_task(entry, env, repo, t, args.repeat) for t in tasks["tasks"]]
        out = {
            "harness": entry["id"],
            "label": entry["label"],
            "verified": entry.get("verified", False),
            "repeat": args.repeat,
            "open": {
                "coldMs": cold_ms,
                "warmMs": warm_ms,
                "cpuS": cold_cpu,
                "warmCpuS": warm_cpu,
                "rssMb": rss,
                "ready": cold_ms is not None,
                "method": cold_method,
            },
            "tasks": results,
        }
        outdir = Path("/out")
        outdir.mkdir(parents=True, exist_ok=True)
        (outdir / f"run-{args.repeat}.json").write_text(json.dumps(out, indent=2))
        log(f"wrote /out/run-{args.repeat}.json")
        print(json.dumps(out, indent=2))
        return 0
    finally:
        if proxy is not None:
            proxy.terminate()


if __name__ == "__main__":
    sys.exit(main())
