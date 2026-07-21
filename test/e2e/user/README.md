# e2e user tier (T-344) — Playwright-style pty driver

A full user-simulation e2e tier: a real `pi` child is spawned in a pseudo-terminal
at a fixed geometry, driven like a person at the keyboard, and asserted on the
`@xterm/headless` screen grid. Runs via `npm run test:e2e:user` — its own vitest
config (`vitest.e2e.user.config.ts`), **never** part of `npm run check`.

## Files

- **`driver.ts`** — `TerminalSession`, the terminal-automation kit. Imports ZERO
  project code (only `node-pty` + `@xterm/headless`) so it is extractable to its
  own repo. API: `TerminalSession.start(opts)`, then `type` / `press(key)` /
  `send(bytes)` / `paste` / `mouse(col,row)` / `resize(cols,rows)`;
  `screen()` / `viewport()` / `snapshot({redact})` (volatile cells redacted);
  `waitFor(pred,{timeoutMs,intervalMs})` / `waitForText(sub)` (poll, never sleep);
  `bytes()` (raw log); `dispose()` (kill → SIGKILL fallback). `KEYS` maps named
  keys to their raw bytes (same values as the in-process board harness, plus
  control keys). `normalizeScreen(screen, extra?)` redacts cost/tps/elapsed/
  spinner/context-%/temp-paths for stable snapshots.
- **`mock-model.ts`** — `startMockModel(responder?)`, a local Anthropic-Messages
  SSE server with canned, deterministic replies. Also boundary-clean. The mock
  tier points the session at it via a `models.json` custom provider.
- **`fixtures.ts`** — the project glue (knows jardopi's on-disk layout as plain
  paths/JSON, imports no project code): `seedAgentDir` builds a throwaway
  `PI_CODING_AGENT_DIR` (symlinks `core/`, `node_modules/`, chosen extensions;
  seeds `models.json`, jardopi state + profile, `tasks/`); `startPiSession`
  spawns pi tracked for teardown; `killAllSessions` is the orphan-pty backstop;
  `writeArtifacts` dumps a failing session's final screen + byte log to the
  gitignored `.artifacts/` dir; `hasOpenRouterKey` gates Tier-C.

## Specs

- **`commands-ux.spec.ts`**, **`tasks-profile.spec.ts`** — two Part-1 board walks
  transcribed from `E2E-TESTING.md` (`/effort` picker + fast-path; `/tasks board`
  Kanban + `/profile` board). Mock model, `retry: 0`.
- **`real-model.spec.ts`** — Tier-C, `describe.skipIf(!OPENROUTER_API_KEY)`: same
  driver, real OpenRouter model (cheapest, `maxTokens` clamped, wall-clock cap,
  `retry: 1`), asserting a single UI invariant — never model prose.
- **`boundary.spec.ts`** — static guard that the kit files import no project code.

## Reliability rules

`waitFor` polls (50 ms), no fixed sleeps; snapshots redact volatile cells; retry
0 for mock / 1 for real; failure artifacts land in `.artifacts/` (gitignored). pi
cold-starts in ~4 s under jiti, so the spawn timeout is generous and one session
is reused per spec file where safe.
