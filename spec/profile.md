# Profile document

Status: provisional.

A profile is the user's configuration document. Its fields are a contract:
a user who has written a profile file expects it to keep working, and an
editor resolving the published schema expects the schema to keep describing
it.

## 1. Location and selection

Profiles live at:

```
<state-root>/profiles/<name>.json
```

The active profile is resolved in this order, first hit wins:

1. `<cwd>/.sypi/profile` — a user-created project pin, whose trimmed contents name a
   profile. An empty or unreadable pin falls through rather than failing.
2. `activeProfile` in the global state file.
3. `personal`, the default name.

A named profile that does not exist on disk is not an error; it reads as an
empty profile. This keeps a pinned project usable on a machine that has not
been set up yet.

## 2. Shape

A profile is a JSON object. Every field is optional. Unknown fields are
preserved on read and write, which is what makes forward compatibility
possible: a profile written by a newer build does not lose its unrecognized
blocks when an older build rewrites it.

The machine-readable schema is `profile.schema.json` at the repository
root. It is generated from the source of truth in core and guarded against
drift by a test, so the committed file and the running code cannot disagree.
Editors resolve it through the `$schema` key.

Schema SHA-256: `sha256:9388b54a339d0e873545bca02850f8443d9ba8c15f8fe55ae832804b5d56851b`.

The digest binds that generated artifact to this normative file. Changing the
schema therefore requires a classified profile-spec revision as well as schema
regeneration.

Two field categories are normative here:

### Toggle gates

`extensions` and `skills` are toggle gates:

```json
{ "enabled": ["..."], "disabled": ["..."] }
```

An `enabled` allowlist wins over a `disabled` blocklist when both are
present. A gate that is absent, empty, mistyped, or unreadable means
everything is enabled — gates fail open, so a malformed profile degrades a
user's configuration rather than removing their tooling.

The extension gate applies only to installed optional packages. Required
product behavior, including the profile editor itself, is core and never
enters the gate. A configuration surface that can lock the user out of the
configuration surface is a defect, not a feature.

### Domain blocks

Every other top-level key is a domain's configuration block, named for the
domain that owns it. A domain reads only its own block. A field whose value
fails coercion is dropped with a diagnostic and the domain's default is
used; one bad field never invalidates a whole profile.

`promptGuidelines` is an array of objects with a required, non-empty `text`
string and an optional `enabled` boolean. An entry is included unless
`enabled` is `false`. When the array is present, including when it is empty, it
replaces the base prompt's built-in guideline list. When the field is absent,
the built-in list applies. Tool-owned guidelines and package-owned session
policy are separate and still append.

This array replaces the pre-0.5 boolean contract and is breaking. Migrate
`true` by removing the field. There is no behavior-preserving mechanical
migration for `false`: the old toggle controlled legacy session add-ons, while
the array owns the base list. Choose absence for the defaults or `[]` for no
base guidelines. A current array reader treats an old boolean as no custom
list. An older reader preserves an array but cannot apply its entries and uses
its own built-in behavior. Profiles that must cross that version boundary can
be preserved by both versions, but cannot request custom guideline text until
all readers support the array contract.

## 3. What is a profile field and what is not

Profile fields carry differences a user legitimately holds between
contexts — a work setup and a personal setup. Global tunables, registries,
live selections, and protected data belong in the global state file, not in
a profile: they are not per-context, and duplicating them across profiles
makes them drift.

A constant belongs in code only when it encodes invariant behavior. A
plausibly tunable value is promoted to configuration rather than hardcoded
shut.

## 4. What moves

Domain blocks are added and reshaped as domains change; the block set is
not frozen and is not enumerated in this file — the committed schema
enumerates it, and the schema is the artifact to diff. What this file fixes
is the resolution order in section 1, the fail-open gate semantics, the
unknown-field preservation rule, and the per-field coercion behavior.

The split between profile fields and global state in section 3 is expected
to be restated precisely by the state-layout work, which is what makes this
file provisional.
