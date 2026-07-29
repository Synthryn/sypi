# Contributing to sypi

Thanks for helping out. sypi is a personal coding-agent setup: a hard fork
with an upstream core vendored in, plus a collection of independent
extensions built on top. The binding rules — design laws, storage model,
TypeScript strictness, glyph policy, commit conventions — live in
[`AGENTS.md`](./AGENTS.md). Read it before you open a PR.

Two of those laws will be applied to your change and neither is discoverable
from the code, so they are worth reading first:

- **L1, attribution.** What was inherited stays credited; what is ours is
  ours. See [What licence your change lands under](#what-licence-your-change-lands-under).
- **L2, naming.** Restricts which names may appear on a user-facing surface —
  shipped source and its comments, published docs, configuration keys,
  command and tool names, and every string a terminal renders. A gate inside
  `npm run check` catches the literal cases;
  [`docs/naming-carveouts.md`](./docs/naming-carveouts.md) explains the
  categories and what to do if it flags you.

## What licence your change lands under

Contributions arrive under MIT, the same licence the project ships under.
Opening a pull request is the whole of it — inbound and outbound are the same
terms. There is nothing to sign, no signature file to add yourself to, and no
trailer to put on your commits. You keep the copyright in your own work.

MIT is what makes it that simple: it already lets anyone, this project
included, use, modify, sublicense, and redistribute the code on whatever terms
they choose. An agreement asking you to grant that separately would be asking
for a right the licence hands over for free.

### Two MIT licences, two copyright holders

Two bodies of code live here, and at a glance they look like the same licence
twice. They are not, and the difference matters the moment you touch either.

**`packages/`** is inherited work — a third party's MIT-licensed code,
vendored in and kept credited. It carries **its own copyright holder**, and
that notice is not ours to remove, reword, or fold into ours. Reproducing it
is a condition of distributing the code at all.

**Everything else** is this project's own MIT-licensed work under this
project's copyright, and that is where your contribution lands.

[`LICENSE`](./LICENSE) carries both grants in full and says the same thing at
the bottom: they are two grants rather than one, neither notice covers the
other, and any copy of this software reproduces both. If your change touches
the inherited tree, leave its notices exactly as they are. Folding the two
into a single notice is the specific mistake to avoid — they look redundant
and are not (`AGENTS.md` L1).

### Code you did not write

A common idiom is reusable without attribution: a standard error shape, a
well-known algorithm, idiomatic use of a public API. Anything distinctive
enough to trace back to a specific source is not (`AGENTS.md` L1). If you
brought code in from somewhere, say where in the pull request and under what
licence — MIT-licensed code can come in with its notice preserved, and code
under terms that conflict with MIT cannot come in at all.

## The gate

Every change must pass before it lands:

```bash
npm run check   # typecheck && lint && format:check && boundaries && test
```

CI runs the same command on every PR and on pushes to `dev` and `master`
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

**Open PRs against `dev`, not `master`.** `master` is production and receives
releases only, but it is also the default branch, so GitHub will aim your
pull request at it unless you change the base. `dev` is where every change
lands first.

The PR template walks through what a review looks for; two things gate a
merge:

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
