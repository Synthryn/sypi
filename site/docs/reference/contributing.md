# Contributing

The binding rules — design laws, storage model, the gate, TypeScript
strictness, glyph policy, commit conventions — live in
[`AGENTS.md`](https://github.com/jardo5/jardopi/blob/master/AGENTS.md) at the
repo root. Read it before opening a PR. Every change must pass
`npm run check` (typecheck, lint, format:check, boundaries, test) before it
lands; CI runs the same command on every PR and on pushes to `master`.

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
commit. That is deliberate: `AGENTS.md` L21 says never commit with a red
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

## Adding a new extension

1. Create `extensions/sypi-<name>/` with an `index.ts` that registers the
   extension (at most one model-facing tool; import only from
   `../../core`).
2. Add a `test.ts` using the fake `pi`/`ctx` harness in `test/harness.ts` —
   assert your tool and hook behavior, plus a CLI smoke test for anything
   that shells out. Tests run against a temp agent dir, never real `~/.pi`.
3. Add a one-paragraph `README.md` in the extension folder describing what
   it does and its done criteria.
4. Add a gate-before-import stub `extensions/sypi-<name>/entry.ts` (copy
   an existing one and change the extension name it passes to
   `lazyExtension`), and add that entry path
   (`extensions/sypi-<name>/entry.ts`) to the `pi.extensions` array in
   `package.json`. The stub keeps a profile-disabled extension from ever
   being transpiled at startup; `test/entry-stubs.test.ts` enforces the
   pairing.
5. Run `npm run check` and confirm it's green.

An extension is "shipped" once it's listed in the `pi.extensions` manifest,
has a `README.md`, and the gate passes.
