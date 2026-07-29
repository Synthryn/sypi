# Extension API

Status: provisional.

The contract an extension author builds against: how an extension is
declared, how it is loaded, what it may import, how it states which
extension-API version it needs, and how it is installed and removed.

The extension API carries its own two-part version line, `extensionApi` in
`manifest.json`, exported at runtime as `EXTENSION_API_VERSION`. The
coupling runs one way: a major or minor bump of the extension API forces a
bump of the product's `major.minor`. The converse does not hold — the
product may bump for a reason the extension API does not share.

## 1. Declaration

An extension belongs to a package. A package declares its extensions in the
`pi.extensions` array of its `package.json`, each element a package-relative
path to an entry module.

The product is itself such a package, and its `pi.extensions` array is the
**shipped default set** — see section 6. An extension a user installs
belongs to a different package, declared the same way. Nothing distinguishes
the two at load time, which is what lets an extension move out of the
product without being rewritten.

An extension directory is named for the extension and contains at minimum:

- `index.ts` — the entry module, described below.
- `README.md` — a one-paragraph description of the domain.
- `test.ts` — a mock-loop assertion of the extension's tool and hook
  behavior, built on the shared test harness.

## 2. Entry module

`index.ts` default-exports a single function taking the host extension API
object and returning `void` or a promise of it:

```ts
export default function (pi: ExtensionAPI): Promise<void>;
```

Loading is gated before import. The loader resolves the active profile's
`extensions` toggle once per session and drops every extension it disables
from the resolved set, so a disabled extension's module is never imported
and never transpiled. The name a profile gates by is the extension
directory's name, or the file's stem for a single-file extension.

A gate that is absent, empty, or unreadable means enabled — the gate fails
open, because a malformed profile must not silently strip a user's tooling.
The extension owning the profile editor is never gated; disabling it would
leave no way to re-enable anything.

The gate covers turning off an installed extension. It is not how the
shipped set is chosen: an extension that is not installed never reaches the
loader at all.

## 3. Imports

An extension imports the shared core and nothing else. It never imports
another extension. There is no core barrel: an extension imports each
owning core module directly, so a session transpiles only the modules its
extensions actually use.

Host libraries are resolved from peer dependencies and aliased to the host
install. An extension never bundles them.

## 4. Compatibility range

A package declares the range of extension-API versions its extensions were
built against, in the `extensionApi` field of its `pi` manifest:

```json
{ "pi": { "extensionApi": ">=0.1", "extensions": ["index.ts"] } }
```

A range is one or more space-separated comparators over a `major.minor`
version, all of which must hold. The comparators are `=`, `>=`, `>`, `<=`,
`<`; a bare `major.minor` means `=`.

| Range        | Means                           |
| ------------ | ------------------------------- |
| `0.1`        | exactly the `0.1` extension API |
| `>=0.1`      | `0.1` or any later line         |
| `>=0.1 <2.0` | `0.1` up to but excluding `2.0` |

The declaration is resolved by walking up from the entry module to the
nearest manifest that carries one. A bundled extension therefore inherits
the product's own declaration, and a separately installed one carries its
own.

An extension whose declared range excludes the running
`EXTENSION_API_VERSION` is refused before its module is imported. The
refusal is not silent and not fatal to the session: the extension is
skipped and the diagnostic names both the declared range and the running
version.

```
<name> needs extension api <range> but this build is <version> - update the extension, or run a build in its range
```

A range that does not parse is treated the same way. Guessing what a
malformed range meant is how an extension ends up loaded against an API it
was never checked against.

Refusing to load is deliberate. An extension built against an API it has
not been checked against fails later, deeper, and less legibly than it
fails at load.

### A package that declares nothing

A package that declares no range at all is **not** refused at load. This
fork inherits a package ecosystem that predates the field, and refusing
every package that could not have known about it would break installs a
user already has in order to enforce a rule none of their authors could
have read.

The missing declaration is instead refused where it can be refused fairly —
at the moment an extension is installed into the optional set, which is the
last point the author can still be told what to add:

```
<path> declares no extension-api range - add "extensionApi": "<range>" to its pi manifest
```

An entry in the published index always declares one; the index records the
declared range alongside the entry and the two are checked to agree.

## 5. Installation

Installing or removing an optional extension never edits the product's own
manifest. An install is one source string in the `packages` array of the
host's settings file, which is user state; the product manifest is product
state, and the two never mix. Removing an installation therefore cannot
break the product, and upgrading the product cannot silently change what a
user chose to install.

Two paths are supported, and both ship:

- **The published index.** A short official name resolved through an index
  this project publishes, which records for each entry its name, the
  extension directory it installs, a summary, its declared range, and its
  source. The index is bundled, seeded into the state directory on first
  run, and loaded later-wins: bundled defaults, global state directory,
  trust-gated project override. Its document format and resolution rules
  are specified in `extension-index.md`.
- **A source spec, taken verbatim.** A git URL, an npm spec, an http(s)
  URL, or a local path, with no index lookup and no approval step.

The second path is not a fallback. An index is a gatekeeping surface the
moment it is the only way in; keeping a direct path open means a user who
disagrees with what the index carries routes around it and nothing breaks.

The extension set is resolved at load time only, so an install or a removal
takes effect on the next load.

### Installing and the profile gate

The installed set and the profile gate (section 2) answer different
questions. The installed set decides what exists; the gate decides what runs
among what exists, and only ever subtracts.

A gate written as an allowlist is frozen against the names that existed when
it was written. Once installing is the normal way to add an extension, that
list cannot know about anything installed afterwards, and an install would
land disabled with no explanation — which reads as a broken install rather
than as configuration.

Installing therefore records the choice in the active profile's gate: the
name is added to an allowlist, or cleared from a blocklist. This changes
nothing about what a gate means. It is the install writing down what the
user just asked for, in the place that decides what runs, and the receipt
says it happened. A profile carrying no gate is left alone — absent already
means enabled.

Removing forgets the name rather than disabling it. An entry naming
something no longer installed is residue, and a blocklist entry left behind
would silently disable the extension again on reinstall.

An install performed any other way — a hand-edited settings file, the host's
own installer, a project settings entry — misses that bookkeeping. Those are
reported at session start, naming what is installed but not running and why.
The rule this serves is that an extension a user installed is never
missing without a reason they can read.

## 6. Core and optional

Core is the set a session cannot sensibly run without: editing, auth,
approvals, context, profiles, and the installer that makes "by choice"
possible. These ship in the product's `pi.extensions` and are always
present.

Everything else is optional, including subsystems that are core-quality in
every other sense. Graduating from an extension to a properly built
subsystem and shipping in the default set are separate questions: a
subsystem can be well built, owned by core, and still be installed by
choice.

The reason the boundary is drawn this tight is cost. Every registered tool
schema and every prompt fragment rides in the request prefix on every turn,
for every user, forever. A measured triage of this repository's extension
set put the total registered tool surface at roughly 40,900 characters and
found that the single largest per-request cost was one prompt fragment.
Optional functionality shipped by default is that cost charged to users who
never asked for it.

Which directories implement each core domain is owned by the
core-absorption work and is deliberately not fixed here. What is fixed is
the rule: an extension listed in the published index is optional and is not
in the shipped default set, and the two lists never overlap.

## 7. What moves

The module map — which former extensions become core subsystems and where
package boundaries sit — is owned by the core-absorption work. Sections 1
and 2 describe a load path that survives that work. Section 3 describes an
import boundary whose shape is expected to change when core subsystems
exist, and until it does, an extension installed from outside this
repository cannot resolve the shared core by a stable specifier — the
install paths in section 5 are proven today against extensions that ship in
this tree. Sections 4 and 5 are fixed and do not depend on absorption.
Section 6 fixes the rule and not the roster.
