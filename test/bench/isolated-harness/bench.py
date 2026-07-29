#!/usr/bin/env python3
"""
bench.py - in-container benchmark runner for ONE agent CLI.

Fully driven by an entry in harnesses.json (selected by $HARNESS_ID). Measures,
for a single cold container run:

  * open.coldMs  - spawn the interactive TUI, time until it is ready for input
                   (type the CLI's name, it opens). Real pty via pexpect, because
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
import hashlib
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

import pexpect
import psutil

HERE = Path(__file__).resolve().parent
# Container-fixed by default. Overridable so the runner's own logic (watchdog,
# usage parsing, grading) can be exercised outside a container - macOS cannot
# even create /work, so without this nothing here is testable off the image.
WORK_DIR = Path(os.environ.get("BENCH_WORK_DIR", "/work"))
OUT_DIR = Path(os.environ.get("BENCH_OUT_DIR", "/out"))
OPEN_TIMEOUT_S = 60
TASK_TIMEOUT_S = 180
PROXY_TIMEOUT_S = 40
PROXY_PORT = 8080
PROXY_USAGE_LOG = str(WORK_DIR / "proxy-usage.jsonl")
POLL_S = 0.15  # open-probe poll interval
IDLE_WINDOW_S = 0.8  # must stay idle this long to count as "booted + waiting"
TREE_CPU_THRESH = 0.35  # tree CPU rate (cores) above this = the app is doing boot work
# The preflight uses the SAME caps as a real run. Tighter ones (25s/90s) made it
# fail harnesses that are fine: kilo-code's TUI needs >25s to settle and codex's
# comprehension task takes ~86s, so both were reported NEEDS ATTENTION for no
# defect. A preflight whose verdict doesn't predict the real run is worse than a
# slower one - its whole job is to be believed.
DOCTOR_OPEN_TIMEOUT_S = OPEN_TIMEOUT_S
DOCTOR_TASK_TIMEOUT_S = TASK_TIMEOUT_S
GRADE_TIMEOUT_S = 30  # cap for a task's post-edit `check` assertion


def tokval(raw: str) -> float | None:
    """Parse a token count that may carry a magnitude suffix. aider prints
    'Tokens: 1.2k sent', and a pattern that matches the k outside its capture
    group silently records 1.2 - a 1000x undercount that reads as a plausible
    number, so nothing downstream flags it. None when the text isn't a number:
    a loose pattern can capture punctuation (kimi's ([\\d,]+) matched a lone
    comma), and one unparseable group must not abort a whole benchmark run."""
    s = raw.replace(",", "").strip().lower()
    mult = 1.0
    if s.endswith("k"):
        mult, s = 1_000.0, s[:-1]
    elif s.endswith("m"):
        mult, s = 1_000_000.0, s[:-1]
    try:
        return float(s) * mult
    except ValueError:
        return None


def harness_rev(entry: dict) -> str:
    """Fingerprint of the harness definition this run was recorded under,
    stamped into run-<n>.json. aggregate.py folds a run only while the roster
    entry still hashes the same, so redefining a harness (a different install,
    binary, or argv) invalidates its old numbers instead of silently carrying
    them forward. Mirrored in aggregate.py, which cannot import this module
    off-image (pexpect/psutil); selftest.py asserts the two copies agree."""
    return hashlib.sha256(json.dumps(entry, sort_keys=True).encode()).hexdigest()[:12]


def on_cpu(wchan: str) -> bool:
    """True when the process is executing on a CPU (kernel wchan '0'/empty),
    False when blocked in a syscall (wchan is a symbol like 'ep_poll')."""
    return wchan in ("0", "", "?")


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
    repo = WORK_DIR / "repo"
    # Prefer the repo baked into the base image at build time: copying a local
    # tree is instant and identical for every container, so the 60 cold runs of a
    # matrix don't each do a network clone (dead pre-measurement wait + variance).
    # The tag-pinned baked copy is byte-identical to a fresh clone of the same ref.
    cache = Path("/opt/repo-cache")
    if cache.is_dir():
        log(f"copying baked repo from {cache}")
        shutil.copytree(cache, repo)
        return repo
    url = tasks["targetRepo"]["url"]
    ref = tasks["targetRepo"]["ref"]
    log(f"cloning {url} @ {ref}")
    subprocess.run(
        ["git", "clone", "--quiet", "--depth", "1", "--branch", ref, url, str(repo)],
        check=True,
    )
    return repo


def reset_repo(repo: Path) -> None:
    """Restore the repo to its pristine baked state. Called before every edit task
    so one task's edits never leak into the next (or into a later repeat), keeping
    each graded task independent. Copying the baked /opt/repo-cache (which includes
    node_modules) is a fast local operation; if the cache is absent (network-clone
    fallback path) the repo is left as-is."""
    cache = Path("/opt/repo-cache")
    if not cache.is_dir():
        return
    if repo.exists():
        shutil.rmtree(repo)
    shutil.copytree(cache, repo)


def start_capture_proxy(env: dict):
    """Start the local capture proxy (proxy.py). Every harness is pointed at it
    (base_url in its config/env), so token/cost/cache come from OpenRouter's own
    usage - identically for all - instead of each CLI's self-report."""
    logf = open(WORK_DIR / "proxy.log", "w")
    penv = dict(env)
    penv["PROXY_USAGE_LOG"] = PROXY_USAGE_LOG
    penv["PROXY_PORT"] = str(PROXY_PORT)
    proc = subprocess.Popen(
        [sys.executable, str(HERE / "proxy.py")], env=penv, stdout=logf, stderr=subprocess.STDOUT
    )
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        try:
            sock = socket.create_connection(("127.0.0.1", PROXY_PORT), timeout=0.5)
            sock.close()
            log(f"capture proxy up on :{PROXY_PORT}")
            return proc
        except OSError:
            time.sleep(0.1)
    log("WARNING: capture proxy never came up (see /work/proxy.log)")
    return proc


def read_proxy_usage(since_line: int):
    """Sum the proxy-captured usage appended since line index `since_line`."""
    try:
        lines = Path(PROXY_USAGE_LOG).read_text().splitlines()
    except OSError:
        return None
    new = lines[since_line:]
    if not new:
        return None
    tin = tout = tcache = 0
    cost = 0.0
    seen = False
    for ln in new:
        try:
            u = json.loads(ln)
        except json.JSONDecodeError:
            continue
        li = u.get("inputTokens") or 0
        lo = u.get("outputTokens") or 0
        # Skip a pure-zero usage line: a real completion always has >0 tokens, so a
        # 0/0 capture is noise (e.g. an errored/validation call) that must never mask
        # a harness's real usage or short-circuit the native fallback.
        if li == 0 and lo == 0:
            continue
        seen = True
        tin += li
        tout += lo
        tcache += u.get("cachedTokens") or 0
        if isinstance(u.get("cost"), (int, float)):
            cost += u["cost"]
    if not seen:
        return None
    return {"inputTokens": tin, "outputTokens": tout, "cachedTokens": tcache,
            "tokens": tin + tout, "cost": cost or None}


def usage_log_len() -> int:
    try:
        return len(Path(PROXY_USAGE_LOG).read_text().splitlines())
    except OSError:
        return 0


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


def read_wchan(pid: int) -> str:
    """
    What the kernel says this pid is blocked in (Linux /proc/<pid>/wchan): a
    symbol like 'n_tty_read', 'ep_poll', 'do_select' when waiting for input, or
    '0' when running. The direct "is it waiting on you" signal - candidate for a
    truly universal ready detector once we see it's consistent across harnesses.
    """
    try:
        with open(f"/proc/{pid}/wchan", encoding="ascii") as f:
            return f.read().strip() or "0"
    except OSError:
        return "?"


def tree_snapshot(pid: int) -> list:
    """Per-process {pid,name,status,cpu,wchan,threads} for the process tree."""
    out = []
    try:
        root = psutil.Process(pid)
        procs = [root] + root.children(recursive=True)
    except psutil.Error:
        return out
    for q in procs:
        try:
            ct = q.cpu_times()
            out.append({
                "pid": q.pid,
                "name": q.name()[:14],
                "status": q.status(),
                "cpu": round(ct.user + ct.system, 3),
                "wchan": read_wchan(q.pid),
                "threads": q.num_threads(),
            })
        except psutil.Error:
            pass
    return out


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
    Spawn the interactive TUI and time spawn -> ready. No regex, no banner - every
    TUI paints differently. Instead, detect when the app STOPS DOING BOOT WORK,
    with two architectures handled by ONE rule (validated against a real 12-
    harness doctor run):

      - If the MAIN proc participates in boot (it is seen on-CPU at some point,
        e.g. node/python TUIs), ready = the main proc then stays off-CPU (blocked
        in a syscall) for IDLE_WINDOW_S. This catches apps whose worker/timer
        keeps burning CPU while the main proc waits at the prompt (opencode).
      - If the main proc NEVER goes on-CPU (a pure supervisor that hands boot to a
        worker child - Go/Rust CLIs like codex/qwen/kilo/crush), ready = the whole
        process TREE's CPU rate falls under TREE_CPU_THRESH for IDLE_WINDOW_S.

    Tree CPU deltas are clamped to >=0 so a vanishing child (negative delta) never
    reads as work. Returns (open_ms, rss_mb, cpu_s, method). open_ms is None only
    if it never settled within the timeout (genuinely stuck) - an honest null.
    """
    argv = [expand(a) for a in entry["interactive"]]
    log(f"open probe: {' '.join(argv)}")
    t0 = time.monotonic()
    try:
        child = pexpect.spawn(
            argv[0], argv[1:], cwd=str(cwd), env=env, encoding="utf-8",
            dimensions=(40, 120), timeout=OPEN_TIMEOUT_S,
        )
    except pexpect.ExceptionPexpect as e:
        log(f"  spawn failed: {e}")
        return None, None, None, None
    open_ms = rss = cpu = method = None
    main_busy = tree_busy = seen_output = False
    last_main_on = last_tree_busy = last_output = t0
    prev_tree = cpu_s(child.pid) or 0.0
    prev_t = t0
    try:
        while time.monotonic() - t0 < OPEN_TIMEOUT_S:
            # Drain the pty so the child never blocks on a full buffer.
            try:
                got = child.read_nonblocking(size=4096, timeout=POLL_S)
            except pexpect.TIMEOUT:
                got = ""
            except pexpect.EOF:
                break
            now = time.monotonic()
            if got:
                seen_output, last_output = True, now
            cur = cpu_s(child.pid)
            rate = max(0.0, (cur - prev_tree) / (now - prev_t)) if (cur is not None and now > prev_t) else 0.0
            if cur is not None:
                prev_tree = cur
            prev_t = now
            if on_cpu(read_wchan(child.pid)):
                main_busy, last_main_on = True, now
            if rate > TREE_CPU_THRESH:
                tree_busy, last_tree_busy = True, now

            if main_busy and (now - last_main_on) >= IDLE_WINDOW_S:
                open_ms, method = round((last_main_on - t0) * 1000), "main-idle"
            elif (not main_busy) and tree_busy and (now - last_tree_busy) >= IDLE_WINDOW_S:
                open_ms, method = round((last_tree_busy - t0) * 1000), "tree-idle"
            elif (not main_busy) and (not tree_busy) and seen_output and (now - last_output) >= IDLE_WINDOW_S:
                # Last resort: a native binary too CPU-light to trip either signal
                # (goose - main parks in futex, process-CPU ~0). Use output-settle.
                open_ms, method = round((last_output - t0) * 1000), "output-settle"
            if open_ms is not None:
                rss, cpu = rss_mb(child.pid), cpu_s(child.pid)
                log(f"  ready ({method}) ~{open_ms}ms, cpu {cpu}s, rss {rss}MB")
                break
        if open_ms is None:
            log(f"  never settled within {OPEN_TIMEOUT_S}s (still busy or never booted)")
    finally:
        try:
            child.terminate(force=True)
        except Exception:  # noqa: BLE001 - teardown must never mask the result
            pass
    return open_ms, rss, cpu, method


def doctor_open(entry: dict, env: dict, cwd: Path) -> dict:
    """
    Diagnostic open probe: spawn the TUI and sample the WHOLE process tree every
    POLL_S - tree CPU rate, per-proc status + wchan (what it's blocked in), and
    output activity - for the full window. Emits the raw trace so we can compare
    across harnesses and find a signal that marks "ready" for ALL of them.
    Does not stop at the current cpu-idle rule; captures everything.
    """
    argv = [expand(a) for a in entry["interactive"]]
    log(f"[doctor] open probe: {' '.join(argv)} (up to {DOCTOR_OPEN_TIMEOUT_S}s)")
    t0 = time.monotonic()
    try:
        child = pexpect.spawn(
            argv[0], argv[1:], cwd=str(cwd), env=env, encoding="utf-8",
            dimensions=(40, 120), timeout=DOCTOR_OPEN_TIMEOUT_S,
        )
    except pexpect.ExceptionPexpect as e:
        log(f"[doctor] spawn failed: {e}")
        return {"openMs": None, "trace": [], "tailBytes": 0, "tail": f"spawn failed: {e}"}
    trace = []
    buf = ""
    prev_total = sum(p["cpu"] for p in tree_snapshot(child.pid)) or 0.0
    prev_t = t0
    open_ms = None
    main_busy = tree_busy = seen_output = False
    last_main_on = last_tree_busy = last_output = t0
    try:
        while time.monotonic() - t0 < DOCTOR_OPEN_TIMEOUT_S:
            try:
                got = child.read_nonblocking(size=4096, timeout=POLL_S)
            except pexpect.TIMEOUT:
                got = ""
            except pexpect.EOF:
                break
            now = time.monotonic()
            if got:
                buf += got
                seen_output, last_output = True, now
            snap = tree_snapshot(child.pid)
            total = sum(p["cpu"] for p in snap)
            rate = max(0.0, (total - prev_total) / (now - prev_t)) if now > prev_t else 0.0
            prev_total, prev_t = total, now
            main_wchan = read_wchan(child.pid)
            trace.append({
                "t": round(now - t0, 2),
                "cpuRate": round(rate, 3),
                "mainWchan": main_wchan,
                "bytes": len(got),
                "nproc": len(snap),
                "states": [p["status"] for p in snap],
                "wchans": [p["wchan"] for p in snap],
            })
            # Same combined rule as time_open: main-off-cpu (if main ever ran),
            # else whole-tree CPU calm (pure-supervisor main).
            if on_cpu(main_wchan):
                main_busy, last_main_on = True, now
            if rate > TREE_CPU_THRESH:
                tree_busy, last_tree_busy = True, now
            if open_ms is None:
                if main_busy and (now - last_main_on) >= IDLE_WINDOW_S:
                    open_ms = round((last_main_on - t0) * 1000)
                elif (not main_busy) and tree_busy and (now - last_tree_busy) >= IDLE_WINDOW_S:
                    open_ms = round((last_tree_busy - t0) * 1000)
                elif (not main_busy) and (not tree_busy) and seen_output and (now - last_output) >= IDLE_WINDOW_S:
                    open_ms = round((last_output - t0) * 1000)
            # Stop ~2s after ready; else run the full window for diagnostics.
            if open_ms is not None and (now - t0) * 1000 > open_ms + 2000:
                break
    finally:
        try:
            child.terminate(force=True)
        except Exception:  # noqa: BLE001
            pass
    return {"openMs": open_ms, "trace": trace, "tailBytes": len(buf), "tail": buf[-600:]}


def run_doctor(entry: dict, env: dict, cwd: Path) -> dict:
    """One-stop preflight for a single harness: diagnostic open probe + one cheap
    query. Prints a paste-friendly summary and writes /out/doctor.json."""
    hid = entry["id"]
    diag = doctor_open(entry, env, cwd)

    # Print the open verdict + a compact trace (settling region).
    ms = diag["openMs"]
    print(f"[doctor:{hid}] OPEN (off-cpu rule) -> {ms}ms" if ms is not None
          else f"[doctor:{hid}] OPEN: never settled off-CPU in {DOCTOR_OPEN_TIMEOUT_S}s")
    print(f"[doctor:{hid}]   samples={len(diag['trace'])} outputBytes={diag['tailBytes']}")
    for s in diag["trace"]:
        print(f"[doctor:{hid}]   t={s['t']:>5} mainWchan={s.get('mainWchan', '?'):>16} "
              f"cpuRate={s['cpuRate']:>6} bytes={s['bytes']:>5} nproc={s['nproc']} "
              f"states={','.join(sorted(set(s['states'])))} wchans={','.join(sorted(set(s['wchans'])))}")
    if diag["tail"]:
        print(f"[doctor:{hid}]   output tail: {diag['tail'][-200:]!r}")

    # One cheap query end-to-end (the cheapest task), short timeout.
    tasks = json.loads((HERE / "tasks.json").read_text())["tasks"]
    warm = next((t for t in tasks if t["id"] == "warmup"), tasks[0])
    res = run_task(entry, env, cwd, warm, 0, timeout=DOCTOR_TASK_TIMEOUT_S)
    verdict = "OK" if res["ok"] else f"FAIL exit={res['exitCode']}"
    print(f"[doctor:{hid}] QUERY({warm['id']}): {verdict} {res['totalMs']}ms "
          f"src={res['usageSource']} in={res['inputTokens']} out={res['outputTokens']} "
          f"cached={res['cachedTokens']} cost={res['cost']}")
    try:
        stderr_tail = (WORK_DIR / "stderr.log").read_text()[-300:]
    except OSError:
        stderr_tail = ""
    if not res["ok"] and stderr_tail:
        print(f"[doctor:{hid}]   stderr tail: {stderr_tail!r}")

    # The capture proxy is what makes token/cost numbers mean the same thing for
    # every harness. One that reaches the provider directly still "works", so
    # only an explicit check catches it - aider published self-reported counts
    # (~600 input tokens against everyone else's 20k-150k) for a whole matrix.
    if res["usageSource"] != "proxy":
        print(f"[doctor:{hid}] WARNING: usage came from the CLI, not the capture proxy - "
              f"this harness is not routed through 127.0.0.1:{PROXY_PORT}, so its token, "
              f"cost and cache numbers are not comparable with the others")

    # A read-only probe cannot catch a harness that runs fine but is not ALLOWED
    # to write. That is what left Claude Code and Qwen at 0/1 on all four edit
    # tasks while passing comprehension - a missing approval flag, invisible
    # until the whole matrix had already been paid for. Grade one real edit.
    edit = next((t for t in tasks if t.get("check")), None)
    edit_res = None
    if edit is not None:
        edit_res = run_task(entry, env, cwd, edit, 0, timeout=DOCTOR_TASK_TIMEOUT_S)
        if edit_res["correct"]:
            note = "PASS"
        elif edit_res["timedOut"]:
            note = "FAIL - timed out (wrong headless flag? waiting on a prompt?)"
        else:
            note = "FAIL - ran but the edit never landed (missing approval/yolo flag?)"
        print(f"[doctor:{hid}] EDIT({edit['id']}): {note} "
              f"{edit_res['totalMs']}ms exit={edit_res['exitCode']}")

    out = {"harness": hid, "open": diag, "query": res, "edit": edit_res}
    outdir = OUT_DIR
    outdir.mkdir(parents=True, exist_ok=True)
    (outdir / "doctor.json").write_text(json.dumps(out, indent=2))
    ready = (ms is not None and res["ok"] and res["usageSource"] == "proxy"
             and (edit_res is None or bool(edit_res["correct"])))
    print(f"[doctor:{hid}] wrote /out/doctor.json  ({'READY-OK' if ready else 'NEEDS ATTENTION'})")
    return out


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
        # Keep each object paired with its RAW line: the `event` selector is
        # matched against the raw text, not json.dumps(obj) (which re-adds a
        # space after every colon, so an event like '"type":"result"' would
        # never match the compact stream).
        pairs = []
        if mode == "json":
            joined = "".join(raw_lines)
            try:
                pairs = [(joined, json.loads(joined))]
            except json.JSONDecodeError:
                pairs = []
        else:
            for raw in raw_lines:
                s = raw.strip()
                if not s:
                    continue
                try:
                    pairs.append((s, json.loads(s)))
                except json.JSONDecodeError:
                    continue
        event = usage.get("event")
        for raw, obj in pairs:
            if event and event not in raw:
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
                nums = [v for v in (tokval(g) for g in m.groups() if g) if v is not None]
                if nums:
                    out["tokens"] = round(sum(nums))
                    out["outputTokens"] = round(nums[-1])  # last group = received/output
                    if len(nums) >= 2:
                        out["inputTokens"] = round(nums[0])  # first group = sent/input
        cr = usage.get("costRe")
        if cr:
            m = re.search(cr, text)
            if m:
                # Same trap as the token groups: a loose money pattern like
                # \$([\d.]+) matches "$." and float() would raise, killing the
                # container mid-matrix and losing the whole repeat over a
                # cosmetic string in some CLI's banner.
                try:
                    out["cost"] = float(m.group(1))
                except ValueError:
                    out["cost"] = None
    return out


def run_task(entry: dict, env: dict, cwd: Path, task: dict, repeat: int,
             timeout: float = TASK_TIMEOUT_S):
    argv = [expand(a).replace("{prompt}", task["prompt"]) for a in entry["headless"]]
    log(f"task {task['id']}: {entry['bin']} headless")
    # Fresh repo per task: edit tasks mutate files, so reset to the pristine baked
    # tree first - one task's edits must not contaminate the next task's grade.
    reset_repo(cwd)
    usage_mark = usage_log_len()  # proxy usage captured before this task
    raw_lines: list = []
    line_ts: list = []
    start = time.monotonic()
    first_token_ts = None
    peak_rss = None
    last_sample = 0.0
    try:
        proc = subprocess.Popen(
            argv, cwd=str(cwd), env=env, stdout=subprocess.PIPE,
            stderr=open(WORK_DIR / "stderr.log", "w"), text=True, bufsize=1,
            # No stdin. A harness whose headless flag is wrong (or that wants to
            # confirm an edit) otherwise blocks on a prompt no one can answer.
            # With DEVNULL it reads EOF and exits, turning a silent hang into a
            # fast, gradeable failure.
            stdin=subprocess.DEVNULL,
        )
    except (FileNotFoundError, OSError) as e:
        log(f"  spawn failed: {e}")
        return {
            "id": task["id"], "ttftMs": None, "ttftStreamMs": None,
            "timedOut": False, "totalMs": 0, "tokPerSec": None,
            "tokens": None, "inputTokens": None, "outputTokens": None,
            "cachedTokens": None, "usageSource": "cli", "peakRssMb": None,
            "cost": None, "correct": None, "exitCode": 127, "ok": False,
        }
    # The read loop below blocks in `for line in proc.stdout` until a line
    # arrives, so its own deadline check only fires when the harness is talking.
    # A harness that prints NOTHING is never checked and waits forever (a wrong
    # headless flag once parked a run for 2h42m against a 180s cap). This timer
    # runs off-thread and is the only thing that actually bounds a silent hang.
    timed_out = threading.Event()

    def kill_stuck() -> None:
        timed_out.set()
        proc.kill()

    watchdog = threading.Timer(timeout, kill_stuck)
    watchdog.daemon = True
    watchdog.start()
    try:
        assert proc.stdout is not None
        for line in proc.stdout:
            ts = time.monotonic()
            raw_lines.append(line)
            line_ts.append(ts)
            if first_token_ts is None:
                first_token_ts = ts
            # Peak memory of the query process tree (heaviness under load),
            # throttled so a chatty stream doesn't flood psutil calls.
            if ts - last_sample > 0.2:
                last_sample = ts
                r = rss_mb(proc.pid)
                if r is not None and (peak_rss is None or r > peak_rss):
                    peak_rss = r
            if time.monotonic() - start > timeout:
                timed_out.set()
                proc.kill()
                break
        code = proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        proc.kill()
        code = -1
    finally:
        watchdog.cancel()
    total_ms = round((time.monotonic() - start) * 1000)
    if timed_out.is_set():
        log(f"  TIMEOUT after {round(timeout)}s - killed (produced {len(raw_lines)} stdout lines)")

    u = parse_usage(entry, raw_lines, line_ts, start)
    # The capture proxy is AUTHORITATIVE for tokens/cost/cache - OpenRouter's own
    # usage, identical across every harness. Fall back to the CLI's self-report
    # only if the proxy captured nothing (harness bypassed it).
    pu = read_proxy_usage(usage_mark)
    if pu:
        for k in ("tokens", "inputTokens", "outputTokens", "cachedTokens", "cost"):
            u[k] = pu[k]
        u["usageSource"] = "proxy"
    else:
        u["usageSource"] = "cli"
    # Output speed on ONE ruler for every harness: output tokens over the whole
    # response. Rating it over the streamed span (first line -> last line)
    # instead breaks both ways for a harness that doesn't stream: Crush flushed
    # its stdout in a 19ms burst and scored 151,691 tok/s, while Qwen printed a
    # single JSON blob, leaving first == last and no rate at all. Wall-clock is
    # defined for every harness and is what a user actually waits through.
    tok_per_sec = None
    if u["outputTokens"] and total_ms > 0:
        tok_per_sec = round(u["outputTokens"] / (total_ms / 1000), 1)

    # Grade one of two ways. Comprehension tasks carry `expect`: a keyword that must
    # appear in the answer text. Edit tasks carry `check`: a shell assertion run
    # against the mutated repo (exit 0 = pass), so correctness is the actual effect
    # of the edit, not what the agent claims. `check` is authoritative when present.
    correct = None
    if task.get("check"):
        try:
            cr = subprocess.run(
                task["check"], shell=True, cwd=str(cwd), timeout=GRADE_TIMEOUT_S,
                capture_output=True, text=True,
            )
            correct = cr.returncode == 0
            if not correct:
                log(f"  check failed (rc={cr.returncode}): {cr.stderr.strip()[:200]}")
        except (subprocess.TimeoutExpired, OSError) as e:
            log(f"  check errored: {e}")
            correct = False
    elif task.get("expect"):
        correct = bool(re.search(task["expect"], "".join(raw_lines), re.IGNORECASE))

    # Persist raw stdout so token-field / ready-regex calibration is possible
    # from a real run without re-invoking the model.
    try:
        OUT_DIR.mkdir(parents=True, exist_ok=True)
        (OUT_DIR / f"raw-{repeat}-{task['id']}.log").write_text("".join(raw_lines)[:200000])
    except OSError:
        pass

    return {
        "id": task["id"],
        # Time to the harness's FIRST byte of stdout - the same ruler for all of
        # them. This used to fall back to total_ms when the streamed-token regex
        # didn't match, which quietly published a response time inside a column
        # labelled first token (aider's two were identical on every task).
        # Absent stays null; the parsed streamed value rides along separately.
        "ttftMs": round((first_token_ts - start) * 1000) if first_token_ts else None,
        "ttftStreamMs": u["ttftMs"],
        "timedOut": timed_out.is_set(),
        "totalMs": total_ms,
        "tokPerSec": tok_per_sec,
        "tokens": u["tokens"],
        "inputTokens": u["inputTokens"],
        "outputTokens": u["outputTokens"],
        "cachedTokens": u["cachedTokens"],
        "usageSource": u.get("usageSource", "cli"),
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
    ap.add_argument("--doctor", action="store_true", help="preflight: diagnostic open probe + one query")
    args = ap.parse_args()

    harness_id = os.environ.get("HARNESS_ID")
    roster = json.loads((HERE / "harnesses.json").read_text())
    entry = next((h for h in roster["harnesses"] if h["id"] == harness_id), None)
    if entry is None:
        log(f"no harness entry for HARNESS_ID={harness_id!r}")
        return 2
    tasks = json.loads((HERE / "tasks.json").read_text())

    WORK_DIR.mkdir(parents=True, exist_ok=True)
    env = build_env(entry)

    # Render any config files that carry ${ENV} placeholders (e.g. a secret that
    # can't be baked into the image at build time). Done in-container where the
    # env is present, before the CLI is spawned.
    for rf in entry.get("renderFiles") or []:
        try:
            path = Path(rf)
            path.write_text(expand(path.read_text()))
            log(f"rendered {rf}")
        except OSError as e:
            log(f"WARNING: could not render {rf} ({e})")

    repo = clone_repo(tasks)
    proxy = start_capture_proxy(env)

    try:
        if args.calibrate:
            calibrate(entry, env, repo)
            return 0

        if args.doctor:
            run_doctor(entry, env, repo)
            return 0

        cold_ms, rss, cold_cpu, cold_method = time_open(entry, env, repo)
        warm_ms, _, warm_cpu, _ = time_open(entry, env, repo)

        results = [run_task(entry, env, repo, t, args.repeat) for t in tasks["tasks"]]
        out = {
            "harness": entry["id"],
            "harnessRev": harness_rev(entry),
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
        outdir = OUT_DIR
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
