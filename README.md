# SyPi

SyPi is under development. This checkout now has a private compiled native TUI
entry point and local runtime for profile editing, authenticated local-socket
requests, and user-approved workspace file edits. It has no installer or
release package, does not adopt existing user data, and does not claim
protected-service operation or full security support.

## Current source

- `packages/runtime/src/` owns profile resolution and private profile/session
  views, submission admission, the SQLite journal, local socket dispatch, and
  managed file tools.
- `packages/client/src/` authenticates to the local runtime and projects its
  event and profile views for the client.
- `apps/tui/src/main.tsx` launches the compiled SyTUI client against that
  runtime; `apps/tui/src/` also contains the session shell, profile editor,
  and explicit file-approval view.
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
This is a private code artifact, not a release package. Startup never builds,
installs, or runs checks.

## Run the compiled private app

The app requires a pre-created owner-only state directory outside the workspace.
It stores profiles and session views there and creates the SQLite journal on
first launch; it does not migrate or resume prior producer work. Create a new
directory with mode `0700`, then build the compiled package using the commands
above. For example:

```sh
mkdir -p "$HOME/.local/state"
mkdir -m 700 "$HOME/.local/state/sypi"
node dist/apps/tui/src/main.js \
  --state-directory "$HOME/.local/state/sypi" \
  --workspace "$PWD" \
  --allow-files allowed \
  --fixture-provider
```

The state directory must remain outside the workspace and must already exist.
`--fixture-provider` explicitly loads the contributor fixture from this
checkout, labels it `Deterministic private fixture · no network`, and injects
its fetch boundary; it never calls a live or paid provider. The fixture uses
Node's built-in TypeScript stripping and is not included in the default runtime
artifact or packed consumer. Without that flag, the session composer stays
unavailable because no live provider is configured.

The runtime can also run separately without a terminal UI. Start it in one
terminal, then attach the compiled client in another:

```sh
node dist/packages/runtime/src/main.js \
  --state-directory "$HOME/.local/state/sypi" \
  --workspace "$PWD" \
  --allow-files allowed \
  --fixture-provider

node dist/apps/tui/src/main.js \
  --socket-path "$HOME/.local/state/sypi/runtime.sock" \
  --user-credential "$HOME/.local/state/sypi/runtime-user.token"
```

The headless runtime prints its socket and user-token paths, never token
contents. On shutdown it waits for admitted work to settle before releasing
socket and journal ownership; pending approval is not automatically accepted.

To grant model reads and edits for one workspace-relative directory, pass
`--allow-files <relative-dir>`. This does not approve edits: each requested file
change still requires an explicit user decision in the terminal UI. The private
socket separates user, model, and plugin principals, but it is not a boundary
against malicious software running as the same OS account. Native local sockets
currently require POSIX support.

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
