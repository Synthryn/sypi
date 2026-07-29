# Naming carve-out taxonomy

L2 says every user-facing surface names this project, the organization
publishing it, and nothing else in that role. It also says carve-outs are
enumerated, not argued. This file is the enumeration of the _kinds_ of
carve-out that exist; `tooling/naming/registry.json` is the enumeration of the
individual entries, and `tooling/naming/scan.ts` is the gate that reads both.

A permitted entry needs two things: a category from this file, and a stated
reason. **If it fits no category, it is not a carve-out. It is an edit.**

## How the gate reads an entry

The registry holds the two rosters L2 names.

- **withheld** - names that may not appear on a user-facing surface. Each entry
  is a slug, a reason quoted back in the failure, and the literal tokens to
  match.
- **permitted** - names that may appear, each with its category, its reason,
  and the exact path globs it is permitted on.

A withheld token that hits inside a permitted entry's surfaces is suppressed;
anywhere else it fails the gate. Surfaces are enumerated per entry rather than
per category, so a carve-out granted for one extension does not leak into the
next one.

Two mechanics are worth knowing before writing an entry:

- **Matching is boundary-aware, never substring.** A token only fires when no
  letter or digit runs into it on either side, which is what keeps a token like
  `some-agent` from firing inside `oursome-agent`. A space inside a token
  absorbs any run of whitespace, so a two-word name still matches across a line
  wrap in prose.
- **A name that is also an ordinary English word is registered in its branded
  form only** - its domain, its org handle, its dotfile - never as the bare
  word. A bare-word ban fires on prose and gets silenced by a blanket permit,
  which is worse than not listing it. The gate catches literals; paraphrase and
  ordinary-word uses stay a matter for review.

The scan also warns (non-fatally) on a permit that claims a withheld token but
covers nothing. That is the ratchet: a permit list that has drifted wide, or an
entry left behind after the name it covered was removed, shows up as an
advisory instead of quietly becoming a loophole.

## Categories

### 1. `legal-notice`

**Definition.** A name a licence obliges us to reproduce. Under L1 the
inherited tree stays a third party's work, credited in `LICENSE`, in the
third-party notice file, and on the built binary's attribution surface.
Reproducing the notice is a condition of distribution, so the name is not ours
to drop.

**Permitted surfaces.** The attribution files themselves, and nothing else.
An attribution obligation is discharged by the notice; it never licenses the
name into prose.

**Worked example.** `LICENSE` carries the upstream copyright line, including
the copyright holder's personal name, verbatim. The registry permits exactly
those tokens on exactly `LICENSE`. The same tokens anywhere else - a JSDoc
header, a docs page, a commit-facing README - fail the gate.

**Justification.** Removing it would breach the licence. There is no version of
this repository that ships without it.

### 2. `wire-literal`

**Definition.** A string an external service requires byte for byte, and the
comment beside it explaining why. L14 governs these: they live in registry
modules, each carries a marker saying it is load-bearing, and one changed byte
breaks the integration. Subscription authentication is the usual case - the
provider refuses the request unless it carries its own official client's
identity.

**Permitted surfaces.** The module that owns the literal, plus the conformance
module that asserts it. Documentation of the _config keys_ that select it, if a
user has to set them.

**Justification.** Not a claim, an attribution, or a comparison - a protocol
constant. It is on the wire whether or not it is in the source; refusing to
write it down only means shipping an integration nobody can read.

**Worked example.** A provider's first-party CLI identity - client id, user
agent, platform string - is held in that provider's extension, and the
conformance module holds the same strings in order to assert that no _other_
identity leaks out. Both are permitted; the name is not permitted in a feature
description or on a comparison page.

An identity _scrubber_ is the same category read backwards: the list of strings
it strips from outbound prompts and headers has to contain those strings to
match them. The registry carves those out on the scrubber and its test seam.

### 3. `dependency`

**Definition.** A package we depend on, a binary we invoke, a protocol we
speak. L2 states the rule directly: dependencies are never restricted, because
software that cannot say what it runs cannot be documented.

**Permitted surfaces.** All of them. A dependency may be named anywhere it is
relevant - source, comments, docs, error text, CLI output.

**Justification and upkeep.** L21 couples this to the manifests: a dependency
added is a name permitted, and removal revokes both. So this category is not
hand-written. `tooling/naming/gen-dependencies.ts` reads every tracked package
manifest outside the inherited tree and rewrites the single entry marked
`"generated": "dependencies"`. Scope and bare name become separate tokens, so
a scoped specifier only resolves when both halves are permitted. Run it after
any dependency change; the gate runs it with `--check` and fails if the roster
has drifted from the manifests.

**Worked example.** `oxlint` and `typebox` are declared in `package.json`, so
they are permitted everywhere, automatically, with no hand-written entry. Drop
one from the manifest and the next generator run drops the token with it.

### 4. `integration-target`

**Definition.** A backend, service, model family, or on-disk format we
deliberately interoperate with, that is not an npm dependency. The name is a
routing key or a file path, not a reference to another product's design.

**Permitted surfaces.** The extension that implements the integration, and the
reference page that documents it. Never a general surface.

**Justification.** The integration is a feature. A feature that reads another
tool's credential file cannot describe what it reads without naming it, and a
model-family check cannot be reviewed without naming the family it branches on.

**Worked examples.**

- An optional convenience path reuses another installed tool's credentials so a
  login can be skipped. It names that tool in exactly two places: the extension
  that reads the file, and the extension reference row that tells a user what
  the extension does.
- An edit-format adapter activates only for the model family whose models
  handle a freeform patch envelope more reliably than line-anchored edits. The
  family name is the branch condition, and it appears in the adapter, in the
  subagent roster that routes to it, and on the routing reference page.

Note the boundary against category 5 in the second example: the _model family_
is an integration target; a _harness_ built by the same vendor is not, and
stays withheld.

### 5. `host-platform`

**Definition.** The runtime this repository is a package of - its CLI name, its
config key, its state directory, its extension-API identifier, and the package
specifier a user installs. This project ships no CLI of its own; it is loaded
by that runtime, and its whole public contract is shaped by it.

**Permitted surfaces.** Narrow, per-entry, and enumerated: the transitive
security advisory table that has to state the path a vulnerability arrives
through, and the bundled theme files that reference the host's published schema
URL. Two entries are the exception and span every surface - see the expiry rule
below.

**Justification.** This is category 3's rule applied to the largest dependency
there is. An advisory that hides the dependency path is unactionable, and a
theme that cannot cite its schema does not validate.

**Expiry.** Two names in this category are not confined to a page: the
extension-API object identifier, which is what the API is called at every call
site in `core/` and `extensions/`, and the on-disk state directory, which is
where a user's data actually lives. Prose using either is describing live code
accurately, so a gate that failed on it would be failing on true statements -
and a gate that fails on true statements gets switched off. Both are therefore
permitted on every surface, and both carry `EXPIRES:` in their reason naming
what unblocks the rename: the public extension-API design for the first, the
state-layout spec for the second.

This is the only shape of blanket permit the taxonomy allows outside category
3, and the suite enforces it - a non-dependency entry whose surfaces are `**`
must carry an expiry, or the naming test fails. When the rename lands, delete
the entry: the gate then reports every remaining site, which makes the expired
permit the migration checklist rather than a promise nobody tracked.

Two kinds of surface refuse a blanket permit outright: the shipped system
prompt and a package manifest's identity fields. Both expiring entries are
permitted because prose using them describes live code accurately, and neither
of these describes code - prompt text tells the model what this product is, and
a `bin` key is the command a user types. So `**` does not reach the files the
scan lists as inherited-but-shipped, and a carve-out that genuinely belongs on
one of those surfaces has to name that surface.

**The limit, which the gate cannot enforce.** These names may appear as _what
the code calls things_. They may not be used to describe the runtime as design
influence, precedent, or prior art - that is the part of L2 the fork source
falls under, and it is a matter of how a sentence is written, not which tokens
it contains. The architectural framing is prose and paraphrase; L2 says
outright that the gate cannot catch that and review must. The rosters do not
try to.

## What is not a carve-out

**Our own names.** This project's name and the organization publishing it are
never restricted, so there is nothing to carve out. They are absent from both
rosters by design.

**Anything in a planning artifact.** The gitignored task tracker, working
notes, commit bodies, pull-request text, and review comments are not
user-facing surfaces and are never scanned. Naming anything there needs no
entry.

**Tests and benchmarks.** A benchmark that measures this project against other
harnesses has to name them to run them, and a test is not a surface a user
sees. `test/` and every per-extension `test.ts` are out of scope for the same
reason the inherited tree is: the scan's exclusion table states the reason next
to each path. Note the asymmetry this creates - a name may be free in a
benchmark and withheld in the extension it benchmarks. That is intended.

**Inherited source - as source, not as a surface.** The vendored tree is
exempt because we do not hold a third party's code to our style. A file in it
that composes or declares something we ship is a different thing: the system
prompt goes out on every request, and a package manifest names the package a
user installs and the command they type - both as user-facing as a surface
gets, whoever wrote the file. The scan lists those files and scans them like
our own, reading a manifest's identity fields (`name`, `bin`, `scripts`,
`description`, `keywords`) and not its attribution fields, which credit the
inherited work rather than claim it. Everything else under `packages/` stays
exempt.

## Adding an entry

1. Pick the category. If none of the five fits, stop - the name does not belong
   on the surface, and the change is to remove it.
2. Write the reason as a sentence explaining why the surface is unreadable or
   broken without the name. "It is already there" is not a reason.
3. List the tightest surfaces that cover the real uses. Run
   `npm run naming`; the advisory tells you if a glob you added covers nothing.
4. For a dependency, do not hand-write anything. Change the manifest and run
   `npm run naming:deps`.
