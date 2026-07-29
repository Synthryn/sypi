# Contributing to sypi

Thanks for helping out. sypi is a personal coding-agent setup: a hard fork
with an upstream core vendored in, plus a collection of independent
extensions built on top. The binding rules — design laws, storage model,
TypeScript strictness, glyph policy, commit conventions — live in
[`AGENTS.md`](./AGENTS.md). Read it before you open a PR.

## The gate

Every change must pass before it lands:

```bash
npm run check   # typecheck && lint && format:check && boundaries && test
```

CI runs the same command on every PR and on pushes to `master`
(`.github/workflows/ci.yml`). A change is not done until it's green.

## Seeing your edits

An installed harness loads sypi from wherever it was installed from, so a
`git:` install only ever runs what is on the remote's default branch. Point
it at your checkout instead:

```bash
npm run dev:install            # then start a new session
npm run dev:install -- --remove
```

Nothing is copied — the extension list is resolved from this working tree at
load time, so the loop is edit, restart a session, see the edit.

## Commit hooks

`npm install` arms them; there is nothing to opt into. `pre-commit` runs
lint and format check and refuses the commit if either fails; `commit-msg`
enforces Conventional Commits. Emergency bypass is `git commit --no-verify`
— CI still runs the same checks.

## Review and merge

Open PRs against `master`. The PR template walks through what a review
looks for; two things gate a merge:

- **The green gate.** The `green gate` CI job must pass — it aggregates
  every matrix leg of `npm run check`.
- **Maintainer review.** The mechanical checks are a floor; a maintainer
  reviews for the rest of `AGENTS.md` — surgical scope, naming, UI wording
  — before merging.

The fastest path to a merge is a small PR that does one thing.

## Depth

- Local commit hooks, and the concrete steps to add a new extension:
  [Contributing reference](https://jardo5.github.io/sypi/reference/contributing/)
  on the docs site.
- Writing an extension — a worked example from an empty directory, the
  full API surface, and testing guidance:
  [Authoring Extensions](https://jardo5.github.io/sypi/reference/authoring-extensions/)
  on the docs site.
- Design laws, storage model, the gate, TypeScript rules, glyph policy,
  commit conventions: [`AGENTS.md`](./AGENTS.md).

## Commit conventions

Conventional Commits, present tense, scoped to one extension where possible:
`feat(hashline): ...`, `fix(core): ...`, `docs: ...`. Commit only when asked;
never commit with `check` red or a banned path (see `AGENTS.md` L3).
