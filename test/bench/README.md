# bench (T-318) — cross-harness benchmark sandbox

A controlled benchmark comparing jardopi against other agent CLIs (Pi, opencode,
Claude Code) on identical work. Every harness is driven through the SAME
binary-agnostic pty rig bench owns (`harness/driver.ts`): spawn any command at a
fixed geometry, drive the identical prompt, read the screen grid, and time
events off what a user would actually see settle (a `waitFor` poll, never a
sleep). Opt-in infra — its own `npm run bench` script, NEVER part of
`npm run check`. Fully self-contained under `test/bench` — no dependency on any
other test tier — so it can run standalone (see the isolated Docker image,
below).

## Run

```bash
npm run bench                    # mock mode: jardopi-vs-jardopi baseline (no key, deterministic)
BENCH_LIVE=1 npm run bench       # add real Pi / opencode / Claude, each skipped if its binary/key is absent
BENCH_MODEL=<ref> npm run bench  # model the "pi" live harness drives (default: openrouter/deepseek/deepseek-v4-flash)
BENCH_JSON=1 npm run bench       # machine-readable JSON instead of the markdown table
BENCH_REPEAT=3 npm run bench     # N samples per (harness, task) for variance
```

Options are env vars, not flags: the bench runs through **vitest** (not tsx) so
the pty driver's `@xterm/headless` import resolves to the package's ESM build
via vite's resolver, which keeps the bench dependency-free. vitest owns the CLI
argv, hence `BENCH_*` env.

### Isolated Docker run (T-370)

`Dockerfile.bench` (repo root) builds a standalone image that runs only this
suite — no dev shell, no other extensions' deps. It reads `OPENROUTER_API_KEY`
from the environment (never baked into the image) and drives the live `pi`
harness against `BENCH_MODEL` (OpenRouter DeepSeek v4 Flash by default) over the
fixed task set in `tasks.ts`, recording startup (`ttfpMs`), time-to-first-token
(`firstResponseMs`), and token count per task:

```bash
docker build -f Dockerfile.bench -t jardopi-bench .
docker run --rm -e OPENROUTER_API_KEY=sk-or-... -e BENCH_LIVE=1 jardopi-bench
```

Omit `-e BENCH_LIVE=1` (or the key) to fall back to the deterministic mock-only
run — useful to smoke-test the image itself without spending API credits.

## What it records

Per (harness x task): time-to-first-paint (spawn -> first byte), keystroke ->
first-response latency, wall-clock to task-done (detected by a screen predicate),
and token/cost scraped from the harness UI when it surfaces them (`—` when it
does not — honest absence, never a fabricated 0). Output is a markdown or JSON
table.

## Tasks + harnesses

- `tasks.ts` — 2-3 canned prompts run identically everywhere (a trivial greeting,
  a one-tool-call file read, an arithmetic turn). Each asks the model to print a
  fixed `BENCH_DONE` sentinel last, so the same done-predicate works for the mock
  model (its canned reply contains it) and a real model (it is told to print it).
- `harnesses.ts` — the roster. `jardopi-mock` (mode "mock") is the deterministic
  self-vs-self baseline: it uses the bench-owned `harness/fixtures.ts` glue
  (throwaway agent dir, jardopi seeded, model pointed at the local
  `harness/mock-model.ts` server), so it needs no key and no network. `pi` /
  `opencode` / `claude` (mode "live") are gated by a `which`-check and/or an env
  key and skipped gracefully when absent; `pi`'s model is `BENCH_MODEL` (default
  OpenRouter DeepSeek v4 Flash).
- `harness/` — the bench-owned pty rig + mock model server + fixture glue
  (`driver.ts`, `mock-model.ts`, `fixtures.ts`). Ported from the (now-removed)
  e2e user tier, trimmed to what bench actually calls, so this whole suite has
  no dependency on any other test tier and can run standalone.

## Runs in mock mode / needs live binaries

- **Mock mode (default, runs in the gate/skeleton):** only `jardopi-mock`. Fully
  deterministic; the reply streams in one burst so first-response and wall-to-done
  coincide (there is no model think-time to measure) — honest for a baseline.
- **Live mode (`--live`):** `pi` needs `OPENROUTER_API_KEY`; `opencode` and
  `claude` need their binary on PATH and their own auth. Their `ready`/`done`
  screen predicates are **provisional** — a low-bar first-paint check and the
  `BENCH_DONE` sentinel — until calibrated against the running binary. They exist
  so the matrix is ready to extend, not a claim they are tuned. Live runs make
  real API calls (cost, real accounts), so they never run under the default.
