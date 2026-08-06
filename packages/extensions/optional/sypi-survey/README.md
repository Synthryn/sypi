# sypi-survey

The session-start repo map.

An agent opens a session blind. It does not know which repos are here, what
they are called, or how to run their formatter, so it rebuilds those facts with
a long serial burst of `ls`, `cat package.json`, and `.git` probes. One
observed session burned roughly 45 recon calls on facts code can compute for
free.

## What it computes

The extension walks the filesystem once, deterministically, and records:

- every git root at or one level below `cwd`, so a parent-of-repos layout with
  several sibling checkouts is listed in full, not only the one you are
  standing in;
- each repo's `name@version` from its manifest — `package.json`, `Cargo.toml`,
  `go.mod`, `pyproject.toml`, or `deno.json`;
- its short HEAD and branch, read straight off `.git` with no subprocess;
- its formatter, lint, and test commands, resolved from npm scripts first, then
  well-known config files, then language defaults, with `none` stated
  explicitly rather than omitted;
- a shallow directory skeleton that names what it did not list ("+62 more")
  instead of hiding it.

Building this costs zero model tokens. There is no completion call and no tool
on the model surface.

## How it reaches the model

The result is injected as one compact block on the first context event of the
session, under a hard token cap: `survey.tokenCap` in the active profile,
default 600.

The block degrades to fit. It drops skeleton depth a level at a time, then the
skeleton entirely, then trims the repo list with an honest tail. If it still
does not fit, it injects nothing rather than a mangled half-block.

## Caching

The computed survey is cached as a plain JSON artifact at
`~/.sypi/survey/<slug>/survey.json`, keyed by every repo's git HEAD plus its
manifest mtimes. An unchanged tree skips the walk entirely. Nothing is ever
written into the user's repo.

## Failure behavior

Walk depth, per-level width, and total node count are all bounded, so a huge
tree cannot hang session start.

Every failure is non-fatal and degrades to no injection rather than a startup
error: an unreadable file, a broken manifest, a directory that is not a repo at
all, or `survey.enabled` set to false.

## Seams

`readSurvey(cwd)` from `store.ts` is the whole reader API for anything that
wants the computed toolchain data. The only imports are the public extension
surface — `@synthryn/sypi-coding-agent/extension-api`, `@synthryn/sypi-ai`, and
typebox. Register the package under the `sypi.extensions` manifest key to ship
it.
