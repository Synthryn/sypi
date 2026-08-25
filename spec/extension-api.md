# Extension API

Status: provisional.

The contract an extension author builds against: how an extension is
declared, how it is loaded, what it may import, how it states which
extension-API version it needs, and how it is installed and removed.

The extension API carries its own two-part version line, `extensionApi` in
`manifest.json`, exported at runtime as `EXTENSION_API_VERSION`. The
coupling runs one way: a major or minor bump of the extension API forces a
bump of the product's `major.minor`. The converse does not hold. The
product may bump for a reason the extension API does not share.

## 1. Declaration

An extension is optional behavior owned by an independently installable
package. The package declares its extensions in the
`sypi.extensions` array of its `package.json`, each element a package-relative
path to an entry module.

The product core is not an extension package and has no shipped-default
extension set. Required behavior is compiled into the existing product
packages and never enters the extension loader. Repository layout follows the
same boundary: genuine official optionals live as packages under
`packages/extensions/`; core behavior lives in the package that owns its
runtime seam.

An extension directory is named for the extension and contains at minimum:

- `index.ts`: the entry module, described below.
- `README.md`: a one-paragraph description of the domain.
- `test.ts`: a mock-loop assertion of the extension's tool and hook
  behavior, built on the shared test harness.

## 2. Entry module

`index.ts` default-exports a single function taking the host extension API
object and returning `void` or a promise of it:

```ts
export default function (api: ExtensionAPI): Promise<void>;
```

Loading is gated before import. The loader resolves the active profile's
`extensions` toggle once per session and drops every extension it disables
from the resolved set, so a disabled extension's module is never imported
and never transpiled. The name a profile gates by is the extension
directory's name, or the file's stem for a single-file extension.

A gate that is absent, empty, or unreadable means enabled. The gate fails
open because a malformed profile must not silently strip a user's tooling.
The profile editor is core and therefore never enters this gate.

The gate covers turning off an installed extension. It is not how the
shipped set is chosen: an extension that is not installed never reaches the
loader at all.

## 3. Imports

An extension imports its host contract from the stable
`@synthryn/sypi-coding-agent/extension-api` subpath and may import other
documented package subpaths explicitly designated as extension capabilities.
It never imports a sibling extension, a deep package path, or an unexported
product module. Moving an internal file in a patch must not break an
independently installed optional package.

Host libraries are resolved from peer dependencies and aliased to the host
install. An extension never bundles them.

`ExtensionAPI.readRegistrationScopedSettings(name)` reads one object-valued
block while the extension factory defines tools, flags, and other registered
behavior. The host resolves the active working directory, profile, and project
trust; callers cannot provide or override any of them. Only the requested block
is returned, and changing the returned value cannot change persisted settings.
An unreadable or malformed profile or a non-object block returns `undefined`.
An untrusted project profile is excluded, leaving only the global block or
`undefined`. The API never exposes the raw profile.

The session context exposes the same host-owned profile decision without raw
profile access. `ExtensionContext.activeProfileName` is the effective profile
name after the global selection and any trusted project pin are resolved.
`ExtensionContext.readScopedSettings(name)` returns one merged object-valued
block from that profile. Callers cannot choose a different profile or override
the trust decision. Every successful read is a deep-frozen copy, so an
extension cannot mutate the host projection or affect a later reader.

The extension-api subpath also exports the defensive per-key config coercion
helper `readExtConfig`. It decodes one host-projected settings block (the
object `readScopedSettings` returned) into a typed config one key at a time:
an absent key takes its default silently, a present-but-rejected value takes
the default and fires `onBadKey` once, and `scope` namespaces that one-shot
warning so two extensions' same-named keys never cross-suppress each other. It
never reads profile files itself and never projects more than the block the
caller already holds.

The stable SDK exposes two state-path capabilities. `extensionStateDir(domain)`
lazily creates the extension's global collection at `<state>/<domain>/`;
`projectStateDir(domain, cwd)` lazily creates its project collection at
`<state>/<domain>/<project-key>/`. A domain starts with a lowercase letter and
contains only lowercase letters, digits, or hyphens. Invalid domains are
refused before any state directory is created. Both capabilities resolve only
through `SYPI_CODING_AGENT_DIR` or `~/.sypi`; neither inspects, migrates, or
falls back to legacy sibling or repository-local state.

`productStateDir()` exposes the same canonical global state root for a host
adapter that must compose product-owned collections. It creates and repairs
only that root with owner-only permissions. It does not accept a caller path,
inspect legacy state, or grant access to unrelated profile documents.

The SDK exports the complete context-fill contract: `CONTEXT_WARN_PCT`,
`CONTEXT_RED_PCT`, `contextFillLevel`, `contextFillPercent`, and their input
and result types. This lets status surfaces classify host context usage without
copying threshold policy.

The SDK also exports `SessionStyleRules`, `sessionStyleBlocks`, and the two
canonical standing-style blocks. Compatibility consumers compose profile
switches with one host-owned rendering policy rather than copying prompt text.

The stable SDK also exports the host's atomic object-state functions and shared
status-surface services. Status extensions use the host activity lifecycle,
theme binding, width clamping, meters, segment bars, framed-board lifecycle,
and usage-snapshot projection rather than importing or copying product core.
These services are storage-neutral: provider usage reaches an extension only
through `ExtensionUIContext.readUsageSnapshot`, and board mounting remains
owned by `ExtensionUIContext.runBoard`. Ordinary status rendering reads the
durable snapshot; a refresh occurs only when an explicit user action requests
it. The documented `@synthryn/sypi-coding-agent/session-usage` subpath exports
the pure transcript fold and live-output rate tracker used by status surfaces;
it exposes no session storage or provider credentials.

`analyzeWriteIntent(command, cwd, roots)` exposes the host's bounded shell-write
classifier without exposing or changing sandbox policy. It returns only write
targets outside the supplied absolute roots and their deterministic reason. An
optional gate may pass no roots to recognize any write while leaving read-only
shell exploration available. The classifier performs no I/O and never executes
the command.

`createHashlineToolDefinition()` returns the host's content-hash edit tool for
registration through `ExtensionAPI.registerTool`. Anchor reads are available in
every project. Replace, insert, and delete operations resolve paths against the
host context and require the host's current project-trust decision; an extension
cannot provide or override that decision. Untrusted and outside-project writes
are refused before mutation.

The SDK shares the interactive structured-question contract the host's
`ask_user` tool uses. `askUserParameters` is the model-facing tool schema,
`normalizeAskQuestion` and `validateAsk` coerce and bound 1-4 questions with
options each, and `createAskUserToolAdapter` binds a host overlay to the package
transaction boundary for one ask. A package that prompts with structured
questions reuses this contract instead of building a parallel question format,
so validation and outcome shapes stay in one place.

The SDK exports the forced token-killer proxy helpers. `isBypass`,
`stripBypass`, `wrapBash`, and `logBypass` detect, unwrap, apply, and record the
rtk proxy over simple commands; the default bypass prefix is host-owned but
replaceable at the extension boundary. `createLocalBashOperations` builds the
built-in local shell execution backend a package can delegate `user_bash`
execution to through the pluggable `BashOperations` contract.

The SDK exposes checkpoint lifecycle, checkpoint-session mapping, bounded
review preparation, and generic tool-card registration helpers. Optional
checkpoint surfaces use these host-owned operations through the extension API;
they do not import root runtime files, profile storage, or repository helpers.

`ExtensionCommandContext.materializeOptionalPackage(receipt)` is the only
command-extension path that can install an optional package. Its receipt must
contain an exact pending source and reason, that source's declared requirements,
and an accepted disclosure that repeats both values exactly. The host rejects a
missing, changed, or mismatched receipt before it starts package installation or
writes package settings. A command must still ask the user before it constructs
an accepted receipt; reload remains separate, so a cancelled command does not
touch the network or package state.

`ExtensionCommandContext.changeDirectory(cwd, options)` rebinds the active
conversation to an existing directory without replacing its session file. The
host reloads cwd-scoped tools, system-prompt input, settings, trust, resources,
and extensions before the promise resolves. That replacement makes the calling
context stale; post-rebind work belongs in `options.withSession`, which receives
a fresh command context for the new directory.

`ExtensionContext.cheapQuery(request)` runs one bounded background side request.
An extension supplies prompt content and may supply an instruction or Typebox
result schema. It cannot supply a model, provider, credential, token limit,
endpoint, headers, fetch implementation, cache key, or transport. After a live
provider request has been assembled, the host captures its exact model, system
prompt, messages, tools, cache key, retention, and transport as a deeply frozen
prefix. A cheap query appends its content after that prefix and reuses its model
and cache affinity; it never rebuilds an unrelated one-message context. Before
a cache-safe live prefix exists, the query is unavailable.

The host refuses cheap queries while offline or at the active session spend cap,
binds the current abort signal, fixes the output budget, and redacts returned
text. A successful result contains text and a frozen provider cache-state
receipt. The receipt carries an opaque SHA-256 prefix identity, a distinct side
request identity, `hit`, `partial`, `miss`, or `uncached` state, and provider-
reported cache-read, cache-write, and uncached-input token counts. It exposes no
provider or credential identity. Failure returns one coarse reason: `disabled`,
`provider`, `budget`, `cancelled`, or `failed`; provider errors, identities,
endpoints, and credential material do not cross the boundary.

`ExtensionContext.getContextRuntimeSnapshot()` reads the host-owned context
assembled for the active model request. Before assembly it returns `undefined`.
After assembly it returns a deeply frozen snapshot containing the final effective
system prompt, its build options, and the provider-bound messages after extension
transforms and tool-pair sanitization. It also includes byte-free prompt-cache
audit counts and cause descriptions when the host has audited that request; it
never includes the matched prompt values. The host clones these values before
exposure, so an extension cannot mutate the active request or later readers.

`ExtensionContext.safeHttpGet(request)` is the only public network primitive
for optional packages that need user-directed HTTP. It accepts only a GET URL,
headers, a non-negative byte cap, and an optional abort signal. The host owns
the transport and DNS resolver; its policy is tested with injected boundaries.
The host refuses non-HTTP(S), loopback, private,
link-local, multicast, malformed, and DNS-resolved non-public targets before
transport. It rechecks the URL and DNS answers on each of at most five
redirects, and returns bounded bytes rather than a response stream. A package
cannot use this capability to bypass the URL, redirect, DNS, or body-size
policy.

`ExtensionContext.oauth` is the host-owned authorization-code and device-code
capability for optional account integrations. An extension supplies public
provider metadata, scopes, optional protocol parameters, and an optional
positive timeout. For authorization code, the host generates PKCE material,
accepts only HTTPS authorization and token endpoints, and binds the callback to
a local loopback listener. For RFC 8628 device authorization, the host accepts
only HTTPS device and token endpoints, projects only the user code and
verification locations to the extension callback, and owns polling,
`authorization_pending` and `slow_down` handling, expiry, timeout, and
cancellation. Both flows bound token transport even when an injected transport
ignores cancellation. The capability projects only access, refresh, and expiry
token fields; it does not persist or log tokens. `refreshCode` retains a prior
refresh token when the provider omits a replacement.

The SDK exports the host's sandbox policy surface. `readSandboxConfig` and
`resolveConfig` read the profile's sandbox configuration; `sandboxSupport`
reports whether the platform enforces it; and `decideCommand` runs a command
through the host policy and returns its decision, which an extension renders
but never overrides. `isYolo`, `stripYolo`, `logSandboxBypass`, and the seatbelt
helpers (`buildSeatbeltProfile`, `wrapWithSandbox`, `wrapCommandWithRoots`)
cover the enforcement and bypass-recording halves. The sandbox stays host-owned:
an extension reads the decision and may rewrite the command it wraps, but the
policy and the profile config it applies remain core.

The SDK shares the security helpers behind the host's write and network
boundaries. `tokenizeCommand`, `isInsideRoots`, and `withSymlinkAliases` expose
the bounded shell-write classifier pieces `analyzeWriteIntent` composes.
`withAuthorizedProjectWrites` guards project write mutations behind the host's
project-trust decision, and `maskContent` redacts secret-shaped values before
they reach a model-visible surface. `SafeHttpError` and the safe-http request
and response types are the typed surface of the host's single network
primitive.

The SDK exposes the product-owned extension catalog machinery. `readSeedCatalog`
returns the seed a build ships; `readCatalog` loads it later-wins with the
global state and trust-gated project layers; `readCatalogFile`,
`hasValidOfficialMetadata`, and `migrateIndex` validate the on-disk contract and
fail closed; and `verifyIntegrity` and `searchIndex` are the install-time
verification and picker hooks. An optional surface that lists or installs
extensions consumes this machinery instead of reading catalog files directly,
so official-entry rules and the layered load stay in one place.

The SDK exposes the subagent roster facade: the seed lifecycle with hash-sidecar
edit protection (`seedSubagentRoster`, `markRosterFileEdited`,
`rewriteRosterFileEdited`), the reviewer cross-vendor rule and spawn resolution
(`enforceReviewerRule`, `pickReviewer`, `resolveSpawnDef`), and definition
loading, validation, and preference resolution for the roster. An optional
subagent surface composes these host-owned operations through the extension
API; it does not read or write roster files itself.

The subagent manager exposes deeply immutable `SubagentAgentSnapshot` values
from `spawn`, `list`, `status`, `history`, `historyEntry`, `activity`, and
`waitFor`. Each snapshot is an isolated copy; nested arrays and handoff data
are read-only and cannot mutate the manager's live records. The
`SubagentStatus` union is `running`, `needs-approval`, `done`, `failed`, or
`canceled`; cancellation is a terminal outcome distinct from failure. A
manager's `events(id)` stream and `subscribe(id, handler, options)` view the
same run lifecycle without exposing the manager's mutable records.

`createSubagentEventBuffer` provides the sequenced lifecycle contract for a
run. Events are `started`, `progress`, `status-changed`, `input-required`,
`artifact`, and `finished`; each immutable envelope carries the run id and a
monotonic cursor. The buffer retains at most 256 events by default (a caller
may provide another non-negative safe capacity), and `replay(after)` reports
either the retained events or `replay-unavailable` when the requested cursor
has fallen outside the bounded history. `subscribe` replays the requested
cursor before live events, preserves order across re-entrant publishes, and
isolates handler failures through the optional `onDeliveryError` callback.
Published envelopes and nested event values are cloned and deeply frozen.

The parent/child channel exports `PARENT_CANCEL`, `ParentCancelMetadata`,
`parentCancelMetadata`, and their parsers. Cancellation metadata is a typed
correlation record written before the host signals the child; it is not a
cooperative acknowledgement protocol. `AgentHandle.cancelWithMetadata` is the
preferred host path, while `requestCancel` and `parentCancel` remain
compatibility aliases. The child receives an immediate graceful stop signal,
with the host's bounded force-stop fallback; the manager records `canceled`
when that run settles and does not reinterpret it as `failed`.

The subagent usage facade carries per-message token totals with optional model,
provider, and USD cost fields. Its accountant emits the still-running child
cost in usage heartbeats and the final cost in each completion entry. Hosts may
provide an OAuth predicate so subscription-backed usage remains unbilled.

The SDK exposes `listManagedSessions(source)` for project-scoped session
discovery. The source supplies the host's working directory and session
directory, and the result is the host's sorted `SessionInfo` list rather than
an extension-owned session scan. The SDK also exposes the process-local
`RemoteAgentRegistry` and its `remoteAgentRegistry` singleton. A remote
surface registers one provider per session, reads immutable snapshots,
subscribes to provider and activity changes, and registers decision responders;
`requestDecision` tries the most recently registered responder before calling
the supplied local fallback. Provider commands are discriminated by `op`
(`spawn`, `send`, `cancel`, `rename`, `reorder`, `merge`, or `prune`).

The SDK shares the host's skill loader. `loadSkillsFromDir` loads every standard
skill under a directory with the host's own loader, `formatSkillsForPrompt`
renders the `<available_skills>` prompt block, and `stripFrontmatter` removes
skill frontmatter. A package that surfaces skills reuses this machinery instead
of running a parallel loader, so skill semantics (name fallback, required
description, ignore files) stay in one place.

The SDK exports the host `SettingsManager` for global settings toggles. Global
settings are host-owned state, so extensions read and write them through the
same manager the product uses rather than editing settings files.

The Settings workspace also exposes declarative extension registrations through
`ExtensionAPI.registerSettingsTab` and `ExtensionAPI.registerSettingsRow`.
Tabs carry a stable `extension-<kebab-case>` id, label, description, optional
shared statusline icon name, and optional order. Rows target a built-in or
extension tab and carry a label, description, optional group and choices, and a
fast `currentValue()` snapshot. A row uses `change(value, ctx)` for a choice
editor or `open(ctx)` for an extension-owned flow. The host owns layout, search,
focus, keyboard and mouse handling, and responsive rendering. The older
`registerSettingsRoute` remains the compatibility route for a row in a built-in
Settings tab. IDs are validated before rendering and duplicate or missing tab
registrations are refused.

The SDK exports the name-based gate-edit API for the profile `extensions` gate.
`gateAllows(name, options)` asks whether the active profile's gate runs a name;
`setGateEntry(name, action, options)` persists one allow, deny, or clear edit to
the active global profile and returns the new gate; `parseToggleGate` narrows a
raw gate block. The host resolves the active profile and project trust; callers
cannot choose a different profile or override the trust decision.

The SDK exposes the centered-board UI contract. `runBoard` routes a board
through framed TUI, dialog, or headless presentation; `mountBoard` and
`mountOverlay` mount a focused overlay with cancellation; and the board and
overlay options carry the full key legend and `tapSelect` surface, so a package
board presents the same legend, tap selection, and keyboard parity as product
surfaces.

## 4. Compatibility range

A package declares the range of extension-API versions its extensions were
built against, in the `extensionApi` field of its `sypi` manifest:

```json
{ "sypi": { "extensionApi": ">=0.5 <0.6", "extensions": ["index.ts"] } }
```

The manifest may also declare `tags`, a list of author-chosen search
keywords. The product lowercases and trims each tag when it reads the
manifest. A package listed outside the index derives its entry tags from the
declared tags first, then the npm `keywords` field.

A range is one or more space-separated comparators over a `major.minor`
version, all of which must hold. The comparators are `=`, `>=`, `>`, `<=`,
`<`; a bare `major.minor` means `=`.

| Range        | Means                           |
| ------------ | ------------------------------- |
| `0.2`        | exactly the `0.2` extension API |
| `>=0.2`      | `0.2` or any later line         |
| `>=0.2 <2.0` | `0.2` up to but excluding `2.0` |

While the API is provisional, a package built against the `0.5` line uses a
bounded same-family range: `>=0.5 <0.6`. The upper bound refuses the next minor
line because a `0.x` minor revision may break this contract.

The `0.5` line is a breaking provisional revision: `canceled` expands the
status union, and manager results now use deeply immutable snapshots. Packages
that exhaustively switch on status or mutate manager results must be rebuilt
against this line.

The declaration comes from the nearest package manifest at or above the entry
module. Lookup stops at that manifest whether the field is present or not. An
extension can never inherit compatibility from a parent workspace or product
manifest.

An extension whose declared range excludes the running
`EXTENSION_API_VERSION` is refused before its module is imported. The
refusal is not silent and not fatal to the session: the extension is
skipped and the diagnostic names both the declared range and the running
version.

```
<name> needs extension api <range> but this build is <version> - update the extension, or run a build in its range
```

A missing, unreadable, empty, non-string, or unparseable declaration is also
refused before import. Guessing what a declaration meant is how an extension
ends up loaded against an API it was never checked against. The diagnostic
states the remedy:

```
<name> does not declare sypi.extensionApi - update the extension package for this build
<name> has an invalid sypi.extensionApi declaration - set a supported major.minor range
```

Refusing to load is deliberate. An extension built against an API it has
not been checked against fails later, deeper, and less legibly than it
fails at load.

Installation preflights a local package before persisting it. A named index
entry is refused when its advertised range excludes the running API, and a
local indexed package is also refused when its manifest and index ranges
disagree. An index install persists that advertised range beside its source.
The package layer compares it with the installed manifest immediately after
materialization and on every later resolution, before collecting any package
resource. Missing or malformed persisted range metadata and disagreement both
fail closed with a reinstall remedy. A direct remote source requires explicit
materialization consent; it carries no index metadata. The loader still checks
its owning manifest before import and reports refusal. Load repeats every check
because a package can change after installation. The installed manifest remains
the authority.

## 5. Installation

Installing or removing an optional extension changes only the installed
optional-package set. A direct install is one source string in the `packages`
array of product-owned user state under the sypi state root. A named index
install is an object containing that `source` and the exact `extensionApi`
range advertised at install time. Neither form writes repository state or a
product manifest. Removing an optional cannot break required product behavior,
and upgrading the product cannot silently change what a user chose to install.

Two paths are supported, and both ship:

- **The published index.** A short official name resolved through an index
  this project publishes, which records for each entry its name, the
  extension directory it installs, a summary, its declared range, and its
  source. The index is bundled, seeded into the state directory on first
  run, and loaded later-wins: bundled defaults, global state directory,
  trust-gated project override. Its document format and resolution rules
  are specified in `extension-index.md`.
- **A source spec, taken verbatim.** A git URL, an npm spec, an http(s)
  URL, or a local path, with no index lookup. Remote materialization requires
  explicit consent before the package layer fetches or persists it.

The second path is not a fallback. An index is a gatekeeping surface the
moment it is the only way in; keeping a direct path open means a user who
disagrees with what the index carries routes around it and nothing breaks.

The extension set is resolved at load time only, so an install or a removal
takes effect on the next load.

Legacy top-level `extensions` settings are migrated into same-scope `packages`
sources when every entry is a plain source string. Legacy include, exclude, or
force patterns have no package-safe equivalent and are refused with a remedy to
install the package and use its profile gate. User and project
`extensions/` directories are not scanned. Their contents remain inert until
the owning package is configured through `packages`.

### Installing and the profile gate

The installed set and the profile gate (section 2) answer different
questions. The installed set decides what exists; the gate decides what runs
among what exists, and only ever subtracts.

A gate written as an allowlist is frozen against the names that existed when
it was written. Once installing is the normal way to add an extension, that
list cannot know about anything installed afterwards, and an install would
land disabled with no explanation, which reads as a broken install rather
than as configuration.

Installing therefore records the choice in the active profile's gate: the
name is added to an allowlist, or cleared from a blocklist. This changes
nothing about what a gate means. It is the install writing down what the
user just asked for, in the place that decides what runs, and the receipt
says it happened. A profile carrying no gate is left alone. An absent gate already
means enabled.

Removing forgets the name rather than disabling it. An entry naming
something no longer installed is residue, and a blocklist entry left behind
would silently disable the extension again on reinstall.

An install performed any other way, such as through a hand-edited settings
file, the host's own installer, or a project settings entry, misses that
bookkeeping. The session-start diagnostic reports those installs, naming what
is installed but not running and why.
The rule this serves is that an extension a user installed is never
missing without a reason they can read.

## 6. Core and optional

Core is required product behavior. It is compiled into the existing
coding-agent, agent, AI, TUI, or storage package that owns the seam, initialized
by the product composition root, and available without extension discovery or
user installation. Core never appears in the optional index, installed-package
state, profile extension gate, or extension loader.

Optional behavior is absent until the user installs its package. An official
optional follows the same contract as any independently installed package; its
presence in this repository or the official index grants no private import
path and no implicit load.

Quality, size, and original implementation shape do not decide the boundary.
If the product cannot sensibly provide its intended baseline without a
behavior, that behavior is core. If the user can choose whether the product has
it, it is optional. A domain does not remain an extension merely because it
started as one.

## 7. What moves

The absorption migration this section once tracked is closed. The transitional
loader entries, the private workspace-root manifest, and the checkout-path
index sources are gone; no implementation exception remains, and extensions
compose through the contract above or not at all.

Two development-only loading seams remain outside installed state: an explicit
temporary `--extension` source and an in-process extension factory supplied by
the embedding SDK. Neither is discovered, persisted, or treated as installed;
file-backed entries still pass the owning-package compatibility gate. These
seams exist for package development and host tests, not user configuration.
