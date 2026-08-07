# Extensions map

One extension system. An extension is optional behavior owned by an
independently installable package under `packages/extensions/`, declared in the
`sypi` manifest of its own `package.json`, loaded only through the documented
public SDK, and either bundled with the product (core) or installed by the user
(optional). The bundled core tier under `packages/extensions/core/` is staged
into the product by the build; the extension catalog
(`packages/coding-agent/src/core/catalog/index.json`) is the discovery index
for installable entries. The repository-root `extensions/` and `core/` trees
are gone — deleted in the unified-system landing (see
[Migration status](#migration-status)) — and the packages tier is the only
extension system.

## The one format

Every extension is a package. One owning package per extension directory under
`packages/extensions/`, split into `core/` (the bundled default set) and
`optional/` (the installable set) - currently 28 and 24 packages. There is no
package-less form: a directory without an owning `package.json` is rejected by
the boundary gate.

- **Entry.** The package declares its extensions in the `sypi.extensions`
  array of its `package.json`, each element a package-relative path to an
  entry module (`"extensions": ["index.ts"]`). The entry module
  default-exports a single factory `(api: ExtensionAPI) => void | Promise<void>`.
- **Declaration.** An extension package carries `sypi.extensionApi` - the
  range of extension-API versions it was built against. Official packages use
  `">=0.3 <0.4"` (the running line is `EXTENSION_API_VERSION = "0.3"`).
- **Imports.** An extension imports its host contract from the stable
  `@synthryn/sypi-coding-agent/extension-api` subpath and the documented
  capability subpaths (`extension-report`, `extension-ui`, `session-usage`).
  Host libraries (`@synthryn/sypi-ai`, `@synthryn/sypi-tui`,
  `@synthryn/sypi-agent-core`, `typebox`) come from `peerDependencies` and are
  aliased to the host install - an extension never bundles them and never
  resolves a copy of its own.
- **The module groups.** The `extension-api` barrel (`packages/coding-agent/
src/extension-api/`) groups the SDK surface an extension builds on:

  | Group        | Surface                                                                          |
  | ------------ | -------------------------------------------------------------------------------- |
  | version      | `EXTENSION_API_VERSION` and the range-grammar checkers                           |
  | registration | `registerTool`, `registerCommand`, `registerShortcut`, `registerFlag`, renderers |
  | hooks        | event payload types and guards (`isToolCallEventType`, ...)                      |
  | ui           | the `ctx.ui` surface (notify, select, confirm, input, custom)                    |
  | auth         | `providerAuth` catalog/status/authenticate/remove capability                     |
  | config       | `readExtConfig` coercion and `readScopedSettings`                                |
  | state        | `extensionStateDir`, `projectStateDir`, `productStateDir`                        |
  | security     | `analyzeWriteIntent`, `safeHttpGet`, redaction, OAuth host flows                 |
  | sandbox      | sandbox policy surface                                                           |
  | cheap-query  | bounded background model queries                                                 |
  | subagents    | background subagent surface                                                      |
  | skills       | skills surface                                                                   |
  | settings     | `registerSettingsRoute`                                                          |
  | misc         | context-fill contract, session style blocks, usage snapshot                      |
  | ask-user     | mid-loop structured questions                                                    |
  | rtk          | the `rtk` bash token-killer proxy                                                |
  | catalog      | model catalog resolution surface                                                 |

- **The range contract.** The declaration comes from the nearest package
  manifest at or above the entry module; lookup stops at that manifest whether
  the field is present or not, so an extension never inherits compatibility
  from a parent workspace. A range is one or more space-separated comparators
  (`=`, `>=`, `>`, `<=`, `<`) over a `major.minor` version. An extension whose
  declared range excludes the running build is refused **before its module is
  imported**, with a diagnostic naming both sides - see
  `extension-api-gate.ts` and `spec/extension-api.md`. Missing, unparseable, or
  legacy-namespace (`pi`, `piConfig`, `sypiConfig`) declarations are refused
  too.
- **The independence rule.** An extension never imports a sibling extension, a
  deep package path, or an unexported product module. Moving an internal file
  in a patch must not break an independently installed package.
  `scripts/check-boundaries.ts` enforces the
  import set statically and rejects undeclared package directories, so every
  extension owns its behavior, dependencies, and tests, and there is no
  inter-extension order to track.

## Core vs optional

The directory taxonomy is the split: `packages/extensions/core/` holds the 28
bundled packages, `packages/extensions/optional/` the 24 installable ones. The
catalog annotates the same split with a `core` flag per entry: of the 54
entries in `catalog/index.json`, the 28 flagged `"core": true` are exactly the
core-tier packages; the 26 flagged `"core": false` cover the 24 optional
packages plus the `ember` theme pack and the `tasks` alias (both described
below). Per `spec/extension-index.md`, the flag is a listing annotation so the
shipped set is discoverable from the catalog - it is **not** the selector: the
build stages the bundled set from the tier directory alone.

- **Core** (`"core": true`): bundled with the product binary, so the CLI loads
  them with no npm or path install step. `scripts/bundle-extensions.ts` stages
  the whole `packages/extensions/core/` tier into the build - there is no name
  list to keep in sync, so the shipped set and the tier cannot drift. The
  build embeds the staged kit; the loader materializes the embedded copy
  into the agent state under `bundled-extensions/`
  (`materializeBundledExtensions`, `resolveBundledCoreDir`) and resolves those
  packages in place (`resolveBundledCorePackageSources`, wired in `main.ts`),
  skipping the two opt-in exclusions (`BUNDLED_OPT_IN_EXCLUDED`,
  `packages/coding-agent/src/core/bundled-extensions.ts`).
  Each bundled extension still passes the profile extension gate, and a
  user/project source providing the same name suppresses the bundled copy.
  `defaultCorePackages()` (exported via
  `packages/coding-agent/src/core/package-manager.ts`) reads the annotation -
  it filters the seed on `"core": true` for listing surfaces and is not the
  bundled-set selector.
- **Individually toggleable.** The profile `extensions` block is a gate over
  what exists: an `enabled` whitelist or a `disabled` blocklist, matched by
  extension name (the directory name, or the file stem for a single-file
  extension). A gate that is absent or unreadable means enabled - it fails
  open, because a malformed profile must not silently strip tooling. A disabled
  extension is dropped from the resolved set before any module is imported
  (`readExtensionGate`, `packages/coding-agent/src/core/profile.ts`).
- **Optional** (`"core": false`): absent until the user installs it, and never
  auto-installed. Official optionals install from the published index as an
  npm source with a sha512 tarball integrity hash, or from a git source pinned
  to a full 40-hex commit sha. Integrity is verified against what a fetch
  actually produced and fails closed on any mismatch (`verifyIntegrity`,
  `catalog/index.ts`).

The 28 core entries:

| Core extension |                |                  |                 |
| -------------- | -------------- | ---------------- | --------------- |
| sypi-ask       | sypi-budget    | sypi-checkpoint  | sypi-compaction |
| sypi-context   | sypi-doctor    | sypi-editor      | sypi-ext        |
| sypi-goal      | sypi-hashline  | sypi-loopguard   | sypi-mcp        |
| sypi-notify    | sypi-osc       | sypi-permissions | sypi-plan       |
| sypi-redact    | sypi-report    | sypi-rtk         | sypi-sandbox    |
| sypi-scratch   | sypi-sessions  | sypi-skills      | sypi-slashguard |
| sypi-stdin     | sypi-subagents | sypi-theme       | sypi-web        |

(`sypi-editor` and `sypi-budget` are staged with the bundle but deliberately
not in the shipped default set (`BUNDLED_OPT_IN_EXCLUDED`): the editor
overrides the package-owned composer with a boxed variant, and budget's
banners disrupt the streamed transcript, so both stay explicitly installed
opt-ins.)

The 24 optional entries under `packages/extensions/optional/`: sypi-swagger,
sypi-verify, sypi-survey, sypi-plumber, sypi-google-oauth, sypi-kimi-oauth,
sypi-atlassian, sypi-minimax-provider, sypi-ast-edit, sypi-code-intel,
sypi-codegraph, sypi-scope, sypi-playbook, sypi-slop, sypi-telemetry,
sypi-digest, sypi-drift, sypi-tracker, sypi-openrouter, sypi-netpeek,
sypi-scheduler, sypi-view, sypi-memory, sypi-mysql (de-published test source,
filtered from the installable view). The catalog additionally indexes the
sypi-theme-pack-ember theme pack (which lives in `packages/theme-pack-ember`,
outside the extensions tiers, so it installs without pulling in the rest of
sypi-theme's bundled library; it also doubles as the reference package for the
"remote npm, no monorepo path" catalog shape and the no-`core/`-imports
boundary rule, both asserted directly against it by
`packages/coding-agent/test/theme-pack.test.ts` and
`test/extension-boundary.test.ts`) and a `tasks` alias entry that resolves to
`@synthryn/sypi-plan` - the task tooling ships inside the bundled sypi-plan
package.

## Loader and install chain

The chain runs per session; the extension set is resolved at load time only, so
an install, removal, or edit takes effect on the next load (or `/reload`).

1. **Parse** - `DefaultPackageManager.parseSource`
   (`packages/coding-agent/src/core/package-manager.ts`) classifies a source
   string: an `npm:` spec (an exact version is pinned), a local path, or a git
   URL (`parseGitUrl`).
2. **Resolve** - `resource-loader.ts` calls `packageManager.resolve()` over the
   `packages` arrays of settings (project first, project wins on collision) and
   `resolveExtensionSources()` for `-e`/CLI paths. A remote source that is
   missing or version-mismatched goes through `authorizeMaterialization`: the
   user must consent via a receipt, then `installParsedSource` materializes it
   into product-owned state. After materialization, and on every later
   resolution, `assertIndexedExtensionApiAgreement` re-checks the declared
   range against the installed manifest before any package resource is
   collected. Bundled core is resolved in place by `resolveBundledSources()`,
   suppressed by same-name user/project sources.
3. **Gate** - the profile `extensions` gate drops disabled extensions from the
   resolved set, so a disabled module is never imported or transpiled. Then
   `extensions/loader.ts` applies `extensionApiRefusal` (nearest-manifest
   range) before the module is imported via jiti. A package that changed after
   install is re-checked on every load; the installed manifest is the
   authority.
4. **Load** - `loadExtensionsCached` imports each entry module with one
   pass-scoped jiti instance (transpile cache under the agent state), calls the
   factory with an `ExtensionAPI`, and collects the registered tools, commands,
   handlers, flags, and shortcuts into the extension runtime
   (`extensions/loader.ts`, `extensions/runner.ts`).
5. **Catalog layering** - `readCatalog(cwd, projectTrusted)`
   (`packages/coding-agent/src/core/catalog/index.ts`) loads later-wins:
   the bundled seed (`index.json` beside the module, what a build ships), the
   global state copy (`~/.sypi/ext/index.json`), then the trust-gated project
   override (`.sypi/ext/index.json`). The last valid layer answers. Unknown
   on-disk versions are rejected - a version 1 copy contributes nothing until
   the seeder migrates it on the version integer (`migrateIndex`). Official
   entries fail closed (`hasValidOfficialMetadata`): an exact npm pin with a
   sha512 hash, or a git ref with a full commit sha, a both-ends range, and the
   matching system tool. The user's catalog edits never change the set embedded
   in the binary.

## Adding a new extension

1. **Scaffold.** `npm run ext:create -- <name>` (`scripts/ext-create.ts`)
   validates the name and copies the official template from
   `packages/coding-agent/examples/extensions/ext-template/`, replacing the
   `{{name}}` and `{{command}}` placeholders. The template is a minimal package:
   `index.ts` (default factory registering one command and one tool),
   `package.json`, `README.md`, and `test.ts`. `sypi-sandbox` is the in-tree
   exemplar of the same shape.
2. **Package shape.** `index.ts` imports only from the extension-api surface.
   `package.json` declares the host libraries in `peerDependencies`
   (`@synthryn/sypi-coding-agent`, `@synthryn/sypi-tui`, `typebox`) and
   third-party runtime dependencies in `dependencies` (package installs are
   production installs; `devDependencies` are not available at runtime). The
   `sypi` manifest declares `extensionApi` and `extensions`. `test.ts` is a
   mock-loop assertion built on the shared test harness. The package joins the
   `packages/extensions/*` workspace, under `core/` when it joins the bundled
   tier (and is annotated `"core": true` in the catalog), `optional/`
   otherwise.
3. **Catalog entry.** Add a v2 entry to `catalog/index.json`: `name`,
   `extension` (the npm package), `summary`, `extensionApi`, `source`
   (`kind: "remote"`, the exact `npm:<name>@<version>` spec), `requirements`
   (the `system-tool` the source needs: `npm`, or `git`/`git on PATH`),
   `official: true`, the `core` flag, and the curated metadata (`tokenCost`,
   `category`, `tags`, `homepage`, `docs`, `repository`, `author`, `license`).
   The `source.integrity` is a load-bearing sha512 tarball hash recorded from
   the published artifact; official entries with missing or non-exact pins are
   not advertised.
4. **Publish roster.** Add the package to `PUBLISHED_PACKAGES` in
   `tooling/release/published-packages.ts` in publish order following its
   dependency edges. Every official catalog entry releases in lockstep with the
   product under the product version with exact internal pins; private packages
   stay unpublished. `packages/extensions/ownership.test.ts` enforces the
   triangle: the workspace registers `packages/extensions/*`, every official
   catalog entry has a matching independently versioned package, every official
   entry is in the release roster, and the product package never depends on an
   optional package or imports the optional workspace.

### Third-party entries

An extension that is not one of ours can still reach users through the same
index: add a v2 entry to `catalog/index.json` by pull request. The required
fields are `name`, `extension` (the npm package name or git leaf), `summary`
(one line), `extensionApi`, `source` (`kind: "remote"` with an `npm:` spec or
a `git:` spec), `requirements`, and `author`. A third-party entry omits
`official`; `source.integrity` and the curated metadata are optional for it.

What the `official` flag means is a trust contract, and the picker states it:
an **official** entry is pinned to an exact published version and its recorded
integrity (npm tarball sha512 or git commit sha) is verified against the actual
fetch at install time. A **third-party** entry carries no such pin — nothing
about it is reviewed, verified, or vouched for by this project, and the picker
says exactly that ("third-party - not reviewed or verified by sypi") instead of
implying otherwise. The index validator does not demand pins from third-party
entries; it does demand an `author`, so a contributor states who they are.

## Migration status

The repository-root `extensions/` and `core/` trees are **gone** (deleted in the
unified-system landing). The product ships, and the binary embeds, the bundled
core tier staged by `scripts/bundle-extensions.ts` from `packages/extensions/core/`
(28 self-contained packages; `sypi-editor` and `sypi-budget` are staged but
opt-in-excluded from the default set, `BUNDLED_OPT_IN_EXCLUDED`). There are no
root seams left: `npm start` runs the dist CLI plain, `scripts/dev-install.ts`
and `scripts/dev-link.sh` were removed, and `spec/extension-api.md` section 7
no longer enumerates transition exceptions. Extensions use packages only, and
the boundary gate rejects anything outside the public API surface.

Each legacy directory maps to a package under `packages/extensions/`, split
into the `core/` and `optional/` subdirectories. The split is complete: the
package files moved, and the tooling that names package paths (the release
roster in `tooling/release/published-packages.ts`, the boundary walk) points
at `packages/extensions/`.

| Legacy dir         | Package today         | Notes                                                                   |
| ------------------ | --------------------- | ----------------------------------------------------------------------- |
| sypi-ask           | core/sypi-ask         |                                                                         |
| sypi-debug         | -                     | unported transitional; no entry                                         |
| sypi-doctor        | core/sypi-doctor      |                                                                         |
| sypi-edit          | -                     | no index; its edit role is filled by sypi-hashline                      |
| sypi-editor        | core/sypi-editor      | opt-in, not in the default set                                          |
| sypi-effort        | -                     | absorbed into product core (`packages/coding-agent/src/core/effort.ts`) |
| sypi-ext           | core/sypi-ext         |                                                                         |
| sypi-mcp           | core/sypi-mcp         |                                                                         |
| sypi-memory        | optional/sypi-memory  |                                                                         |
| sypi-minimax-oauth | -                     | superseded by sypi-minimax-provider                                     |
| sypi-mysql         | optional/sypi-mysql   | de-published test source                                                |
| sypi-permissions   | core/sypi-permissions |                                                                         |
| sypi-report        | core/sypi-report      |                                                                         |
| sypi-rtk           | core/sypi-rtk         |                                                                         |
| sypi-sandbox       | core/sypi-sandbox     |                                                                         |
| sypi-sessions      | core/sypi-sessions    |                                                                         |
| sypi-skills        | core/sypi-skills      |                                                                         |
| sypi-subagents     | core/sypi-subagents   |                                                                         |
| sypi-theme         | core/sypi-theme       |                                                                         |
| sypi-web           | core/sypi-web         |                                                                         |

The shared `core/` modules the shim exposed (board, tui, oauth, profile, ...)
moved into `packages/coding-agent/src/core/` and are reachable only through the
extension API surface; extensions never import them by path.

## Declaring optional provider access

First-party composed provider modules describe subscription login with a
`ProviderAuthSpec`: client id, token endpoint, grant, scopes, and required
request headers. The shared runtime compiles the spec into login, refresh, and
provider registration. `installProviderAuth(api, spec, { config })` registers it
and records the spec in a central inventory that `providerAuthSpecs()`
enumerates. `installProviderAuthCatalog()` validates a declaration set before
registering any of it, so one extension cannot partly install a duplicate
provider catalog.

Independently installed optional packages do not import that compiler or a
credential store. They receive the public `ctx.providerAuth` host capability
instead: catalog, status, authenticate, and remove requests are executed by the
host. Credential values, storage paths, keyrings, and provider transport remain
host-owned. An optional provider control should use that capability rather than
maintaining a second provider registry or handling a secret itself.

Three grants are declarable: `device-code` (RFC 8628), `auth-code` (RFC 6749 with
PKCE and a loopback redirect), and `custom` for a provider whose grant is neither -
a custom grant supplies only the exchange and still inherits identity, refresh, and
credential handling. Three further hooks cover the rest of the variation seen in
practice: `adopt` reuses a session another first-party client already holds on the
machine, `refresh` overrides a non-standard token envelope, and `apiKey` derives the
wire key when it is not the raw access token.

**Headers a spec declares are a wire contract.** They are sent verbatim on every
auth request and merged into provider request headers; the subsystem adds none of its
own and normalizes nothing. Every transport - fetch, clock, randomness, sleep, flow
implementations, redirect capture, and headers - is injectable, so provider suites
run with no network, no port, and no real machine identity.

## Self-seeding of user-editable defaults

Each extension **self-seeds** its defaults on `session_start` - there is no separate
installer step. Every seeded resource is a plain, **user-editable** file loaded from
the extension's global directory under `~/.sypi/` at runtime, not a
bundled constant, so adding, editing, or removing one needs no code change. Seeding is
idempotent and **write-if-absent**, and a retired default is **migrated, never
overwritten**. Extensions that seed this way include sypi-permissions (rulesets),
sypi-subagents (definitions), sypi-skills
(skills), sypi-theme (the theme library), and sypi-slop (slop rules).
