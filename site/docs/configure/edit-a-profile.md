# Change a profile setting

Every profile is one JSON file. Change a field in the terminal interface, or in your own editor.

```bash
cat ~/.sypi/profiles/economy.json
```

Trimmed and reformatted, the seeded `economy` profile reads:

```json
{
  "description": "a small or cheap model - can read files, edit the project, and run local build and test commands; refuses network commands, git history changes, and anything unrecognized",
  "effort": "low",
  "compaction": { "autoCompact": true, "threshold": 0.7, "maxToolResultChars": 4000 },
  "scope": { "maxFiles": 2, "maxLines": 60 },
  "plan": { "minSteps": 5 }
}
```

Change a value and save. Each block is read again the next time its owner needs it. Run `/reload`
to pick up a change that has already been read this session.

## Where profile files live

| Layer            | Path                           | Read when              |
| ---------------- | ------------------------------ | ---------------------- |
| global profile   | `~/.sypi/profiles/<name>.json` | always                 |
| project override | `<repo>/.sypi/profile.json`    | the project is trusted |
| project pin      | `<repo>/.sypi/profile`         | the project is trusted |

Set `SYPI_CODING_AGENT_DIR` to move the state directory. The `profiles/` directory moves with it.

## Edit a profile in the terminal interface

Open the profiles category, select a profile, and choose `edit settings` for the guided field
browser, or `edit profile` for the complete JSON document.

```
/settings profiles
```

The guided browser exposes every typed field in the profile registry, including extension-owned
profile blocks. Search by field name, then choose from the safe values shown in the field modal;
`inherit` removes an override. Only open-ended values such as model IDs, paths, URLs, and commands
offer custom input. Structured values such as hooks, provider maps, or command policies open a
validated JSON editor. The browser groups fields by profile block so the advanced controls remain
discoverable without making the main settings list unwieldy.

The profile picker also includes `new profile` for a guided blank profile and `save current as new
profile` when you want a copy of the effective profile without switching to it. From a profile's
action list, `save as new profile` does the same for that selected profile.

Choose `edit profile` to open the profile as pretty-printed JSON with the title
`profile · <name> · edit JSON object`.
Press `ctrl+g` to open the same text in your external editor. Press esc to go back without saving.

On save, SyPi validates the JSON shape and every declared value before writing the file:

```
profile: economy saved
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

The JSON editor refuses the save, reports the parser's message, and puts your draft back into the
editor. A parse error never discards your edits.

An object is required at the top level:

```
profile JSON must be an object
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
