# Reviewed local plugin installation (private runtime API)

The Plugins page uses the authenticated private runtime API for local staging,
review and graph activation. Inspection alone remains non-authorizing; only
the separate **Approve reviewed installation** action installs reviewed bytes.

A trusted user-facing runtime owner selects a local `.tgz`, reviews its complete
manifest/dependency graph, exact origin and archive SHA-256, and records approval
with `InstallReceiptStore.approve`. Only an authenticated user interaction may call
that method; never expose it to a plugin, model tool, imported configuration, or
agent. The supplied user-instance identifier is an assertion by that trusted owner,
not authentication performed by this storage module.

Approval binds the entire manifest, archive digest, declared exact capabilities or
explicit profile inheritance, `unsigned` source label and `full-user-access` label.
All packages have full user access; no OS sandbox or same-user tamper resistance is
claimed. Manifest identity digests remain metadata identity fields: the separately
reviewed archive digest identifies the complete `.tgz` bytes (a manifest cannot
contain the digest of its own enclosing archive).

The shipped source manifests currently use an all-zero development
`identity.digest`; it is not an artifact-integrity or publisher-authentication
claim. Use the catalog's separate `manifestSha256` and `artifactSha256` pins,
and the reviewed archive digest, for their respective byte identities.
Manifest `platforms` and runtime ranges declare admission compatibility, not
passing host qualification. Process packages retain full user access even when
`requestedCapabilities` is empty: that array limits managed SyPi effects,
not arbitrary filesystem, network or subprocess access by package code.

The private runtime review also binds the installed graph used for its disclosure.
If another approval changes that graph during inspection or before confirmation,
request a fresh review; the old preview cannot authorize the later graph.

The runtime also captures currently active plugin command names per profile.
Review data identifies when the proposed package would share a name with another active
package if enabled in that profile, naming both qualified contribution owners.
Replacing the same package is not a collision with itself. If live discovery
changes before confirmation, request a fresh review even when installed archive
versions did not change. Warnings do not grant permissions or silently resolve
name conflicts. An unavailable observation is not a report of zero collisions.
This check covers plugin command names only, not built-in presentation aliases
or model-tool wire aliases.

### Model request comparison

When the current and prospective profile resolve a comparable configured AI model,
review compares complete first-turn normal-core JSON request bodies using the real
provider serializers and core tool descriptions. The same disclosed comparison
input is used on both sides. This is a controlled profile comparison, not the next
message, existing conversation, provider token count or invoice. No model request
is sent and no conversation cut is created.

The report measures constructed JSON bytes, estimates input tokens using the
existing local UTF-8-bytes/3 heuristic, and subtracts the two complete observations.
It never adds independently tokenized fragments. No named tokenizer is available
for this estimate. Shared dependency metadata is counted once; only explicitly
selected, profile-enabled plugin schemas enter the constructed body, assuming
successful registration and normal core composition. Installing a package alone
does not select its tools or inject its metadata descriptions as instructions.

Future input/history/results, live availability, callbacks and cache treatment are
variable; full-user-access packages and external model calls remain unobservable.
Missing model bindings, incomparable model selections or uncaptured external tool
composition report **unobservable**, not zero. Installation does not require an
AI account merely to obtain a numeric estimate. Provider-reported actual usage,
when a later authorized request runs, remains separate evidence.

The review binds profile/configuration, selected Skill read snapshots, enablement
and model binding identity. Changing them or switching the approving profile
requires a fresh review. Approval re-reads selected Skill instructions through the
authorized preview reader and checks their captured content and source identity.
This installation check does not replace an already admitted run's frozen guidance.
Credential refresh within the same binding is not a new
model/account selection; no access-token bytes are persisted in this comparison.

The native Plugins review remains affected by ScrollArea-in-Dialog clipping on
the current SDK; its complete installation-impact presentation is not qualified.

## Per-profile activation

Installation and activation are separate. The host-owned profile field
`pluginConfiguration.hostPackages` contains `{origin, packageId, enabled}`
entries, resolved through the normal plugin-configuration section inheritance.
An absent entry is inactive. New blank and starter profiles enable no packages;
loop, tool and layout selections never enable them. Portable core profile exports
omit this enablement together with other plugin state, and imports do not enable
packages.

Trusted install approval and **Enable** record enablement for the current profile.
In **Plugins**, cycle **Edit scope** to **profile** to enable or disable only that
profile. **Clear override / inherit** at profile scope clears the local hostPackages
list, restoring the followed section's package list. Project/global preferences
still gate activation on top; a project disable wins over profile enablement.
Changes take effect without restarting; admitted work retains its generation.

At upgrade, existing installs are enabled only for the profile current when the
runtime first opens the upgraded store. The Plugins disclosure records that profile;
other profiles require explicit Enable. Existing project/global disables remain.

## Accountless Browse and onboarding

In either presentation, open **Plugins → Browse**, select a package, enter the
path of its separately obtained local `.tgz`, and choose **Review local .tgz /
update**. Read the full-access, permissions, dependency and overhead disclosure
before approving. Setup also offers **Browse optional packages** after saving
the profile. Skipping this selection installs nothing; already approved packages
are not removed by leaving onboarding.

`catalog/packages.json` is the versioned local index, copied into the packed
core as metadata only. It lists goal, memory, plan, search-fetch, notifications,
code-intelligence, subagents and reducer. No optional package code is bundled or loaded
by browsing. No SyPi account, package download or lifecycle script is involved, and
opening Browse makes no network request. Source URLs are displayed as provenance;
SyPi never fetches them.

### Bundles

`catalog/bundles.json` (copied to `dist/catalog/` with `packages.json`) lists named sets of official packages:
`{ id, title, icon, description, plugins: [catalog ids] }`. It is validated against the catalog (every member is an
official package, no duplicates) by `node scripts/catalog.mjs` and again when the runtime reads it; an invalid or
missing file only removes the bundles, single packages still install.

Choosing bundles (in onboarding's Bundles step or the extension manager's Bundles tab) reviews every package they would
add, not yet installed, in one sheet that lists each package's permissions, tools, commands, source digest and files.
Nothing installs until you approve; then each package is installed through the same installer and review token as a
single package. A package that fails to review or install is reported with the runtime's reason and the others still
install. Removing a bundle removes its installed packages except those another fully installed bundle lists.

### Hosted community index (optional, user-initiated)

In **Browse**, **Search hosted index** performs one bare HTTPS GET of a static,
unsigned `index.json` (default
`https://git.jarodschupp.com/Synthryn/sypi-plugin-index/raw/branch/main/index.json`;
override with `SYPI_PLUGIN_INDEX_URL`, https only). The request carries no body,
query, cookie, credential, profile name, workspace path or installed-package
list. **Cancel search** aborts it. The last good result is cached owner-only
(0600) under `<state>/plugin-index/`; with no network, a captive portal, a
rollback (lower `revision`) or a same-revision rewrite the cache is shown and the
bundled catalog keeps working. Hosts that resolve to private addresses (typical
for a self-hosted forge) are refused unless you set
`SYPI_PLUGIN_INDEX_ALLOW_PRIVATE=1`.

Hosted entries are always **Community — unsigned**; the index can neither grant
`official` status nor shadow a bundled `origin`+`id`. A listed version is
immutable: if a later refresh carries a different manifest or archive digest for
the same origin/id/version, that entry is hidden and the original pin kept.
Selecting an entry executes nothing: the archive URL is shown as a reference,
you obtain the `.tgz` yourself, and the same digest-checked review and separate
approval used for the bundled catalog apply. "Ownership evidence" means only
that the declared publisher origin served the metadata; it is not a signature or
a safety review.

The index is generated by `node scripts/plugin-index.mjs --sources
catalog/index-sources.json --out <dir>` (scheduled by
`.forgejo/workflows/plugin-index.yml`, no server). The crawler reads publisher
**release declarations** (tag + manifest URL + archive URL + archive SHA-256,
directly or via an origin-hosted feed of at most 64 releases) under bounded
fetches: https only, default port, no credentials or IP literals, every DNS
answer public and the connection pinned to the checked address, at most three
same-origin redirects (the artifact check may follow public https redirects),
256 KiB for manifests/feeds and 32 MiB for artifacts. A manifest, artifact and
feed must live under the claimed origin (`https://host/owner/repo`) and the
manifest must claim exactly that origin, so another host or a lookalike path
cannot be impersonated. Artifact bytes are hashed in flight to confirm the
declared digest and discarded; nothing is stored, unpacked, mirrored or executed.

Each entry pins an exact source commit, version, archive SHA-256 and SHA-256 of
the source manifest serialized as compact JSON. Browse refuses different archive
bytes before requesting review, and refuses a different reviewed manifest,
identity or version. Digests establish byte identity, not signatures or a sandbox.
The existing runtime review independently verifies the actual local archive and
binds its digest to the separate approval.

To reproduce the pinned unsigned archives from a source checkout, first prepare
the canonical core build and each listed package's offline build dependencies
using its README, then run `node scripts/catalog.mjs`. This explicitly builds
the packages and writes `.cache/catalog/sypi-<id>-<version>.tgz`; it fails if sources
differ from the catalog commit or an archive differs from its pin. Enter the
resulting absolute archive path in Browse. This is a development operation, never
startup or onboarding behavior. Ordinary package-local `tar` packs have different
headers and therefore do not match these reproducible catalog pins.
Catalog archives include each package's explicit `package.json` file allowlist,
including runtime configuration files and declared distribution directories.

Maintainers updating the index first review its source commit, version and
manifest pins, then run `node scripts/catalog.mjs --update` to regenerate archive
pins. Use `--package <id>` to rebuild/verify or update only a changed package
without repeating unchanged package builds. Unknown selectors refuse before any
build. Review and commit that metadata change; artifacts remain outside core.

**Official (bundled catalog)** means SyPi-curated in-repository source;
**Community** means community attribution, not verified authorship. Both remain
**unsigned**, with the same full-user-access warning and explicit approval
requirement. Curation never grants capabilities or sandboxes package code.

`activateLocalGraph` validates the complete selected graph and supplied compatibility
inputs, requires matching approvals, stages every artifact, and calls the owner's
readiness implementation with the staged graph. That implementation must establish
real host/registration readiness and reject if it cannot. No database lock is held
across readiness. A compare-and-switch refuses a concurrent graph change; failed
precommit work never replaces the active revision. Returned success is a committed
transaction; the owner acknowledges it separately using `acknowledge`.

`currentGraphRevisionForAdmission` returns an independent selection snapshot for
**new admissions only**. Existing work retains its snapshot; this module does not
rewrite sessions, drafts, or admitted work. Host draining, state migration and
application admission integration are separate consumers of this private API.
Managed removal uses the same readiness/atomic generation publication for the
remaining package cohort. Failed readiness preserves the previous graph and
unrelated registrations; retained admitted snapshots can still keep the removed
bytes referenced. Withdrawal of already absent bytes invalidates prepared plans
but does not manufacture another live graph revision.

## Managed runtimes

A manifest runtime entry with `managed: true` and a kind other than `node` asks
SyPi to provide that prerequisite. Plugin processes always run on the host's
bundled Node, which is qualified (`managed: false` or `true` alike), never
downloaded. Nothing is ever fetched at browse time and a manifest cannot name a
download: pins come only from SyPi's own catalog
([`catalog.ts`](../packages/runtime/src/provisioning/catalog.ts); alpha cells
macOS arm64 and Linux x64; currently ripgrep 14.1.1, digests
equal the upstream `.sha256` files).

Review lists every download ("Downloads on approval": URL, size, SHA-256, target);
**approving the review is the explicit approval** of
exactly those pins. A managed runtime with no pin for this platform is shown as
unavailable and approval is refused. Provisioning then runs before activation:

- fetch over https only (redirects must stay https), exact pinned size and digest
  verified while streaming; any mismatch deletes everything;
- unpack into a staging directory inside `<state>/runtimes`, never executing
  anything; links must stay inside the runtime, hard links/devices are refused;
- the declared `entry` must exist; a receipt records the approved plan digest;
- publish by rename. A cancelled or failed provision leaves the previously
  installed runtime untouched; re-approving an identical plan downloads nothing.

The packages' processes receive `SYPI_MANAGED_RUNTIMES`, a JSON object mapping each
declared managed kind to its absolute entry path. Installed versions also satisfy
`runtimes` qualification at activation.

The provisioning library also implements adapters that no catalog entry uses yet
and that are only reachable with a user-approved plan: **npm** (one registry
tarball pinned by SRI sha512; no dependency resolution, no lifecycle scripts),
**Git** (one full 40-hex commit over https with hooks, filters and submodules
disabled and `.git` removed) and **script** (a sha256-pinned `sh`/`node` script run
once with a scrubbed environment, a timeout and bounded output). A script runs
with the user's authority and is not sandboxed; its approval text says so.

## Archive contract

The archive contains `plugin-manifest.json` at its root, exactly equal to the
reviewed manifest. Hash verification precedes decompression/extraction. The runtime
uses maintained `tar`, bundled with its runtime dependencies for offline installation,
never lifecycle scripts, downloads or package-manager hooks.
Limits: 32 MiB compressed archive, 32 MiB total file payload, 8 MiB per entry,
2,048 entries, and bounded decompressed headers/metadata. Absolute, traversal,
non-normalized, duplicate, case-insensitive/Unicode-normalization-equivalent,
file/directory-conflicting, backslash and drive-style paths are refused. Only regular
files and directories are allowed: **symlinks and hardlinks are rejected**, including
links that would remain inside the package. Special files are rejected as well.

Staging is keyed by package origin/id plus archive digest. Complete temporary trees
are sealed before publication: directories and owner-executable files use 0500,
other files use 0400. Archive ownership and special/group/other mode bits are not
preserved. Reuse compares contents and sanitized modes and refuses writable trees.
Compressed input is captured incrementally under a hard byte ceiling; exactly those
captured bytes are verified and extracted. Failed extraction is removed. Old
generations remain available; no automatic deletion, install replay or effect replay occurs.
On macOS a writable publication envelope is renamed atomically around the already
sealed `package` root; no package-root permission change occurs after publication.

## Receipts and recovery

Private-files ownership checks keep receipts outside the workspace in owner-only
storage. Active selection and transaction commit status are published in the same
atomic JSON replacement, so there is no separate pointer/receipt commit window.
`recover` marks prepared transactions interrupted without invoking readiness or
installers. Committed-but-unacknowledged transactions preserve the selected revision;
acknowledgement is idempotent. Recovery never automatically resumes installation,
runs scripts, or retries effects. Unused staged bytes can remain after interruption.

This uses the existing private-files durability contract: complete atomic replacement
on process interruption, **not a power-loss/fsync guarantee**. Corrupt or unreadable
receipts fail closed rather than interpreting them as an empty graph. Locks record
an owner PID and unique token. Only an owner proven absent by the OS is reclaimed;
live/reused PIDs, legacy locks and unknown ownership fail closed. Concurrent reclaimers
serialize against that exact token. A crash during reconciliation itself leaves a
reclamation guard requiring manual owner reconciliation; no live lock is broken.
