# Packed SyTUI consumer

This maintained contributor fixture exercises the public TSX path through
`sytui`, `sytui/ui`, the `sytui` JSX runtime, and `@sytui/testing`. It renders a
controlled Composer with an updating AgentStream, then checks visible text,
focus, resize, keyboard/pointer submission, native-backed output, and renderer
disposal. The pinned public SDK also has a separate packed-consumer
qualification for Composer Submit/Cancel action styling; see the scope limits
below. The installed `@sytui/testing` README documents `testRender`, its
`renderer.user` events, semantic screen/focus queries, and caller-owned
disposal.

## Reproduction prerequisites

- Use the offline package closure pinned to SyTUI source revision
  `1dfb7df5f6714263c79f1a909d2570b2fc2c9f17` and manifest SHA-256
  `9584588cb74164aa0c1ad7d7254a01f621ba30aa982c422212652095d1450dfb`, not
  workspace source aliases.
- Use Node 22.23.2 with the matching darwin-arm64 Node-API 4 artifact
  (`80b19b02b7cc2bb8852067c7d51f88e34d0cdf5e3cea21922099d35ba483b92d`) and
  attestation (`98ed4fbac8e15bbfc2bac39977785d04190e5da559fdbd5b0b64c1f93885ae54`)
  from that same artifact set. The separate Composer qualification covers
  Submit/Cancel glyphs, caller-theme aliases, unchanged geometry and interaction
  policy, and native pointer activation only. It does not qualify keyboard
  eligibility, native authority, Linux or Windows, performance, or release
  readiness.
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

A settled Stop with known effects renders `Stopped` and persists `stopped`, while
the transcript labels its cancelled entry `Assistant · stopped` (SYPI-417,
SYPI-486). Unknown effects must remain visibly distinct. The Stop consumer also
checks pending acknowledgement, abort delivery, unchanged file bytes, preserved
draft, original effect receipts, and reopen without producer replay.

In Full and Minimal, Escape dismisses an open dialog or overlay first; otherwise
it stops the running task, including from Minimal's Menu and approval view.
Stop remains a separate keyboard- and pointer-accessible action. After a matching
task terminal clears an automatically opened file approval, the session returns.
Toolbar views publish their active state through public selected semantics as well
as visual styling, never by disabling the active button. Repeated Profiles →
Session → Profiles pointer navigation and reselecting the active view remain usable.
Closing Profiles is complete when the session input returns and the old editor
is absent, not when the Profiles button becomes enabled.

The installed-package case `one private package launches either selected SyTUI presentation`
checks Full and Minimal with both Enter and Control+Enter submission settings.
Its native readiness check requires Full's `<> Synthryn Workspace` brand header
(SYPI-244), or Minimal's `Menu`, alongside the connected session and submission
hint. The package and runtime commands retain their SyPi names; those names are
not Full's visible brand header.
