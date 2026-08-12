# Switch profiles

A profile is the boundary for your working context: permissions, logins, model
configuration, enabled extensions and skills, MCP settings, sessions, and
profile-owned state.

```text
/profile focused
```

In a managed runtime, switching is hot. SyPi saves the selection, tears down
the old profile runtime, opens the target profile's session namespace, and
starts a fresh runtime generation. The previous profile's conversation and
permissions remain in its own namespace.

## The four starting profiles

SyPi seeds these profiles once. Existing files are never overwritten.

| Picker label | Stable id  | Default stance                                                                                                |
| ------------ | ---------- | ------------------------------------------------------------------------------------------------------------- |
| Personal     | `trusted`  | broad personal access to shell, edits, network, and git history; unfamiliar actions ask                       |
| Work         | `focused`  | work-safe local access to project edits, builds, and staged changes; network and sensitive writes are blocked |
| Research     | `cautious` | local read, edit, build, and test access; network, history changes, and unfamiliar actions ask                |
| Locked down  | `locked`   | strict local-only access; network, history changes, sensitive writes, and unknown actions are refused         |

They are starting points, not special immutable modes. Edit or clone one to
make your own stance.

The picker shows the friendly label. Commands, file names, and permission
rulesets use the stable id in the table.

## Create or clone a profile

Open the profile board:

```text
/settings profiles
```

Select `new profile` or choose an existing profile and select `duplicate`.
Clone checks the name for collisions, preserves editable profile fields, and
does not copy credentials or live session/runtime state. A duplicate starts
with its own permissions, login files, sessions, memory, scratch, and cache
namespace.

## Where profile state lives

```text
~/.sypi/profiles/<name>.json
~/.sypi/profiles/<name>/permissions/
~/.sypi/profiles/<name>/auth.json
~/.sypi/profiles/<name>/models.json
~/.sypi/profiles/<name>/sessions/<cwd-key>/
```

Set `SYPI_CODING_AGENT_DIR` to move the state root. The profile tree moves
with it.

The global `settings.json`, active-profile pointer, project-trust records,
installed package catalog, bundled binaries, and extension-owned stores remain
shared. They are machine or product substrate, not profile authority. A
profile gate can disable an installed extension, but cloning a profile does
not duplicate the extension package itself.

The active name is stored globally in `state.json` because it is a pointer,
not profile-owned data:

```json
{ "activeProfile": "focused" }
```

## Pin one project

Write a profile name into a trusted project's `.sypi/profile` file:

```bash
mkdir -p .sypi && printf '%s\n' focused > .sypi/profile
```

SyPi ignores that pin until project trust is granted. Once trusted, the project
pin outranks the global active profile for that project only.

## Permission answers

`allow once` and `deny once` live only in the current runtime ledger. `always
allow` and `always deny` are saved under the active profile's permission
namespace. Safety floors and a child agent's parent-granted tool ceiling still
override profile rules.

The `agent` delegation tool is handled as an internal capability. A child never
asks the user to grant delegation, and it cannot prompt to widen a tool set its
parent did not grant. Children inherit the calling profile name and runtime
identity, then may narrow authority further.

## Explicit legacy paths

Custom `--session-dir` values, SDK-provided session managers, and explicit auth
or model paths are caller-owned overrides. They are intentionally not moved by
a profile switch. Migration callers can explicitly request the old global
paths; normal profile startup uses the profile namespace.

## Next

- [Change a profile setting](edit-a-profile.md)
- [Profile fields](../reference/profile-fields.md)
- [Write a permission rule](write-a-permission-rule.md)
