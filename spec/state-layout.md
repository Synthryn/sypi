# State layout

Status: provisional.

Every filesystem location this project writes to or reads from in a user's
environment. A change here can orphan state a user already has on disk, so
each path is named, and each has a stated migration obligation.

## 1. Roots

The host agent's home directory is `~/.pi/agent`, overridden by the
`PI_CODING_AGENT_DIR` environment variable when it is set and non-empty.
This project owns exactly one subtree of it:

```
<agent-home>/sypi/
```

No other directory is created in the user's home. Nothing is written into
the user's repository.

Three files under `<agent-home>` are read, not owned — they belong to the
host and exist whether this project is installed or not:

| Path            | Role                                    |
| --------------- | --------------------------------------- |
| `settings.json` | host settings, patched by the installer |
| `auth.json`     | host OAuth store                        |
| `extensions/`   | where the host loads extensions from    |

## 2. Layout under the owned root

| Kind                | Path                              |
| ------------------- | --------------------------------- |
| singleton config    | `<root>/<domain>.json`            |
| resource collection | `<root>/<domain>/`                |
| per-project data    | `<root>/<domain>/<project-slug>/` |
| global switches     | `<root>/state.json`               |
| per-session scratch | `<root>/scratch/<session>/`       |

Two domains never invent competing homes for one kind of resource.

### Project slug

Per-project directories are named:

```
<basename>-<first 8 hex chars of sha256(absolute path)>
```

The basename has every character outside `[A-Za-z0-9._-]` replaced with `_`.
The hash is taken over the resolved absolute path, so two checkouts of the
same repository at different paths get different slugs — deliberately. This
is a contract because a user's accumulated per-project state is addressed by
it: changing the hash length, the hash function, or the sanitization set
strands every existing project directory.

### Scratch

`<root>/scratch/<session>/` is throwaway per-session working space. The
session component is reduced to a single path segment before use, so a
caller can never escape the scratch root; an empty or dot-only name becomes
`default`. Scratch directories older than a configured age are swept.
Symlinks are skipped during the sweep — a sweep never follows a link out of
the scratch root.

Scratch is exempt from migration obligations. It is defined as disposable,
and callers may not assume it survives a session boundary.

## 3. Project-local override

Exactly one in-repository path is honored:

```
<cwd>/.pi/sypi/
```

It is created by the user, never by this project, and is trust-gated. Its
absence is normal and is never an error. Resources load later-wins across
three layers:

1. bundled defaults, resolved relative to the owning module
2. the global state directory
3. the project override

## 4. Seeding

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

## 5. Migration

Migration code branches on the recorded spec set and on per-artifact
on-disk version integers. It never branches on the product version. A
product version is a build identifier; an artifact's own recorded integer is
the only thing that says what shape the bytes on disk actually have.

An artifact whose on-disk shape changes carries its own integer, bumped
independently of every other artifact and of the product.

## 6. What moves

The exact paths and their precedence are expected to be revisited by the
core-absorption work, which is what makes this file provisional. The
current paths stand until then, and change only through this file. The
project-slug format, the single-owned-root rule, and the
migration-branching rule in section 5 are not expected to move.
