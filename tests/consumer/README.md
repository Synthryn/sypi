# Packed SyTUI consumer

This maintained contributor fixture exercises the public TSX path through
`sytui`, `sytui/ui`, the `sytui` JSX runtime, and `@sytui/testing`. It renders a
controlled Composer with an updating AgentStream, then checks visible text,
focus, resize, keyboard/pointer submission, native-backed output, and renderer
disposal. It does not qualify every Composer action style or physical-terminal
output. The installed `@sytui/testing` README documents `testRender`, its
`renderer.user` events, semantic screen/focus queries, and caller-owned
disposal.

## Reproduction prerequisites

- Use the offline package closure pinned to SyTUI source revision
  `ede88d3de1f5995e142fdbc54bcb124ee4b2a627` and manifest SHA-256
  `ffd03ca2381b72b06d93e8856145d9699c96ec3525f7e1190fbdae31cbebdac7`, not
  workspace source aliases.
- Use Node 22.23.2 with the matching darwin-arm64 Node-API 4 artifact
  (`fdae8cd0937f9b9a6ec3665871c5966ba43e384913e96a1a97d30bc5bb2b2b68`) and
  attestation (`0188c2f2c92c22d1e1edbd07be0b1c3c8e8f833afb9d4b69d6905b667eb96d6d`)
  from that same artifact set. The React SDK uses React `19.3.0`,
  react-reconciler `0.34.0`, scheduler `0.28.0`, @types/react `19.3.0` and
  csstype `3.2.3`. Runtime React packages are bundled in the SyPi archive;
  strict-TSX consumers supply the type packages themselves.
  Set `jsxImportSource` to `@sytui/react` for React-authored trees and import
  `createRoot` and components from `@sytui/react`; existing `sytui` JSX remains
  supported. React owns reconciliation; the same native host owns rendering.
  This pin does not qualify Linux, Windows, performance or release readiness.
- Compile both fixture files as ESM TSX with the `sytui` JSX runtime and
  `rewriteRelativeImportExtensions`; keep emitted files outside this checkout.
- Run the emitted built-in Node test from that installed consumer. Do not
  replace the native session with a fake backend or encode renderer mutations
  in the fixture.

## Artifact admission and evidence limits

Use the documented SyTUI local-bundle admission command before installing the
consumer closure. The component renderer exposes no artifact-identity override.
A mismatch proof belongs at that admission boundary: on a separate complete
frozen checkout copy, offer a mismatched native attestation identity while
preserving the valid native binary, require refusal with no bundle output, then
restore the matching identity and require the same closure to be admitted.
Never mutate accepted artifacts for this negative control. This is an identity
check, not qualification of a second ABI release.

The `.native-test.ts` filename keeps this Node-only prepared-native fixture out
of ordinary Vitest discovery and the changed-test Vitest route. Run only the
emitted native consumer case:

```sh
node --test --test-concurrency=1 \
  --test-name-pattern='^public consumer survives input resize and disposal$' \
  "$EMITTED_CONSUMER/sytui-consumer.native-test.js"
```

The caller enforces a 180-second outer deadline, isolates HOME/TMPDIR, and binds
source, emitted output, package/native hashes, and cleanup to the candidate.
Headless disposal does not prove physical terminal restoration or other-host
support.

## Private runtime fixtures

Private-runtime fixtures create temporary state beneath `realpathSync(tmpdir())`;
the private store rejects symlinked path ancestors, including macOS `/tmp`.
Destination, Stop and disconnect scenarios share `tests/helpers/native-workspace.ts`
to wait for source notifications and settled native rendering with a bounded
diagnostic, re-checking notifications received during an in-flight render check.
Assert semantic interaction targets and runtime effects rather than generated
command IDs, which may change between rendered frames.

Discard completes the guarded whole-profile editor lifetime: require a null draft
guard and the restored configured destination, then reopen the editor and verify
the saved follow source (SYPI-479). Wait for the connected editor to load before
editing or creating profiles; native input completion does not acknowledge remote
loading.
Save also completes the guarded draft. Close remains available after completion;
reopen before making another edit. Native readiness barriers must observe the
guarded editor operation and settled UI, not the legacy `loadDraft`/`saveDraft`
methods or renderer idling alone. Use `waitForNativeWorkspace` for source-driven
I/O completion so a notification during a pending native render is not lost.
Saved-profile selection uses the same source-driven readiness barrier, including
after reopening the runtime. The Context preference loader must not open a
competing draft while the whole-profile editor owns its guarded read.

A settled Stop with known effects renders `Stopped` and persists `stopped`, while
the transcript labels its cancelled entry `Assistant · stopped` (SYPI-417,
SYPI-486). Unknown effects must remain visibly distinct. The Stop consumer also
checks pending acknowledgement, abort delivery, unchanged file bytes, preserved
draft, original effect receipts, and reopen without producer replay.

Quit keeps this client's admitted queue submissions alive through their terminal
notifications, not just the submission RPC acknowledgement. Read and edit consent
that arrives during shutdown is denied without stranding the turn; an old attached
client's approval notice cannot deny another client's later approval. The private
slice explicitly consents to the read before exercising quit-before-edit.

In Full and Minimal, Escape dismisses an open dialog or overlay first; otherwise
it stops the running task, including from Minimal's Menu and approval view.
Stop remains a separate keyboard- and pointer-accessible action. After a matching
task terminal clears an automatically opened file approval, the session returns.
Toolbar views publish their active state through public selected semantics as well
as visual styling, never by disabling the active button. Repeated Profiles →
Session → Profiles pointer navigation and reselecting the active view remain usable.
Closing Profiles is complete when the session input returns and the old editor
is absent, not when the Profiles button becomes enabled.

The installed-package cases `private package full first use and turn approval stop quit parity`
and `private package minimal first use and turn approval stop quit parity` install the
same prepared archive offline into isolated prefixes. Each starts with fresh runtime
state and checks the starter, import and blank choices in the installed UI before
selecting Blank (Full) or General (Minimal) and skipping optional setup. Restarting
the installed runtime and client must show the same selected profile without first use.
Both Enter and Control+Enter submission settings remain covered. Native readiness
requires Full's `<> Synthryn Workspace` brand header (SYPI-244), or Minimal's `Menu`,
alongside the connected session and submission hint. The package and runtime
commands retain their SyPi names; those names are not Full's visible brand header.
After the CLI and profile checks, a separate fresh runtime seeds the synthetic
offline provider. Initial “Jump right in” retains its explicitly bound Default
profile; newly created starter profiles are intentionally unbound. Each installed
presentation submits a real turn, displays and accepts a file-read approval, and
renders the completed answer. A second streaming turn is
stopped with Escape: the provider observes abort and the runtime emits `stopped`.
Both modes must emit exactly `completed`, then `stopped`, preserve workspace bytes,
quit without forced termination, restore terminal modes and reap their PTY client.
This does not qualify live provider interoperability or the separate live command
collision disclosure blocked by SYTUI-3129.

Prepare with `pnpm run build`, then run the same Node runner as CI:

```sh
npm_execpath=/path/to/node/lib/node_modules/npm/bin/npm-cli.js \
  SYPI_PACKED_PACKAGE=.cache/package/sypi-0.5.0.tgz \
  node --test --test-concurrency=1 tests/consumer/build-package.test.mjs
```

Use a 180-second outer deadline and provide `npm_execpath` pointing to the
prepared npm CLI when running outside npm.
Build snapshots must contain a real copied `node_modules` directory, not a symlink:
npm packing does not bundle the runtime dependency closure through that symlink.

## Historical forward reopen (local-only)

`private-forward-reopen.test.mjs` opens a real historical package's stored state
with the candidate and asserts profile/history retention without replaying work.
The Linux qualification job currently prepares only the candidate archive: it has
no independently prepared, hash-bound historical baseline package or baseline
artifact input. This case therefore remains local-only; using the candidate twice
would not prove forward compatibility.

Current session preferences advance the journal to format8. Temporary-store
migration and catalogue evidence does not qualify a historical packed forward
reopen or Linux distribution. Older binaries must refuse format8; no automatic
store downgrade is supported. A new hash-bound baseline/candidate proof is needed
before extending the historical qualification below.

The historical baseline for same-format v6 forward reopen is dev revision
`09cdada3560616cfba65757387430641b2076729`. This qualification preserves
existing v6 state across the customization cutover; it does not prove v5 migration.
Prepare the baseline in a separate detached worktree, install its pinned offline
dependency closure, and run its canonical build/pack:

```sh
git worktree add --detach .cache/forward-baseline 09cdada3560616cfba65757387430641b2076729
# In that worktree, prepare .cache/sytui from the matching admitted SDK bundle.
pnpm install --frozen-lockfile --offline --ignore-scripts
pnpm run build
```

Use prepared Node 22.23.2 for both builds. Build the candidate separately with
`pnpm run build`; each archive is emitted at `.cache/package/sypi-0.5.0.tgz`
inside its own worktree. Supply canonical absolute paths and actual SHA-256
identities (`shasum -a 256 <archive>`):

```sh
SYPI_BASELINE_ARCHIVE=/absolute/historical/sypi-0.5.0.tgz \
SYPI_BASELINE_ARCHIVE_SHA256="$BASELINE_SHA256" \
SYPI_CURRENT_ARCHIVE=/absolute/candidate/sypi-0.5.0.tgz \
SYPI_CURRENT_ARCHIVE_SHA256="$CANDIDATE_SHA256" \
timeout --signal=TERM --kill-after=10s 120s \
  node --test --test-concurrency=1 tests/consumer/private-forward-reopen.test.mjs
```

Use prepared Node 22.23.2; set `BASELINE_SHA256` and `CANDIDATE_SHA256` from the
prepared archives. On macOS, use the installed GNU `timeout` equivalent. Keep
baseline and candidate identities distinct in qualification evidence; archive
hashes bind the inputs, not release approval.
