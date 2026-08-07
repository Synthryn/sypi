# task-ids

Checks the gitignored ticket tracker for id ambiguity. There is no npm script;
run the CLI on demand:

```sh
npx tsx tooling/task-ids/cli.ts                 # the tracker in this checkout
npx tsx tooling/task-ids/cli.ts --root <dir>    # a tracker in another checkout
```

It prints the counts and the next safe id, then exits non-zero on any problem:

```console
$ npx tsx tooling/task-ids/cli.ts
task-ids: 0 live, 405 archived, next safe id T-564
```

With no tracker at the path it names the remedy and exits 1.

## Why cross-directory overlap is not a problem

`tasks/` and `tasks/archive/` are two independently numbered generations, not a
current tracker and its archive. Hundreds of ids exist in both. No live/archive
pair is byte-identical, and a shared id names unrelated work on each side.
Overlap is the steady state, so the scanner never reports it. A check that
reported hundreds of expected findings would only teach people to ignore it.

## What it does check

- **Duplicate id inside one namespace.** Two files in one directory cannot share
  a name, so the reachable case is padding variance: one number written with and
  without leading zeros gives two filenames that resolve to a single id.
- **Front matter that disagrees with the filename.** Nothing enforces the `id:`
  scalar, so an edit can point a filename at another ticket's id.
- **Allocation safety.** Agents allocate one past the live maximum. That is only
  safe while the live maximum leads the archive's, so the scanner asserts it and
  names the remedy when it stops holding.

A ticket-shaped file below either namespace root is advice, never a failure. No
id resolves to it, because a lookup only ever joins a name onto `tasks/` or
`tasks/archive/`. The scanner prints one `note:` line per such file so a stray
note fragment is visible without failing the run.

## Why it is not in the gate

The tracker is gitignored, so a clean checkout has no `tasks/` and the CLI would
fail in CI. `scan.ts` takes a root and returns findings, so `scan.test.ts` drives
every rule through temp-directory fixtures instead; that test is hermetic and
runs in the gate. Only the CLI stays on demand.
