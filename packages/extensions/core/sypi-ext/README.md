# sypi-ext

Installs and removes **optional extensions**. The domain tracks extensions a
user has selected separately from extensions shipped with the product. Core
contains the extensions required for a session: editing, authentication,
approvals, context, profiles, and this installer.

An optional extension that is not installed is not resolved or imported. It
adds no tool schema or prompt fragment to the request prefix. A registered
tool costs its schema on every turn, so unselected functionality adds no cost.

**Two install paths.** A short name resolves through the published index. The
product catalog at `packages/coding-agent/src/core/catalog/index.json` seeds
`sypi/ext/index.json` on first run. Later loads win in this order: bundled data,
global state, then a trust-gated project override.

Any other value is passed through as a source spec, such as
`git:github.com/user/repo@v1`, `npm:@scope/pkg@1.2.3`, `https://…`, or a local
path. The source path remains available when the index does not contain an
entry.

**Where an install is recorded.** The package writes one source string to the
`packages` array in the host's `settings.json`, the field used by the host
installer. Every other setting is preserved. An unreadable settings file is
reported and left unchanged. The product manifest is never modified, so the
shipped set remains separate from selected extras. The command calls
`ctx.reload()` after a change because the extension set resolves at load time.

**Installing versus the profile gate.** The install list determines what exists.
The profile gate determines what runs. A whitelist is fixed to the names that
exist when it is written. A later install would otherwise remain disabled
without an explanation.

Installing adds the name to a whitelist or removes it from a blacklist. The
receipt reports the change. Removing forgets the name instead of disabling it,
so a stale blacklist entry cannot disable the extension after reinstall. A
profile without a gate remains unchanged because an absent gate means enabled.

Other install paths can miss this bookkeeping. On `session_start`, the
extension reports installed packages that are not running and explains why.
The check sees index entries and local-path packages. A fetched package's names
are unknown until it is on disk.

**Bounding the transpile cache.** The loader stores compiled extension modules
under `sypi/cache/transpile/`, keyed by absolute module path. Recompilation
overwrites an entry. The directory grows when paths do not return, such as a
temporary checkout, a removed extension, or a moved install.

`session_start` schedules a trim below `ext.transpileCacheMb` (default 32),
oldest write first. The trim runs after the hook returns. Evicting a live entry
causes one recompile and makes that entry newest. Manual directory removal adds
one slow start.

**Refusals.** A directory without a `sypi.extensionApi` range is refused with
the required remedy. A declared range that excludes the running build is
refused by the loader before import. See `spec/extension-api.md` for the range
grammar and both diagnostics.

**Surface:** the Settings > extensions catalog, plus hidden explicit command
paths (`/extensions install|remove` and the `/ext` alias), with no model-facing
tool. The catalog opens a centered two-pane board: the
extension list on the left, and a description pane on the right with the
selected entry's status, source, extension-api range, requirements, author,
license, tools, and its model-context token delta (the always-on provider-tools
cost, measured from the live tool registry and cacheable; not-installed entries
show "—" because there is no code to measure). Every row carries a trust line
that names the entry's standing: "official entry - source pinned and
integrity-checked at install" for catalog entries this project publishes, and
"third-party - not reviewed or verified by sypi" for everything else. Enter on
an available entry switches the pane to an inline install confirmation — the
trust statement, author, license, requirement disclosure, and integrity stay
visible — and accepting runs the install with a staged progress bar in the
pane. Enter on an installed entry removes it. `/extensions install
<name|source>` and `/extensions remove <name|source>` remain fast paths for
scripts and direct use.
Sources installed straight through the package layer that the index does not
cover (a third-party npm or git source) appear in the board as installed rows
synthesized from the fetched package, so they can be inspected and removed like
any other extension.

**What is and is not checked at install time.** For an official catalog entry
the recorded integrity is verified against the actual fetch — the sha512 of the
decompressed npm tarball, or the git commit sha of the checked-out ref — and a
mismatch or an unpinned official entry refuses the install. For a third-party
source nothing about the code is verified: the fetched package is preflighted
(declared `sypi.extensionApi` range, manifest-owned entries) and a git
checkout the catalog does not pin installs its dependencies with
`--ignore-scripts`, but there is no code review, no sandbox, and no safety
claim. The install confirmation says so. Whether an extension's tools then act
with your permissions is governed by the profile's permission stance, like
every other extension.

**Not yet.** The index is bundled and user-editable but is not refreshed over
the network, and an extension that lives outside this repository still cannot
resolve the shared core by a stable specifier. Both belong with the
core-absorption work, which owns where core lives and how it is published.

**Done when:** an install survives a restart, a removal leaves a working
session, the product manifest is unchanged by both, and `test.ts` passes under
`npm run check`.
