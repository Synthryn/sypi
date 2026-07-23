# Contributing

The binding rules — design laws, storage model, the gate, TypeScript
strictness, glyph policy, commit conventions — live in
[`AGENTS.md`](https://github.com/jardo5/jardopi/blob/master/AGENTS.md) at the
repo root. Read it before opening a PR. Every change must pass
`npm run check` (typecheck, lint, format:check, boundaries, test) before it
lands; CI runs the same command on every PR and on pushes to `master`.

This page covers the two things AGENTS.md doesn't: the optional local git
hooks, and the concrete steps to add a new extension.

## Local commit hooks

Optional but recommended: install the versioned hooks in
`scripts/git-hooks/` so bad commits get caught before they leave your
machine.

```bash
git config core.hooksPath scripts/git-hooks
```

This wires up two hooks (no husky, plain POSIX `sh`):

- `commit-msg` — rejects a commit subject that isn't Conventional Commits
  format.
- `pre-commit` — runs `oxlint` on staged `.ts`/`.tsx` files only. This is a
  fast subset, not the full gate — it does not run `typecheck`,
  `format:check`, or `test`. Run `npm run check` yourself before opening a
  PR.

## Adding a new extension

1. Create `extensions/jardopi-<name>/` with an `index.ts` that registers the
   extension (at most one model-facing tool; import only from
   `../../core`).
2. Add a `test.ts` using the fake `pi`/`ctx` harness in `test/harness.ts` —
   assert your tool and hook behavior, plus a CLI smoke test for anything
   that shells out. Tests run against a temp agent dir, never real `~/.pi`.
3. Add a one-paragraph `README.md` in the extension folder describing what
   it does and its done criteria.
4. Add a gate-before-import stub `extensions/jardopi-<name>/entry.ts` (copy
   an existing one and change the extension name it passes to
   `lazyExtension`), and add that entry path
   (`extensions/jardopi-<name>/entry.ts`) to the `pi.extensions` array in
   `package.json`. The stub keeps a profile-disabled extension from ever
   being transpiled at startup; `test/entry-stubs.test.ts` enforces the
   pairing.
5. Run `npm run check` and confirm it's green.

An extension is "shipped" once it's listed in the `pi.extensions` manifest,
has a `README.md`, and the gate passes.
