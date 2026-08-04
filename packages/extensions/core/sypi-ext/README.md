# sypi-ext

Installs and removes **optional extensions**. **Domain:** which extensions a
user has chosen, as distinct from which ones the product ships. Core is the set
a session cannot sensibly run without — editing, auth, approvals, context,
profiles, and this installer. Everything else is optional, and an optional
extension that is not installed is never resolved, never imported, and
contributes no tool schema and no prompt fragment to the request prefix. That
is the point: a registered tool costs its schema on every turn forever, so
bundling functionality a user does not want is a bill they pay for nothing.

**Two install paths, both first class.** A short name resolves through the
index we publish (the product catalog, `packages/coding-agent/src/core/
catalog/index.json`, seeded to `sypi/ext/index.json` on first run and
loaded later-wins: bundle, global state, trust-gated project override). Anything
else is taken as a source spec and passed through untouched —
`git:github.com/user/repo@v1`, `npm:@scope/pkg@1.2.3`, `https://…`, or a local
path. The second path is what keeps the first honest: an index that started
gatekeeping would be one users route around, and nothing breaks when they do.

**Where an install is recorded.** One source string in the `packages` array of
the host's `settings.json` — the same field the host's own installer writes.
Every other setting is preserved; an unreadable settings file is reported and
left exactly as it was rather than rewritten. The product's own manifest is
never touched, which is what makes the shipped default set and a user's chosen
extras separate things. After a change the command does a clean `ctx.reload()`,
since the extension set is resolved only at load time.

**Installing versus the profile gate.** The install list decides what exists;
the profile gate decides what runs among what exists. A gate written as a
whitelist is frozen against the names that existed when it was written, so an
extension installed later would land disabled with no explanation. Installing
therefore records the choice in the active profile's gate — added to a
whitelist, cleared from a blacklist — and the receipt says so. Removing forgets
the name rather than disabling it, since a blacklist entry left behind would
silently disable the extension again on reinstall. A profile with no gate is
left alone: absent already means enabled. Installs performed another way (a
hand-edited settings file, the host's own installer, a project settings entry)
miss that bookkeeping, so `session_start` names anything installed but not
running and says why. That check sees index entries and local-path packages;
a fetched package's names are not known until it is on disk.

**Bounding the transpile cache.** The loader keeps every extension module's
compiled form under `sypi/cache/transpile/`, keyed by the module's absolute
path, so recompiling a file overwrites its entry and the directory only grows
through paths that never come back — a checkout under a temp directory, an
extension that was removed, an install that moved. `session_start` schedules a
trim back under `ext.transpileCacheMb` (default 32), oldest write first, after
the hook returns so no start waits on it. Evicting a live entry costs one
recompile and makes it the newest entry rather than the oldest, and deleting
the directory by hand costs one slow start and nothing else.

**Refusals.** Installing a directory that declares no `sypi.extensionApi` range is
refused with the remedy stated, because install time is the last moment the
author can still be told what to add. A declared range that excludes the running
build is refused later, in the loader, before the module is imported — see
`spec/extension-api.md` for the range grammar and both diagnostics.

**Surface:** one command, `/extensions` (with `/ext` kept as a legacy alias), no
model-facing tool. Bare `/extensions` opens a centered two-pane board: the
extension list on the left, and a description pane on the right with the
selected entry's status, source, extension-api range, requirements, tools, and
its model-context token delta (the always-on provider-tools cost, measured from
the live tool registry and cacheable; not-installed entries show "—" because
there is no code to measure). Enter on an available entry switches the pane to
an inline install confirmation — requirement disclosure and integrity stay
visible — and accepting runs the install with a staged progress bar in the
pane. Enter on an installed entry removes it. `/extensions install <name|source>`
and `/extensions remove <name|source>` are the fast paths.

**Not yet.** The index is bundled and user-editable but is not refreshed over
the network, and an extension that lives outside this repository still cannot
resolve the shared core by a stable specifier. Both belong with the
core-absorption work, which owns where core lives and how it is published.

**Done when:** an install survives a restart, a removal leaves a working
session, the product manifest is unchanged by both, and `test.ts` passes under
`npm run check`.
