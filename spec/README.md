# spec/

One normative file per externally observable contract. A contract is
externally observable when changing it can break an extension author, a
user's on-disk state, a script driving the CLI, or a downstream package.
Everything else is implementation and belongs in code, not here.

`major.minor` of the product version names exactly one immutable spec set.
`patch` names a build of that set. A build that changes no spec revision is
a patch; a compatible revision change is a minor; a breaking one is a major.
During `0.x` a breaking spec change may land at a minor. `1.0.0` is the
deliberate release that freezes the extension API with every spec active.

## What belongs here

A file earns a place when all three hold:

- Something outside this repository can observe it: an extension author,
  a file already written into a user's home, a script parsing project output,
  or a package installed from the registry.
- It exists today, or shipping behavior requires it. Speculative contracts
  for subsystems that have not been built do not get a file.
- Breaking it has a remedy a reader needs stated in advance.

## What does not belong here

- Internal module layout, import boundaries, and core structure. Those are
  enforced by the boundary linter, not published as a contract.
- The command and tool surface rendered inside the terminal session. It is
  user-facing, but no script drives it; it is documented on the docs site.
- Anything owned by an inherited package under `packages/` beyond its
  published package surface. Its internals carry a third party's copyright,
  credited under its own license, and are not this project's contract to make.
- A standalone CLI contract. `scripts/build-binaries.ts` builds a `sypi`
  executable, but no release has shipped one and its flags have never been
  frozen. A `cli.md` gets written when a script can depend on that surface,
  not before.

## Current set

| File                  | Covers                                             | Status      |
| --------------------- | -------------------------------------------------- | ----------- |
| `browser-runtimes.md` | optional browser artifacts and runtime policy      | provisional |
| `extension-api.md`    | how an extension is declared, loaded, activated    | provisional |
| `extension-index.md`  | the published extension index document             | provisional |
| `remote-api.md`       | the paired remote control API                      | provisional |
| `state-layout.md`     | every path written into a user's home              | provisional |
| `profile.md`          | the profile document's fields and precedence       | provisional |
| `packages.md`         | published package names, entry points, versions    | provisional |
| `sytui/manifest.json` | the SyTUI semantic contract and conformance corpus | provisional |

`provisional` is honest, not decorative. Every file in the initial set was
derived from what the tree observably does today plus current shipping
behavior. They are not speculative designs. The core-absorption
work redraws several of these boundaries, and each provisional file says in
its own text which parts are expected to move. A short truthful spec set
beats a long speculative one.

## Revisions

`manifest.json` records, per file, a monotone integer `revision`, the
`sha256` of the file's bytes, whether the last revision bump was
`compatible` or `breaking`, and an audit trail of editorial re-locks.

Changing a file's normative content means bumping its `revision` and
re-locking its hash. Run:

```
npm run spec:relock -- <file>
```

with no reason, and the tool refuses: a revision bump is a decision, and it
wants the classification. Pass `--breaking` or `--compatible`.

Run the formatter before re-locking. The formatter reflows Markdown tables,
so locking first and formatting second leaves every hash stale.

## Editorial re-lock

A typo fix, a reflow, a broken link, or a clarification that changes no
normative meaning changes the bytes without changing the contract.
Bumping `revision` for them would lie to a downstream reader who diffs
revisions to find real changes.

For those, re-lock the hash without touching the revision:

```
npm run spec:relock -- <file> --editorial "fixed a typo in the refusal wording"
```

The reason is mandatory and is appended to that file's `editorial` array
along with the exact `from` and `to` hashes. The chain is contiguous: each
entry's `from` must be the previous entry's `to`, and the last entry's `to`
must be the file's current hash. The checker verifies this, so an editorial
re-lock cannot hide a normative change from review. The diff and its stated
reason remain next to each other.

## Checking

`npm run spec:check` verifies the manifest against the tree and against the
previous release tag. It is offline and deterministic, and `npm run check`
runs it. See `scripts/check-spec.ts` for what it asserts.

## Next

- [`extension-api.md`](extension-api.md) - the contract an extension author
  builds against.
- [`state-layout.md`](state-layout.md) - every path SyPi writes into a user's
  home.
- [`../CONTRIBUTING.md`](../CONTRIBUTING.md) - the gate a change clears.
