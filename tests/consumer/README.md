# Packed SyTUI consumer

This maintained contributor fixture exercises the public TSX path through
`sytui`, `sytui/ui`, the `sytui` JSX runtime, and `@sytui/testing`. It renders a
controlled Composer with an updating AgentStream, then checks visible text,
focus, resize, keyboard/pointer submission, native-backed output, and renderer
disposal. The installed `@sytui/testing` README documents `testRender`, its
`renderer.user` events, semantic screen/focus queries, and caller-owned
disposal.

## Reproduction prerequisites

- Use the offline package closure pinned to SyTUI source revision
  `93cd3eeee59a3675a93bcafdf7ec0cd86caff5e8` and manifest SHA-256
  `f71999242fc9a747a08d6bd42a7476b156ad9865239b378161ad4912ff5756c4`, not
  workspace source aliases.
- Use Node 22 with the matching darwin-arm64 Node-API artifact
  (`2e30add957a2831cf4b7bb7f32353a44e4d5a6b8956beea836a6310387461666`) and
  attestation (`c716b2bcef7daffe2b2e0244d60cb44441f40697cd48d19d046e2d9423b467e9`)
  from that same artifact set. This case is scoped consumer evidence, not a
  whole-framework or all-platform qualification.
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
