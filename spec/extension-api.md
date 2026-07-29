# Extension API

Status: provisional.

The contract an extension author builds against: how an extension is
declared, how it is loaded, what it may import, and how it states which
extension-API version it needs.

The extension API carries its own two-part version line, `extensionApi` in
`manifest.json`, exported at runtime as `EXTENSION_API_VERSION`. The
coupling runs one way: a major or minor bump of the extension API forces a
bump of the product's `major.minor`. The converse does not hold — the
product may bump for a reason the extension API does not share.

## 1. Declaration

The authoritative install list is the `pi.extensions` array in the package
manifest. Each element is a repository-relative path to an extension's entry
module. An extension not listed there does not ship, regardless of what
exists on disk.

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
another extension. Deep imports into core bypass the barrel and are
permitted only for modules on the published climb allowlist, which exists
so heavy leaf modules are not transpiled into every session.

Host libraries are resolved from peer dependencies and aliased to the host
install. An extension never bundles them.

## 4. Compatibility range

An extension declares the range of extension-API versions it supports.
An extension that declares no range refuses to load.

A range is one or more space-separated comparators over a `major.minor`
version, all of which must hold. The comparators are `=`, `>=`, `>`, `<=`,
`<`; a bare `major.minor` means `=`.

| Range        | Means                           |
| ------------ | ------------------------------- |
| `0.1`        | exactly the `0.1` extension API |
| `>=0.1`      | `0.1` or any later line         |
| `>=0.1 <2.0` | `0.1` up to but excluding `2.0` |

A range that does not parse is treated as no range at all. Guessing what a
malformed range meant is how an extension ends up loaded against an API it
was never checked against.

The refusal is not silent and not fatal to the session: the extension is
skipped, and the diagnostic states the remedy in the form

```
<name> declared no extension-api range - add "extensionApi": "<range>" to its manifest
```

An extension whose declared range excludes the running
`EXTENSION_API_VERSION` is likewise skipped, with a diagnostic naming both
the declared range and the running version.

Refusing to load is deliberate. An extension built against an API it has
not been checked against fails later, deeper, and less legibly than it
fails at load.

**Not yet enforced.** The version constant is exported and the range
semantics are fixed by this file, but the load path does not yet read a
declared range, and no shipped extension declares one. Wiring the check
into the load path is a behavior change for every shipped extension and is
sequenced separately. Until then this section is a commitment, not a
description. The commitment is what an author may build against; the gap is
recorded here rather than papered over.

## 5. What moves

The module map — which former extensions become core subsystems and where
package boundaries sit — is owned by the core-absorption work. Sections 1
and 2 describe a load path that survives that work. Section 3 describes an
import boundary whose shape is expected to change when core subsystems
exist. Section 4 is fixed and does not depend on absorption.
