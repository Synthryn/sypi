# SyPi

SyPi is under development. This checkout contains runtime, client, and TUI
foundations, but no runnable application, installer, or release package. It
does not yet adopt existing user data, provide protected-service operation, or
offer full security support.

## Current source

- `packages/runtime/src/` contains profile resolution and an in-memory draft
  catalog with create/copy/save, submission admission, a candidate SQLite
  journal, and bounded file read/search helpers.
- `packages/client/src/` projects runtime event history into client snapshots.
- `apps/tui/src/` contains the SyTUI client workspace, session shell, and
  profile editor; it is not an application entry point.
- `packages/protocol/src/` defines event, handshake, RPC-envelope, and session
  contracts.
- `apps/tui/src/**/*.native-test.ts` contains native-backed TUI cases;
  `tests/platform/` contains narrow synthetic OS probes. Neither is broad
  platform or security support.

## Development checks

Use Node.js 22.23.2 or newer. `npm run check` runs the root typecheck, lint, and
format checks; it is not an application build. Run a literal TypeScript test
selection through the maintained runner:

```sh
node scripts/test.mjs \
  --files packages/runtime/src/profiles/drafts.test.ts \
  --process-scope group \
  --deadline-ms 120000
```

`--case` optionally selects one exact, fully qualified test name. Ordinary
in-repository TypeScript tests do not need `--external-inputs`; prepared
external compiled inputs need a reviewed closure. See
[CONTRIBUTING.md](CONTRIBUTING.md) for selected tests and native evidence.
