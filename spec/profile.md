# Profile document

Status: provisional.

A profile is the user's authority and configuration boundary. It is the unit a
user can switch, clone, pin to a trusted project, and keep separate from other
contexts such as work and personal use.

## 1. Location and selection

Profiles live at:

```
<state-root>/profiles/<name>.json
```

Profile-owned runtime state lives below the matching directory:

```
<state-root>/profiles/<name>/
```

The active profile is resolved in this order, first hit wins:

1. `<cwd>/.sypi/profile`, a user-created project pin, when project trust is
   active.
2. `activeProfile` in the global state file.
3. `trusted`, the safe default shipped by SyPi.

SyPi seeds four profiles on first setup. Their labels are for people; their
stable ids are used in file names, commands, and permission rulesets:

| Label       | Stable id  | Starting stance                                                                                  |
| ----------- | ---------- | ------------------------------------------------------------------------------------------------ |
| Personal    | `trusted`  | broad personal access; unfamiliar actions ask                                                    |
| Work        | `focused`  | local project work; network, history rewrites, and home/system writes are blocked                |
| Research    | `cautious` | local research and review; network, history changes, and unfamiliar actions ask                  |
| Locked down | `locked`   | strict local-only work; network, history changes, home/system writes, and unknown actions refuse |

Seeds are idempotent and never overwrite an existing profile. A picker may use
the label, but `/profile`, profile paths, and permission rulesets use the
stable id.

A named profile that does not exist on disk is an error when selected or
cloned. A malformed profile is reported and falls back to the last safe
selection; safety registries fail closed.

## 2. Shape

A profile is a JSON object. Every field is optional. Unknown fields are
preserved on read and write, which keeps a profile forward-compatible.

The machine-readable schema is `profile.schema.json` at the repository root.
It is generated from the source of truth in core and guarded against drift by
a test.

Schema SHA-256: `sha256:29aeb9d8b3742769a97a55d41b0b3b0b138fa34b0b91e7a81cd81c8fa691c85d`.

The digest binds that generated artifact to this normative file. Changing the
schema requires a classified profile-spec revision as well as schema
regeneration.

## 3. Profile-owned state

The active profile owns the following runtime namespaces:

| Namespace   | Default location                              | Purpose                                                               |
| ----------- | --------------------------------------------- | --------------------------------------------------------------------- |
| permissions | `profiles/<name>/permissions/`                | rulesets, learned denials, and guard state                            |
| credentials | `profiles/<name>/auth.json` and `models.json` | profile login and non-secret model configuration                      |
| sessions    | `profiles/<name>/sessions/<cwd-key>/`         | conversation history and branches                                     |
| memory      | `profiles/<name>/memory/`                     | profile memory state when a memory consumer opts into profile storage |
| scratch     | `profiles/<name>/scratch/`                    | profile scratch state                                                 |
| cache       | `profiles/<name>/cache/`                      | profile cache state                                                   |

`/profile <name>` in a managed runtime is a hot switch: it persists the
selection, tears down the old extension and permission runtime, opens the
target profile's session namespace, and creates a new runtime generation.
Explicit custom session/auth paths and the legacy global paths remain available
to migration callers through explicit options; they are not profile-isolated.

Extensions and skills are selected by the profile's `extensions` and `skills`
gates. MCP server configuration is read from the profile's `mcp` block. The
installed package catalog and bundled extension binaries remain shared product
resources; a profile controls whether an installed extension is loaded, not
whether the binary exists on disk.

Credentials are never copied by profile clone. A clone copies user-editable
profile configuration, strips credential-shaped fields and live runtime state,
and starts with an empty profile-owned credential/session namespace.

## 4. Permissions and tool requests

Permission answers have different lifetimes:

- `allow once` and `deny once` affect only the current authority ledger.
- `always allow` and `always deny` write a rule into the active profile's
  permission namespace.
- hard safety floors, tool ceilings, and quarantine can still reject a call
  after a profile rule matches.

Delegation through the `agent` tool is an internal capability. A child cannot
ask its user to grant a tool that its parent did not grant; child tool ceilings
are enforced before permission prompting. Child processes receive the calling
profile name, revision, and runtime generation, and launch with that profile
selected. A child may narrow authority but never widen its parent's ceiling.

The optional `tools` field caps the main agent and every child. The optional
`subagentTools` field adds a second profile-owned cap for newly launched
children. A child's effective tool set is the intersection of its role tools,
both applicable profile caps, and its runtime parent ceiling. An explicit empty
list grants no tools; an absent field inherits the next broader source.

## 5. What is not controlled by profiles

Profiles are the authority boundary, but they do not own everything in the
product:

- the global active-profile pointer, project trust records, and migration
  markers;
- hard safety floors, process identity, parent/child authority ceilings, and
  the terminal/UI process itself;
- the installed package catalog, bundled binaries, and package-manager
  transaction state;
- machine-wide presentation and process settings in `settings.json`,
  keybindings, and terminal capabilities;
- extension-owned caches and sidecar stores that have not opted into the
  profile state seam;
- environment-provided credentials and credentials held by an external OS
  keyring unless a caller explicitly supplies a profile-bound store;
- explicit `--session-dir`, SDK custom session managers, explicit auth/model
  paths, and other caller-owned overrides;
- repository files and trusted project overrides, which remain owned by the
  repository and are only read after trust.

These are intentionally global or caller-owned. Copying them into every
profile would either weaken safety or create silent drift.

## 6. Toggle gates and domain blocks

`extensions` and `skills` are toggle gates:

```json
{ "enabled": ["..."], "disabled": ["..."] }
```

An `enabled` allowlist wins over a `disabled` blocklist. An absent, empty,
mistyped, or unreadable gate means everything is enabled. Gates fail open so a
malformed profile does not remove the configuration surface.

Every other top-level key is a domain configuration block. A domain reads only
its own block. Invalid fields fall back to that domain's default and produce a
diagnostic; one bad field never invalidates the whole profile.

`promptGuidelines` is an array of objects with a required non-empty `text`
string and an optional `enabled` boolean. When present, including when empty,
it replaces the base prompt guideline list. When absent, built-in guidelines
apply.

## 7. Clone, trust, and revision

The profile editor provides clone/create/delete flows with collision checks.
Clone is a data operation, not a credential or runtime migration. Project
profile pins and project overrides are honored only after explicit project
trust. A profile context captures the effective name, immutable body digest,
trust decision, state namespaces, and runtime generation so stale extensions
and children can be identified after a switch.
