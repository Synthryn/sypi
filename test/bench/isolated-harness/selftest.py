#!/usr/bin/env python3
"""selftest.py - assert the bench runner's own invariants without a container.

Runs the REAL bench.py / proxy.py code paths against synthetic child processes
and recorded provider payloads, so the failures that silently corrupted a whole
matrix cannot come back unnoticed: a harness that hangs forever, a tok/s figure
of 151,691, a 489% cache hit rate, a first-token time that is really a total
time, and an unparseable token string aborting the run mid-matrix.

    python3 selftest.py        # no docker, no API key, a few seconds

pexpect/psutil are stubbed: only the interactive open-probe needs them, and that
path needs a real pty, so it is covered by `run-all.sh -c` instead."""
import json
import os
import sys
import tempfile
import time
import types
from pathlib import Path

HARNESS = Path(__file__).resolve().parent

# --- stubs so bench.py imports off-image ------------------------------------
sys.modules["pexpect"] = types.SimpleNamespace(TIMEOUT=Exception, EOF=Exception, spawn=None)
class _PsErr(Exception):
    pass


_fakeproc = types.SimpleNamespace(
    memory_info=lambda: types.SimpleNamespace(rss=10 * 1024 * 1024),
    children=lambda recursive=False: [],
    cpu_times=lambda: types.SimpleNamespace(user=0.1, system=0.1,
                                            children_user=0.0, children_system=0.0),
    status=lambda: "sleeping",
)
sys.modules["psutil"] = types.SimpleNamespace(
    Process=lambda *a, **k: _fakeproc, Error=_PsErr,
    NoSuchProcess=_PsErr, AccessDenied=_PsErr, ZombieProcess=_PsErr,
)

WORK = Path(tempfile.mkdtemp(prefix="benchwork-"))
OUT = Path(tempfile.mkdtemp(prefix="benchout-"))
os.environ["BENCH_WORK_DIR"] = str(WORK)
os.environ["BENCH_OUT_DIR"] = str(OUT)
sys.path.insert(0, str(HARNESS))

import bench  # noqa: E402
import proxy  # noqa: E402

FAILED = []


def check(name, cond, detail=""):
    print(f"  {'PASS' if cond else 'FAIL'}  {name}{'  -> ' + detail if detail else ''}")
    if not cond:
        FAILED.append(name)


def entry(argv, usage=None, stream=False):
    return {"id": "t", "bin": "py", "headless": argv, "stream": stream,
            "usage": usage or {}}


def run(argv, timeout=2.0, task=None, usage=None):
    return bench.run_task(entry(argv, usage), dict(os.environ), WORK,
                          task or {"id": "x", "prompt": "p"}, 0, timeout=timeout)


PY = sys.executable

print("\n[1] watchdog: child that prints NOTHING and sleeps (the kimi hang)")
t0 = time.monotonic()
r = run([PY, "-c", "import time; time.sleep(60)"], timeout=2.0)
el = time.monotonic() - t0
check("returns instead of hanging", el < 8, f"{el:.1f}s")
check("flagged timedOut", r["timedOut"] is True)
check("not counted ok", r["ok"] is False)
check("ttftMs is null, not fabricated", r["ttftMs"] is None, repr(r["ttftMs"]))

print("\n[2] watchdog: child prints one line then goes silent forever")
t0 = time.monotonic()
r = run([PY, "-c", "print('hi', flush=True); import time; time.sleep(60)"], timeout=2.0)
el = time.monotonic() - t0
check("returns instead of hanging", el < 8, f"{el:.1f}s")
check("flagged timedOut", r["timedOut"] is True)
check("ttftMs measured from the one line it did print", isinstance(r["ttftMs"], int))

print("\n[3] stdin=DEVNULL: child that waits on stdin (the approval prompt)")
t0 = time.monotonic()
r = run([PY, "-c", "import sys; d=sys.stdin.read(); print('got', len(d))"], timeout=10.0)
el = time.monotonic() - t0
check("exits on EOF, no timeout needed", el < 5 and not r["timedOut"], f"{el:.1f}s")
check("exit code 0", r["exitCode"] == 0)

print("\n[4] tok/s: burst output (Crush shape - 2932 tok flushed in ~19ms)")
burst = ("import time,sys\n"
         "time.sleep(1.0)\n"
         "sys.stdout.write('x\\n'*50); sys.stdout.flush()\n"
         "print('2932 tokens')\n")
r = run([PY, "-c", burst], timeout=20.0,
        usage={"mode": "regex", "tokensRe": r"([\d,]+)\s*tokens"})
check("output tokens parsed", r["outputTokens"] == 2932, str(r["outputTokens"]))
check("tok/s is sane, not 151691", r["tokPerSec"] is not None and r["tokPerSec"] < 5000,
      f"{r['tokPerSec']} tok/s over {r['totalMs']}ms")

print("\n[5] tok/s: single-line JSON blob (Qwen shape - used to give None)")
one = ("import time; time.sleep(0.5); "
       "print('{\"total_tokens\": 1882}')")
r = run([PY, "-c", one], timeout=20.0,
        usage={"mode": "regex", "tokensRe": r'"total_tokens"\s*:\s*(\d+)'})
check("tok/s defined for a one-line harness", r["tokPerSec"] is not None,
      f"{r['tokPerSec']} tok/s")

print("\n[6] tokval: aider's k suffix")
check("'1.2k' -> 1200", bench.tokval("1.2k") == 1200.0, str(bench.tokval("1.2k")))
check("'603' -> 603", bench.tokval("603") == 603.0)
check("'1,234' -> 1234", bench.tokval("1,234") == 1234.0)
check("'2M' -> 2000000", bench.tokval("2M") == 2_000_000.0)
check("lone comma -> None, no crash", bench.tokval(",") is None)
check("'k' alone -> None, no crash", bench.tokval("k") is None)
u = bench.parse_usage(entry([], {"mode": "regex", "tokensRe": r"([\d,]+)\s*tokens"}),
                      [", tokens\n"], [0.0], 0.0)
check("unparseable group doesn't abort the run", u["tokens"] is None)
u = bench.parse_usage(entry([], {"mode": "regex", "tokensRe": r"([\d,]+)\s*tokens",
                                 "costRe": r"\$([\d.]+)"}),
                      ["cost: $. and 50 tokens\n"], [0.0], 0.0)
check("unparseable cost doesn't abort the run", u["cost"] is None and u["tokens"] == 50)
u = bench.parse_usage(
    entry([], {"mode": "regex", "tokensRe": r"Tokens:\s*([\d.]+k?)\s*sent.*?([\d.]+k?)\s*received"}),
    ["Tokens: 1.2k sent, 850 received\n"], [0.0], 0.0)
check("aider regex now scales sent", u["inputTokens"] == 1200, str(u["inputTokens"]))
check("aider regex keeps received", u["outputTokens"] == 850, str(u["outputTokens"]))

print("\n[7] proxy: Anthropic /v1/messages usage normalization")
anthropic = json.dumps({"model": "m", "usage": {
    "input_tokens": 25507, "output_tokens": 1027,
    "cache_read_input_tokens": 124800, "cache_creation_input_tokens": 0}})
n = proxy.find_usage(anthropic)
check("inputTokens includes cache read", n["inputTokens"] == 25507 + 124800, str(n["inputTokens"]))
check("cachedTokens <= inputTokens", n["cachedTokens"] <= n["inputTokens"])
rate = 100.0 * n["cachedTokens"] / n["inputTokens"]
check("cache hit rate <= 100%", rate <= 100.0, f"{rate:.1f}% (was 489%)")

print("\n[8] proxy: OpenAI shape unchanged + missing cached_tokens")
openai = json.dumps({"model": "m", "usage": {
    "prompt_tokens": 24907, "completion_tokens": 261,
    "prompt_tokens_details": {"cached_tokens": 20864}}})
n = proxy.find_usage(openai)
check("prompt_tokens passed through", n["inputTokens"] == 24907, str(n["inputTokens"]))
check("cached read from details", n["cachedTokens"] == 20864)
bare = json.dumps({"model": "m", "usage": {
    "prompt_tokens": 100, "completion_tokens": 5, "prompt_tokens_details": {}}})
n = proxy.find_usage(bare)
check("details without cached_tokens -> 0, no crash", n["cachedTokens"] == 0)

# codex runs wire_api = "responses", which names these differently. Without the
# input_tokens fallback its input reads as null and bench.py drops to self-report.
responses = json.dumps({"model": "m", "usage": {
    "input_tokens": 141799, "output_tokens": 1171,
    "input_tokens_details": {"cached_tokens": 128000}}})
n = proxy.find_usage(responses)
check("Responses API input_tokens captured", n["inputTokens"] == 141799, str(n["inputTokens"]))
check("Responses API cached captured", n["cachedTokens"] == 128000, str(n["cachedTokens"]))
check("Responses API output captured", n["outputTokens"] == 1171)
sse = ('data: {"type":"response.created","response":{"id":"r1"}}\n'
       'data: {"type":"response.completed","response":{"id":"r1","usage":'
       '{"input_tokens":166225,"output_tokens":1043,'
       '"input_tokens_details":{"cached_tokens":152192}}}}\n')
n = proxy.find_usage(sse)
check("usage nested under response.usage is found", n is not None and n["inputTokens"] == 166225,
      str(n and n["inputTokens"]))

print("\n[9] grading still works")
repo = WORK / "graderepo"
repo.mkdir(exist_ok=True)
(repo / "package.json").write_text('{"version": "5.2.1"}')
task = {"id": "edit", "prompt": "p",
        "check": "node -e \"const v=require('./package.json').version; process.exit(v==='9.9.9'?0:1)\""}
r = bench.run_task(entry([PY, "-c", "print('done')"]), dict(os.environ), repo, task, 0, timeout=10)
check("check assertion fails on unedited repo", r["correct"] is False)
(repo / "package.json").write_text('{"version": "9.9.9"}')
r = bench.run_task(entry([PY, "-c", "print('done')"]), dict(os.environ), repo, task, 0, timeout=10)
check("check assertion passes on edited repo", r["correct"] is True)

print("\n[10] the pinned host version has exactly one home")
# It used to be a literal in four files. Any copy that drifts benchmarks a
# different host than the report claims, which is worse than not measuring.
HERE = Path(__file__).parent
pinned = json.loads((HERE / "harnesses.json").read_text())["versions"]["upstreamHost"]
check("harnesses.json declares versions.upstreamHost", bool(pinned), pinned)
strays = [
    f"{p.relative_to(HERE)}:{i}"
    for p in sorted(HERE.rglob("*"))
    if p.is_file() and (p.name == "Dockerfile" or p.suffix in {".json", ".sh"})
    and p.name != "harnesses.json" and "results" not in p.parts
    for i, line in enumerate(p.read_text(errors="ignore").splitlines(), 1)
    if pinned in line
]
check("no other file repeats the version literal", not strays, ", ".join(strays))
df = (HERE / "harnesses" / "pi" / "Dockerfile").read_text()
check("pi Dockerfile takes the version as a build arg",
      "ARG UPSTREAM_HOST_VERSION" in df and "$UPSTREAM_HOST_VERSION" in df)
run_all = (HERE / "run-all.sh").read_text()
check("run-all.sh forwards the build arg",
      "--build-arg" in run_all and "UPSTREAM_HOST_VERSION=" in run_all)

print("\n[11] the sypi row measures the fork, not the pre-fork product")
# The fork vendors the host under packages/; a published host + git install
# benchmarks something no longer shipped. The sypi image must build from this
# repository, and the bare-host baseline must keep the published upstream.
sdf = (HERE / "harnesses" / "sypi" / "Dockerfile").read_text()
check("sypi Dockerfile does not install the published host",
      "pi-coding-agent@" not in sdf and "UPSTREAM_HOST_VERSION" not in sdf)
check("sypi Dockerfile builds this repository", "build:packages" in sdf and "npm ci" in sdf)
check("pi Dockerfile keeps the published upstream baseline", "pi-coding-agent@" in df)
check("run-all.sh hands sypi the repo root as build context", "REPO_ROOT" in run_all)
roster = json.loads((HERE / "harnesses.json").read_text())["harnesses"]
sypi_entry = next(h for h in roster if h["id"] == "sypi")
check("sypi harness drives the fork's own binary", sypi_entry["bin"] == "sypi")

print("\n[12] stale results are excluded, never silently folded")
# bench.py stamps each run with a fingerprint of its harness definition;
# aggregate.py folds a run only while the roster entry still hashes the same.
# The two fingerprint copies live in different files (bench.py cannot be
# imported off-image by aggregate.py), so first prove they agree.
import subprocess  # noqa: E402
import aggregate  # noqa: E402
check("bench.py and aggregate.py fingerprints agree",
      bench.harness_rev(sypi_entry) == aggregate.harness_rev(sypi_entry))
res = Path(tempfile.mkdtemp(prefix="benchres-"))
def fake_run(name, rev):
    d = res / name
    d.mkdir()
    (d / "run-1.json").write_text(json.dumps({
        "harness": name, "harnessRev": rev, "label": f"{name} label",
        "verified": True,
        "open": {"coldMs": 100, "warmMs": 50, "cpuS": 0.5, "rssMb": 10.0},
        "tasks": [],
    }))
pi_entry = next(h for h in roster if h["id"] == "pi")
fake_run("pi", aggregate.harness_rev(pi_entry))          # current definition
fake_run("sypi", "000000000000")                         # recorded pre-fork
fake_run("someharness", "000000000000")                  # id not in the roster
agg = subprocess.run([PY, str(HERE / "aggregate.py")],
                     env={**os.environ, "BENCH_RESULTS_DIR": str(res)},
                     capture_output=True, text=True)
report = (res / "report.md").read_text()
check("aggregate exits clean", agg.returncode == 0, agg.stderr[-200:])
check("current run is folded", "pi label" in report)
check("stale run is excluded from the tables", "sypi label" not in report)
check("stale run is named, not silent", "results/sypi" in report and "excluded" in report)
check("unknown results dir is named, not silent", "results/someharness" in report)

print("\n[13] the jardopi row rebuilds the pre-fork product from pinned history")
# The pre-fork product = the published host plus this repo's extension bundle.
# It must come from a pinned commit (never the working tree, which is the
# fork), on the same pinned host as the bare baseline, driven as the host CLI.
jardopi_ref = json.loads((HERE / "harnesses.json").read_text())["versions"].get("jardopiRef", "")
check("harnesses.json pins versions.jardopiRef", bool(jardopi_ref), jardopi_ref)
jdf = (HERE / "harnesses" / "jardopi" / "Dockerfile").read_text()
check("jardopi Dockerfile takes the ref as a build arg",
      "ARG JARDOPI_REF" in jdf and "$JARDOPI_REF" in jdf and jardopi_ref not in jdf)
check("jardopi Dockerfile installs the published host as a build arg",
      "pi-coding-agent@" in jdf and "ARG UPSTREAM_HOST_VERSION" in jdf)
check("jardopi Dockerfile does not build the fork", "build:packages" not in jdf)
check("jardopi Dockerfile reconstructs the tree from git history", "git" in jdf and "archive" in jdf)
jardopi_entry = next(h for h in roster if h["id"] == "jardopi")
check("jardopi harness drives the published host binary", jardopi_entry["bin"] == "pi")
check("run-all.sh forwards the jardopi ref", "JARDOPI_REF=" in run_all)

print("\n" + ("ALL PASS" if not FAILED else f"{len(FAILED)} FAILED: {FAILED}"))
sys.exit(1 if FAILED else 0)
