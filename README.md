# SyPi

SyPi is under development. This checkout now has a private compiled native TUI
entry point and local runtime for profile editing, authenticated local-socket
requests, workspace reads and edits, and separately granted user-approved file
creation and replacement. It has no installer or release package, does not
adopt existing user data, and does not claim protected-service operation or
full security support.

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
the SyTUI bundle pinned to source revision
`1dfb7df5f6714263c79f1a909d2570b2fc2c9f17`, with manifest SHA-256
`9584588cb74164aa0c1ad7d7254a01f621ba30aa982c422212652095d1450dfb`. Its
darwin-arm64 native artifact SHA-256 is
`80b19b02b7cc2bb8852067c7d51f88e34d0cdf5e3cea21922099d35ba483b92d`, with
attestation SHA-256
`98ed4fbac8e15bbfc2bac39977785d04190e5da559fdbd5b0b64c1f93885ae54`. This
pin has scoped packed-consumer Composer action-style qualification for Submit
and Cancel presentation, unchanged geometry and interaction policy, and native
pointer activation on macOS arm64 with Node 22.23.2. It does not qualify root
readiness, Linux or Windows, keyboard eligibility, native authority,
performance, or publication. Install the locked dependencies, compile, and
create the private package archive:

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
The private archive installs local `sypi` and `sypi-runtime` commands; it is not
a public release package. Startup never builds, installs, or runs checks.

## Run an isolated private demo

After the build above, create a fresh demo folder outside the checkout. Its
owner-only state and workspace directories are siblings, and the fixture's
expected starting file is created only inside that new workspace:

```sh
umask 077
demo_root=$(mktemp -d /tmp/sypi-demo.XXXXXX)
demo_root=$(cd "$demo_root" && pwd -P)
mkdir -m 700 "$demo_root/state" "$demo_root/workspace"
mkdir -m 700 "$demo_root/workspace/allowed"
printf 'before\n' > "$demo_root/workspace/allowed/notes.txt"
printf 'Demo folder: %s\n' "$demo_root"
```

Resolving the new folder with `pwd -P` matters because `/tmp` may be a
symlink: the runtime requires physical paths for its private state checks. Keep
the printed path if you want to reopen this demo later; use the same state and
workspace paths to revisit saved profiles and session views. A restart does not
automatically resume or replay prior producer work. To use a different state
location, pre-create an owner-only directory with mode `0700` outside the
selected workspace and replace `$demo_root/state` in the commands below with
that path. Existing data is not migrated.

To use the installed commands from the private archive, create an isolated
prefix and install the local archive without registry access or lifecycle
scripts. Run this from the repository root after the build above:

```sh
mkdir -m 700 "$demo_root/private-prefix"
npm install --offline --ignore-scripts \
  --prefix "$demo_root/private-prefix" \
  "$PWD/.cache/package/sypi-0.5.0.tgz"
```

The installed `sypi` command starts the client and runtime together. For a
separate runtime, start `sypi-runtime` in one terminal and attach `sypi` from
another. Use the same state and workspace arguments as the checkout commands
below, or these installed equivalents:

```sh
"$demo_root/private-prefix/node_modules/.bin/sypi" \
  --state-directory "$demo_root/state" \
  --workspace "$demo_root/workspace"
```

```sh
"$demo_root/private-prefix/node_modules/.bin/sypi-runtime" \
  --state-directory "$demo_root/state" \
  --workspace "$demo_root/workspace"
```

```sh
"$demo_root/private-prefix/node_modules/.bin/sypi" \
  --socket-path "$demo_root/state/runtime.sock" \
  --user-credential "$demo_root/state/runtime-user.token"
```

The packaged commands require Node.js 22.23.2 in the Node 22 line. Installed
command verification currently covers macOS arm64 only, not every POSIX or
Windows platform. The development fixture provider is checkout-only and is not
included in the archive; without an explicitly configured provider, the
composer is unavailable.

Choose either launch mode. For a single-process native TUI launch:

```sh
node dist/apps/tui/src/main.js \
  --state-directory "$demo_root/state" \
  --workspace "$demo_root/workspace" \
  --allow-files allowed \
  --fixture-provider
```

Or run the headless runtime in one terminal, then attach the compiled TUI from
another. In the second terminal, set `demo_root` to the printed physical path
before running the attach command:

```sh
node dist/packages/runtime/src/main.js \
  --state-directory "$demo_root/state" \
  --workspace "$demo_root/workspace" \
  --allow-files allowed \
  --fixture-provider
```

```sh
node dist/apps/tui/src/main.js \
  --socket-path "$demo_root/state/runtime.sock" \
  --user-credential "$demo_root/state/runtime-user.token"
```

`--allow-files <relative-dir>` grants workspace-relative reads and edits;
`--allow-file-writes <relative-dir>` grants writes separately. Omit either flag
to leave that grant absent. Passing both for the same directory keeps them as
separate grants; attach mode cannot add runtime grants. Each edit, create, or
replace still needs its own explicit approval. Creation refuses an existing
target. Replacement requires explicit overwrite approval for the exact target
and unchanged expected contents or revision; a stale replacement is refused.
These are managed-file checks, not an OS boundary against other software
running as the same account.

### Choose the terminal presentation

Launch mode and presentation are separate choices: the combined command starts
the runtime and TUI together, while attach mode connects a TUI to a separately
running runtime. Add `--ui full` or `--ui minimal` to the TUI command in either
mode. Full is the default, so omitting `--ui` is equivalent to `--ui full`.
Selection applies only to that invocation; SyPi does not save a presentation
preference.

Full and Minimal are native views in the same SyTUI-based installation. They use
the same runtime behavior, profile and session state, and permission checks;
choosing a presentation does not select a separate runtime or grant different
permissions.

Presentation polish is still in progress, and physical-terminal qualification
is not complete. Approval layout and composer keyboard focus remain areas of
work, so these selectable presentations should not be treated as finished UI.

`--fixture-provider` loads the explicitly labelled `Deterministic private
fixture · no network` from this checkout. The first submission follows a
fixed script that reads `allowed/notes.txt` and requests a scripted edit,
regardless of the text you enter; later fixture responses are scripted too.
Restarting the runtime resets that script. It does not call the write tool or
create files, even when a separate write grant is supplied. This is a local
fixture, not a live or free-form model conversation, and it is not included in
the default runtime artifact or packed consumer. Without the flag, the
composer is unavailable because no live provider is configured. Reads and
edits are limited to the workspace-relative `allowed` directory, and each
requested edit still requires your explicit approval in the TUI. The headless
runtime prints its socket and user-token paths, never token contents. On
shutdown it waits for admitted work to settle before releasing socket and
journal ownership; pending approval is not automatically accepted. The private
socket separates user, model, and plugin principals, but is not a boundary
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
