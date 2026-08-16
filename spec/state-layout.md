# State layout

Status: provisional.

Every filesystem location this project writes to or reads from in a user's
environment. A change here can orphan state a user already has on disk, so
each path is named, and each has a stated migration obligation.

## 1. Roots

The product state root is `~/.sypi`, overridden by the
`SYPI_CODING_AGENT_DIR` environment variable when it is set and non-empty.

```
~/.sypi/
```

No other directory is created in the user's home. Nothing is written into
the user's repository.

This product does not inspect, fall back to, copy, or migrate prior host-owned
state paths. A new owned root starts from its own seeded defaults; old paths
remain untouched.

### Credential store

The normal session runtime uses the active profile's
`profiles/<name>/auth.json` and `profiles/<name>/models.json`, so work and
personal logins do not share a file. A caller that explicitly supplies the
legacy root `auth.json` may still use the protected global store or its
0600 file fallback; that path is caller-owned and is not profile-isolated.

Where the platform credential store is reachable, the whole legacy auth
document lives in it under service `sypi`, account `auth`, and the legacy
`auth.json` is left holding `{}`.

An existing `auth.json` is moved into the store on first use rather than
copied into it. The file is blanked only after the store has been read back
and confirmed to hold the document, so a store that accepts a write and drops
it cannot lose a login. A machine with no reachable store, such as ssh, cron,
or a headless box with no secret service, keeps using the 0600 file it always
used. A run pointed at an auth path other than the product state root also
uses that file. One entry holds one document, so a caller naming some other
file gets that file.

Global `settings.json` selects with `credentialStore`: `auto` (default, store
where reachable), `keyring` (refuse the plaintext fallback), `file` (never
consult the store). Project settings are not consulted because a
checked-out repository must not be able to talk the credential store down to a
plaintext file. `SYPI_CREDENTIAL_STORE` takes the same three values and
overrides the setting for one run, for a non-interactive context that cannot
answer the modal prompt reading the store may raise.

## 2. Layout under the owned root

| Kind                | Path                              |
| ------------------- | --------------------------------- |
| singleton config    | `<root>/<domain>.json`            |
| resource collection | `<root>/<domain>/`                |
| per-project data    | `<root>/<domain>/<project-slug>/` |
| global switches     | `<root>/state.json`               |
| profile document    | `<root>/profiles/<name>.json`     |
| profile runtime     | `<root>/profiles/<name>/`         |
| per-session scratch | `<root>/scratch/<session>/`       |
| unpacked libraries  | `<root>/lib/`                     |
| transpile cache     | `<root>/cache/transpile/`         |
| session summaries   | `<root>/cache/sessions.json`      |
| web domain state    | `<root>/web/`                     |

Two domains never invent competing homes for one kind of resource.

### Project slug

Per-project directories are named:

```
<basename>-<first 8 hex chars of sha256(absolute path)>
```

The basename has every character outside `[A-Za-z0-9._-]` replaced with `_`.
The hash is taken over the resolved absolute path, so two checkouts of the
same repository at different paths get different slugs. This is deliberate. This
is a contract because a user's accumulated per-project state is addressed by
it: changing the hash length, the hash function, or the sanitization set
strands every existing project directory.

### Scratch

`<root>/profiles/<name>/scratch/<session>/` is throwaway per-session working
space for a profile-aware runtime. The
session component is reduced to a single path segment before use, so a
caller can never escape the scratch root; an empty or dot-only name becomes
`default`. Scratch directories older than a configured age are swept.
Symlinks are skipped during the sweep. The sweep never follows a link out of
the scratch root.

Scratch is exempt from migration obligations. It is defined as disposable,
and callers may not assume it survives a session boundary.

### Unpacked libraries

`<root>/lib/` holds loadable libraries the compiled binary carries inside
itself and writes out on first use, because a library has to exist as a file
before the operating system will load it. Each is written once, atomically,
under its plain name.

Like scratch, it is exempt from migration obligations: every file in it is a
copy of something the binary already contains, so deleting the directory costs
one extraction and never any state. Nothing else may write here. A library a
user supplied would be loaded in place of the one that shipped.

### Transpile cache

`<root>/cache/transpile/` holds the compiled form of every extension module
loaded at session start. It is deliberately not the operating system's temp
directory: that gets reaped on its own schedule, and the start after a reap
re-compiles everything and costs seconds for no reason a user can see.

Exempt from migration obligations, like scratch. Every entry is derived from
source the loader can read again, so deleting the directory costs one slow
start and never any state.

An entry is keyed by the module's absolute path, so recompiling a file replaces
its entry; the directory grows only through paths that never recur. It is
trimmed back under a configured size, oldest write first, after a session has
started rather than during one.

### Session summaries

`<root>/cache/sessions.json` holds one summary per session file. The summary
contains the header fields, message count, first message, and last activity time,
keyed by the file's path, size, and modification time. Listing sessions
otherwise reads every byte of every session file to count messages; a file
whose size and mtime are unchanged is not read again.

Exempt from migration obligations, like scratch: the file is derived from
session files the lister can read again, so deleting it costs one slow listing
and never any state. A key that does not match is a full re-read, which is what
makes a rewritten or truncated session file correct rather than stale.

### Profile sessions

`<root>/profiles/<name>/sessions/<project-slug>/` holds append-only session JSONL files. The
header's session-format integer is currently `4`. Version 4 adds content-free
`token_usage` entries (provider, model, input, output, cache-read, and
cache-write counts) and `retry` entries (provider, model, attempt, and
scheduled/succeeded/failed/cancelled outcome). They contain no prompt,
response, credential, or repository content.

Usage and retry records have exactly the same retention as their session. The
existing explicit `session delete` command removes the complete session file
and therefore purges its ledger records; there is no silent age or count
retention policy and no aggregate token-history file. Version 3 sessions are
migrated by changing only their header to version 4, because the new entry
kinds are additive and old message usage remains readable.

### Web browser runtimes

`<root>/web/spa-domains.json` remembers domains whose plain page required a
browser. Entries expire and contain no page content.

Managed browser artifacts live at
`<root>/web/browsers/<runtime-id>/<version>/`. `ready.json` has on-disk
revision `1` and records the runtime id, fixed version, platform, artifact
SHA-256, and relative executable path. The version directory becomes visible
only after download, integrity verification, extraction, and ready-marker
creation succeed in a sibling temporary directory. A failed or cancelled
install removes its temporary directory.

Browser artifacts are machine-wide and outside profile control. The ordered
list that enables them remains profile-scoped. Removing one version deletes
only its exact version directory. System-detected and user-managed browsers
are never copied into or removed from this collection.

## 3. Profile namespaces

The profile runtime directory may contain `permissions/`, `sessions/`,
`memory/`, `scratch/`, and `cache/`. Profile-aware domain stores create these
directories lazily. Legacy or extension-owned stores may remain at their
global domain path until that consumer opts into the profile state seam.
Profile clone copies configuration only; it does not copy credential, session,
or live runtime files.

The installed package catalog, bundled binaries, process state, machine-wide
settings, project trust records, environment credentials, hard safety floors,
parent/child tool ceilings, and extension-owned global stores remain outside
profile control by design.

## 4. Project-local override

Exactly one in-repository path is honored:

```
<cwd>/.sypi/
```

It is created by the user, never by this project, and is trust-gated. Its
absence is normal and is never an error. Resources load later-wins across
three layers:

1. bundled defaults, resolved relative to the owning module
2. the global state directory
3. the project override

## 5. Seeding

Each domain seeds its bundled plain-text defaults on session start,
independently and idempotently. Seeding writes only when the target is
absent, and sets an active selection only when it is unset. A user's edits
are never overwritten.

An old seed is retired or migrated only when its bytes still match a known
old version exactly. Bytes that do not match are treated as a user edit and
left alone.

Tokens, databases, virtual environments, and other runtime artifacts are
created lazily on first use, never by seeding.

A malformed file is skipped and reported as a startup diagnostic rather
than failing the session. The exception is a safety registry, which fails
closed: a registry that decides whether an operation is dangerous is
useless if a parse error turns it into permission.

## 6. Migration

Migration code branches on the recorded spec set and on per-artifact
on-disk version integers. It never branches on the product version. A
product version is a build identifier; an artifact's own recorded integer is
the only thing that says what shape the bytes on disk actually have.

An artifact whose on-disk shape changes carries its own integer, bumped
independently of every other artifact and of the product.

## 7. What moves

The exact paths and their precedence are expected to be revisited by the
core-absorption work, which is what makes this file provisional. The
current paths stand until then, and change only through this file. The
project-slug format, the single-owned-root rule, and the
migration-branching rule in section 5 are not expected to move.
