# Change a profile setting

Every profile is one JSON file. Change a field in the terminal interface, or in your own editor.

```bash
cat ~/.sypi/profiles/focused.json
```

Trimmed and reformatted, the seeded `focused` profile reads:

```json
{
  "description": "work-safe local access: project edits, builds, and staged changes; network, history rewrites, and home/system writes are blocked",
  "permissions": "focused"
}
```

Change a value and save. Use `/reload` for an in-place settings/resource reload,
or switch away and back when you need a fresh profile runtime and session
namespace.

For guided permission changes, open `/settings` and choose `permissions`. That
view edits the same active profile document and shows when a trusted project
override owns the effective value.

## Where profile files live

| Layer            | Path                           | Read when              |
| ---------------- | ------------------------------ | ---------------------- |
| global profile   | `~/.sypi/profiles/<name>.json` | always                 |
| project override | `<repo>/.sypi/profile.json`    | the project is trusted |
| project pin      | `<repo>/.sypi/profile`         | the project is trusted |

Set `SYPI_CODING_AGENT_DIR` to move the state directory. The `profiles/` directory moves with it.

## Edit a profile in the terminal interface

Open the profiles category, select a profile, and choose `edit settings` for the guided field
browser.

```
/settings profiles
```

The guided browser exposes every typed field in the profile registry, including extension-owned
profile blocks. Start with a section, search by field name, then choose from the safe values shown
in the field modal; `inherit` removes an override. Only open-ended values such as model IDs, paths,
URLs, and commands offer custom input. Structured values such as hooks, provider maps, thresholds,
and command policies open their own guided controls, so lists, maps, and nested values are edited
one item at a time instead of as a serialized document.

The `tools` section lets a profile choose its active tool names one at a time. Leave it inherited to
use the normal session set, or save an empty list when a profile should start without tools. Unknown
names are ignored and explicit command-line tool restrictions still narrow the result.

The profile picker also includes `new profile` for a guided blank profile and `save current as new
profile` when you want a copy of the effective profile without switching to it. From a profile's
action list, `save as new profile` does the same for that selected profile.

The separate `system prompt` tab shows the exact effective prompt sent by the live session. Edit
`base instructions` to replace the generated base for this profile, or `append instructions` to
add plain-text guidance after it. Tools, skills, project context, and the working directory remain
runtime-generated. Clearing a layer restores inheritance and saving reloads the session before the
preview updates.

Every control validates its value before writing the profile file:

```
profile: focused saved
```

## Edit the file directly

Open `~/.sypi/profiles/<name>.json` in any editor. A profile is a plain JSON object and every field
is optional. Two rules matter:

- SyPi keeps fields it does not recognise. A profile written by a newer build keeps its unknown
  blocks when an older build rewrites it.
- SyPi strips `$schema` and `name` when it resolves the profile, so neither key changes behaviour.

## What happens when a value is wrong

SyPi reads a profile one key at a time. A key with a bad value falls back to its own default and
warns once per session. The keys beside it keep working.

```
profile setting "statusline.tempo" is invalid (got "yes") — using the default
```

A field that is absent takes its default silently, because an absent field is a choice rather than
a mistype.

## What happens when the whole file is unparseable

When editing the file directly, the top level must remain an object:

```
profile: top-level value must be an object
```

## How a project override layers

A trusted project may ship `.sypi/profile.json`. SyPi merges it over the global profile one level
deep: a block present in both has its keys merged, and any other value is replaced outright.

Given a global profile with `"scope": { "maxFiles": 12, "maxLines": 600 }` and a project override
with `"scope": { "maxFiles": 3 }`, the effective profile is `maxFiles: 3` and `maxLines: 600`.

If the override cannot be read, SyPi keeps the global profile and says why:

```
profile: project override ignored at /repo/.sypi/profile.json: invalid JSON; repair or remove the file
```

Until you grant project trust, SyPi never opens the file. See
[project trust](../about/security.md#project-trust-and-what-it-turns-on).

## Turn extensions and skills on or off

`extensions` and `skills` are toggle gates with the same shape:

```json
{
  "extensions": { "disabled": ["netpeek", "swagger"] },
  "skills": { "enabled": ["release-notes"] }
}
```

An `enabled` list is an allowlist and wins over `disabled`. A gate that is absent, empty, or
mistyped allows everything, so a broken gate never removes your tooling.

## Hide or rename a command

The `commands` block takes four keys: `hidden`, `disabled`, `rename`, and `alias`.

```json
{
  "commands": {
    "hidden": ["minimax"],
    "rename": { "checkpoint": "cp" },
    "alias": { "s": "settings" }
  }
}
```

A rename that collides with a name already in use is skipped, and so is an alias whose target does
not exist.

## Next

- [Profile fields](../reference/profile-fields.md) — every field, its default, and what it controls
- [Switch profiles](switch-profiles.md) — pick the profile that fits the work in front of you
- [Change a setting](change-a-setting.md) — when to edit `settings.json` instead
