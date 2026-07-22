# bench (T-318) — cross-harness benchmark sandbox

A controlled benchmark comparing jardopi against other agent CLIs (Pi, opencode,
Claude Code) on identical work. Every harness is driven through the SAME
binary-agnostic pty rig the e2e user tier ships (`../e2e/user/driver.ts`): spawn
any command at a fixed geometry, drive the identical prompt, read the screen
grid, and time events off what a user would actually see settle (a `waitFor`
poll, never a sleep). Opt-in infra — its own `npm run bench` script, NEVER part
of `npm run check`.

## Run

```bash
npm run bench                    # mock mode: jardopi-vs-jardopi baseline (no key, deterministic)
BENCH_LIVE=1 npm run bench       # add real Pi / opencode / Claude, each skipped if its binary/key is absent
BENCH_JSON=1 npm run bench       # machine-readable JSON instead of the markdown table
BENCH_REPEAT=3 npm run bench     # N samples per (harness, task) for variance
```

Options are env vars, not flags: the bench runs through **vitest** (not tsx) so
the pty driver's `@xterm/headless` import resolves to the package's ESM build via
vite's resolver — the same runtime the e2e user tier already depends on — which
keeps the bench dependency-free. vitest owns the CLI argv, hence `BENCH_*` env.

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
  self-vs-self baseline: it reuses the e2e `fixtures.ts` glue (throwaway agent
  dir, jardopi seeded, model pointed at the local `mock-model.ts` server), so it
  needs no key and no network. `pi` / `opencode` / `claude` (mode "live") are
  gated by a `which`-check and/or an env key and skipped gracefully when absent.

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
