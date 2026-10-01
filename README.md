# SyPi

SyPi is under development. This checkout contains runtime, client, and TUI
foundations, plus a private compiled package artifact. It has no runnable
application entry point, installer, or release package, and does not yet adopt
existing user data, provide protected-service operation, or offer full
security support.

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

Use Node.js 22.23.2 or newer in the Node 22 line, with SQLite 3.51.3. Prepare
the qualified SyTUI bundle supplied by the project owner, install the locked
dependencies, compile, and create the private package archive:

```sh
npm run setup -- --sytui-bundle /path/to/qualified-sytui-bundle
npm ci
npm run build
```

`setup` verifies the bundle and copies only the pinned runtime and consumer-test
archives into ignored `.cache/`; it does not install or build anything. `build`
emits production JavaScript and creates `.cache/package/sypi-0.5.0.tgz`. The
archive includes the compiled client, protocol, runtime, TUI UI, and their
required private runtime dependency closure, including license notices. Tests,
benchmarks, and the component-testing package are not part of that closure.
This is a private code artifact, not a runnable app or release package. Startup
never builds, installs, or runs checks.

`npm run check` runs the root typecheck, lint, and format checks; it is not an
application build. Run a literal TypeScript test selection through the
maintained runner:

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
