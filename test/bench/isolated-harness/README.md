# isolated-harness - one cold container per agent CLI, one model, real repo

A container-per-CLI benchmark. Every agent CLI runs in its own isolated
container, all pointed at the **same** model (`deepseek/deepseek-v4-flash` via
OpenRouter) against the **same** cloned repo (`expressjs/express` pinned to
`v5.2.1`), doing the **same** repo-comprehension tasks. The only variable is the
harness, so the numbers are the harness.

Roster (13): `pi` (the published upstream host, no extensions), `sypi` (this
repo, built from source), `jardopi` (the pre-fork product: published host +
this repo's extension bundle, rebuilt from pinned git history), `oh-my-pi`
(another Pi fork), `opencode`, `claude-code`, `codex`, `aider`, `qwen-code`,
`goose`, `crush`, `kilo-code`, `kimi-code`. The first four are deliberate -
published host, this fork, the pre-fork product, another fork. The
**pi -> sypi delta is the fork's full weight**: vendored-core drift plus the
extension bundle, running on its own host. It is NOT extension overhead on a
shared host - sypi stopped being a bundle of extensions on the published host
when the fork vendored the core. The `jardopi` row is that earlier product,
kept runnable: reconstructed at `versions.jardopiRef` (the last pre-vendoring
commit) and installed onto the same pinned published host as the `pi` row, so
pi -> jardopi is what the bundle cost on the shared host and jardopi -> sypi
is what forking bought.

## What it measures

Per harness, over N cold runs (fresh `--rm` container each), every number is a
median with p95 + stddev + sample size; an absent field is `-`, never a faked 0:

- **App launch** - `coldMs`: spawn the interactive TUI in a real pty and time
  until it is ready for input. Readiness is detected **harness-agnostically by
  CPU going idle** - the app is "open and waiting" when it stops burning CPU
  (boot work done). No per-harness banner regex (every TUI paints something
  different, and a blinking cursor/redraw loop defeats byte matching but not
  CPU). Also reported: **boot CPU (s)** (user+sys CPU to reach ready = what
  `time <cli>` shows, throttle-independent), `warmMs` (second launch), TUI
  `rssMb`, **disk (MB)** (image size), **reliability** (ok task-runs / total).
- **Time to first token** - streamed first-content latency (real TTFT where the
  CLI streams; equal to total time where it only emits one blob, flagged).
- **Total response time**, **output speed** (tok/s over the generation window).
- **Context sent (input tokens)** - how much each harness stuffs into the model
  per turn. This is where `pi` and `sypi` diverge hardest: the delta is the
  fork's added context weight (system prompt plus tooling) over the published
  host it forked from.
- **Total tokens**, **cache-read tokens** + **cache hit rate**, **peak query
  RAM** (heaviness under load).
- **Cost** - NOT trusted from each CLI (many don't report it). `fetch-pricing.py`
  pulls live deepseek pricing from OpenRouter `/api/v1/models` at the start of
  every run (`results/pricing.json`), and `aggregate.py` computes a uniform cost
  per task from the token counts: uncached-input tokens at the prompt rate,
  cache-read tokens at the cheaper cache-read rate, output at the completion
  rate. Same formula for every harness, so cost is comparable.
- **Accuracy** - each task carries a factual anchor (e.g. express 5 compiles
  routes with `path-to-regexp`); a correct, repo-reading answer contains it.
  Signal, not proof.

Fairness: identical base image, and every container gets the same `--cpus` /
`--memory` (default 2 CPU / 4 GB). We do **not** measure image build or install
time - the metric is the app's own launch, not how it got onto the machine.

## Run it

```bash
export OPENROUTER_API_KEY=sk-or-...
npm run bench:isolated             # the one command: full matrix from a clean
                                   #   checkout (wraps run-all.sh; flags pass
                                   #   through after --, e.g. `-- -c`)
```

or, from this directory:

```bash
python3 selftest.py                # runner's own invariants. No docker, no key.
./run-all.sh -c                    # DOCTOR PREFLIGHT: one open probe + one query
                                   #   per harness, no repeats. Run this FIRST.
./run-all.sh                       # all buildable harnesses, 5 cold repeats
./run-all.sh -n 3 opencode codex   # subset, 3 repeats
CPUS=4 MEM=8g ./run-all.sh         # change the shared resource envelope
```

**Always run `./run-all.sh -c` (doctor) before a full run.** It builds each
harness and does ONE diagnostic open probe (full CPU + process-state + wchan
trace) plus ONE cheap query, then prints a pass/fail matrix and the blocking
syscall every harness settles into - so a broken harness (won't open, won't
route) is caught in seconds instead of wasting a 5x credit-spending matrix.
`doctor-summary.py` intersects the settled wchans to surface a universal
ready signal. The doctor grades one real EDIT task, not just a read-only
query: a harness missing its approval flag runs fine and simply never writes,
which is invisible to a comprehension probe and reads as a model failure in
the final report. It also warns when a harness's usage did not come from the
capture proxy, since self-reported token counts are not comparable.

`selftest.py` covers the runner itself rather than any harness - the watchdog
that bounds a silent hang, the tok/s and cache-rate arithmetic, and the token
parsing - so a corrupted metric fails in seconds instead of surviving into a
published table.

Results land in `results/<harness>/run-*.json`; `run-all.sh` finishes by calling
`aggregate.py`, which writes `results/report.md` and prints the tables. This
spends real DeepSeek credits (cheap - small prompts x harnesses x repeats).
`results/` is tracked, not gitignored: raw runs and the report are durable
artifacts, and committing them is how a measurement survives the next full run
(which clears each harness's results dir before re-recording it).

`sypi` **builds from this repository**: run-all.sh hands docker the repo root
as build context, the image runs `npm ci` + `npm run build:packages`, links the
built CLI onto PATH, and registers the checkout as the extension package. The
fork vendors the host under `packages/` and every import resolves there - a
published host plus a git install would measure the pre-fork product. Bare `pi`
still installs the published upstream host at the vendored version: that is the
honest baseline the fork is compared against.

Every run file carries a fingerprint of the harness definition it was recorded
under, and `aggregate.py` folds a run only while that fingerprint still matches
`harnesses.json` - anything else is listed in the report as stale instead of
silently carried forward. Results recorded before the from-source change (which
lack the fingerprint entirely) are therefore invalid on their face: they
measured the published host with git-installed extensions, a product this
repository no longer ships. The `jardopi` row is different in kind: it measures
that pre-fork product **deliberately**, rebuilt from a pinned commit
(`versions.jardopiRef`) so the comparison target cannot drift with the working
tree - a fingerprinted definition, not a leftover.

## Claude Code: env vars only, no translation layer

OpenRouter exposes an Anthropic-compatible `POST /api/v1/messages` endpoint
(verified - it 401s on a keyless request, i.e. it exists), so Claude Code points
at it with **environment variables alone**: `ANTHROPIC_BASE_URL`,
`ANTHROPIC_API_KEY=${OPENROUTER_API_KEY}`, `ANTHROPIC_MODEL`. No LiteLLM, no
format translation. This is still not an Anthropic-endorsed path (routing Claude
Code off Claude models), but it is the real, minimal one.

`ANTHROPIC_BASE_URL` points at the capture proxy, as every harness does - that
is measurement, not translation, and it forwards the request untouched. Because
this endpoint reports cache reads BESIDE `input_tokens` rather than inside it,
`proxy.py` sums them; unnormalized it showed a 489% cache hit rate and billed
every cached token at the uncached price.

## Adding or fixing a harness (data, not code)

`harnesses.json` is the single source of truth for how each CLI is driven:
`interactive` (argv that opens the TUI), `ready` (regex proving it opened),
`headless` (one-shot query argv), `env`, and a `usage` spec (how to pull
tokens/cost from its output). `bench.py` is one generic engine over that file -
adding a harness is a new entry plus a `harnesses/<id>/Dockerfile` that does
`FROM sypi-bench-base` and installs the one CLI.

### Provisional vs verified

Every entry is `"verified": false` until a real successful run confirms its
`ready` regex and `usage` parse. The `ready` patterns especially are best-effort
guesses at each TUI's boot banner. Calibrate one by dumping its raw first paint:

```bash
docker run --rm -e OPENROUTER_API_KEY bench-<id> --calibrate
```

then set the real ready marker as `ready` in `harnesses.json` and flip
`verified` to true once its query numbers come back sane. Entries carrying a
`_note` are the least-certain (`kilo-code` package name/routing, `oh-my-pi`
models.yml schema, `codex`/`crush` flags). **`kimi-code` is the likeliest
holdout**: install is confirmed, but a headless flag and OpenAI-compatible
routing to a non-Moonshot model are unconfirmed - if it can't be pointed at
deepseek fairly, its image build/run fails and `run-all.sh` skips it (a build
failure never aborts the rest of the suite).

## Status

Built and validated at the code level (Python compiles, the aggregator produces
correct tables, JSON/format checks green). No full Docker pass has been run yet,
so the provisional `ready` regexes and usage-parse specs are expected to need
one calibration round against real output.
