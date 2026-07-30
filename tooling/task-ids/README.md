# task-ids

Checks the gitignored tracker for id ambiguity. Run it on demand:

```sh
npm run task-ids              # the tracker in this checkout
npm run task-ids -- --root …  # a tracker in another checkout
```

It prints the counts and the next safe id, then exits non-zero on any problem.

## Why cross-directory overlap is not a problem

`tasks/` and `tasks/archive/` are two independently numbered generations, not a
current tracker and its archive. 237 ids exist in both, no live/archive pair is
byte-identical, and the pairs describe unrelated work — the lowest shared id
names a fork-and-foundation epic in one generation and a repo-scaffolding task
in the other, with different statuses. Overlap is the steady state, so the
scanner never reports it. A check that reported 237 expected findings would only
teach people to ignore it.

## What it does check

- **Duplicate id inside one namespace.** Two files in one directory cannot share
  a name, so the reachable case is padding variance: one number written with and
  without leading zeros gives two filenames that resolve to a single id.
- **Front matter that disagrees with the filename.** Nothing enforces the `id:`
  scalar, so an edit can point a filename at another ticket's id.
- **Allocation safety.** Agents allocate one past the live maximum. That is only
  safe while the live maximum leads the archive's, so the scanner asserts it and
  names the remedy when it stops holding.

A ticket-shaped file below either namespace root is advice, never a failure — no
id resolves to it, because a lookup only ever joins a name onto `tasks/` or
`tasks/archive/`. The tracker currently holds four such files under
`archive/nested/`, each a stray note fragment with no front matter.

## Why it is not in the gate

The tracker is gitignored, so a clean checkout has no `tasks/` and the CLI would
fail in CI. `scan.ts` takes a root and returns findings, so `scan.test.ts` drives
every rule through temp-directory fixtures instead; that test is hermetic and
runs in the gate. Only the CLI stays on demand.
