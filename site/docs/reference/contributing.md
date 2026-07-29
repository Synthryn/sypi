# Contributing

The binding rules — design laws, storage model, the gate, TypeScript
strictness, glyph policy, commit conventions — live in
[`AGENTS.md`](https://github.com/jardo5/sypi/blob/dev/AGENTS.md) at the
repo root. Read it before opening a PR.

Base your branch on `dev` and open the PR against `dev`, not `master`.
`master` is the default branch, so GitHub will preselect it as the base —
change it. Every change must pass `npm run check` (typecheck, lint,
format:check, boundaries, test) before it lands; CI runs the same command
on every PR and on pushes to `dev` and `master`.

This page covers the two things AGENTS.md doesn't: the local git hooks, and
the concrete steps to add a new extension.

## Local commit hooks

`npm install` arms them for you — the `prepare` script runs
`scripts/install-git-hooks.mjs`, which points `core.hooksPath` at the
versioned hooks in `scripts/git-hooks/`. Nothing to opt into, and no husky:
they are plain POSIX `sh`.

- `pre-commit` — runs `oxlint --deny-warnings` and `oxfmt --check .` across
  the repository and refuses the commit if either fails. Around a second.
  It is a fast subset, not the full gate: no `typecheck`, `boundaries`, or
  `test`. Run `npm run check` yourself before opening a PR.
- `commit-msg` — rejects a commit subject that isn't Conventional Commits
  format.

Both check the whole tree rather than only staged files, so an unrelated
lint or format failure elsewhere in your worktree will also block the
commit. That is deliberate: `AGENTS.md` L19 says never commit with a red
gate.

To re-arm the hooks by hand, or after cloning without installing:

```bash
npm run prepare
```

### Emergency bypass

```bash
git commit --no-verify
```

For emergencies only — CI runs the same lint and format checks, so a
bypassed commit fails there instead. Fix it in the same PR.

## Running the harness against your working tree

By default an installed harness loads sypi from wherever it was installed
from — for a `git:` source, that is the default branch on the remote, so an
extension edit only shows up after you push. Point it at your checkout
instead:

```bash
npm run dev:install            # harness loads extensions from this checkout
npm run dev:install -- --remove
```

That runs the host's own package manager against the repository root. A local
source is recorded as a path, not copied: the extension list is resolved from
the working tree every time the harness loads. So the loop is **edit, start a
new session, see the edit** — there is no build, no sync, and nothing to
re-install after a change. Extensions are resolved once at load time, which is
why an already-running session does not pick up the edit; `/ext` reloads after
it changes the install list, and a restart always does.

Two things the loop does not cover: an edit to the vendored tree under
`packages/` needs `npm run build:packages`, and an edit to `package.json`'s
`pi.extensions` array changes which files are resolved at all.

## Adding a new extension

The full guide — a worked example from an empty directory to a working
extension, the complete API surface, and testing guidance — is
[Authoring Extensions](authoring-extensions.md). The short version:

1. Create `extensions/sypi-<name>/` with an `index.ts` that registers the
   extension (at most one model-facing tool; import shared core modules
   directly — `../../core/<module>.ts`, there is no core barrel — and
   never another extension).
2. Add a `test.ts` using the fake `pi`/`ctx` harness in `test/harness.ts` —
   assert your tool and hook behavior, plus a CLI smoke test for anything
   that shells out. Tests run against a temp agent dir, never real `~/.pi`.
3. Add a one-paragraph `README.md` in the extension folder describing what
   it does and its done criteria.
4. Add `extensions/sypi-<name>/index.ts` to the `pi.extensions` array in
   `package.json`. The loader gates that path against the active profile
   before importing it, so a profile-disabled extension is never
   transpiled; nothing extra is needed to opt in. An extension meant to be
   optional (installed via `/ext`) instead gets its own `package.json`
   declaring a `pi.extensionApi` range — see the authoring guide.
5. Run `npm run check` and confirm it's green.

An extension is "shipped" once it's listed in the `pi.extensions` manifest,
has a `README.md`, and the gate passes.
