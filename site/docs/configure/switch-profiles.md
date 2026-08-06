# Switch profiles

A profile is a named set of working defaults. SyPi ships four of them, and one is always active.

```
/profile work
```

SyPi answers with a status line:

```
profile: work
```

The switch applies to the session you are in. SyPi reloads extensions, skills, prompt templates,
permission rules, and settings, and clears any permission quarantine.

## What a profile holds

A profile is one JSON file of working defaults. It can set the permission ruleset, the approval
posture, the default effort, compaction limits, scope limits, statusline segments, and about fifty
other blocks. See [Profile fields](../reference/profile-fields.md) for the full list.

A profile holds no credentials. Keys and tokens stay in the credential store.

## The four profiles SyPi seeds

SyPi writes these four files when it first sets up your state directory. It never overwrites a file
that already exists, so your edits survive every later launch.

| Profile    | Its own description                                                                                                                                                        | What it turns on                                                                                                                                                                                                                                        |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `personal` | your own machine - can run shell commands, edit any file, reach the network, and rewrite git history; only the safety floor refuses destructive commands                   | the `personal` permission ruleset (a blanket allow; the safety floor is the only refusal), memory capture and re-search, terminal hyperlinks and marks, the context meter and the usage peak                                                            |
| `work`     | someone else's codebase - can run shell commands, edit files, and reach the network; cannot commit or rewrite git history, cannot run database commands                    | the `work` permission ruleset, `suggest` approvals, a shadow sandbox that asks on request, a 3-file 80-line scope cap, memory off, the context meter and the egress counter                                                                             |
| `frontier` | a top-tier model - can run local shell commands, edit any file, and rewrite git history; network commands and anything unfamiliar ask before running                       | the `frontier` permission ruleset (local read/build + git allowed, unknown and network commands ask), `high` effort, compaction at 0.85 with segments, a 12-file 600-line scope cap, memory including consolidation, the done gate and receipts         |
| `economy`  | a small or cheap model - can read files, edit the project, and run local build and test commands; refuses network commands, git history changes, and anything unrecognized | the `economy` permission ruleset (local read/build + read-only git allowed, everything else refused), `low` effort, compaction at 0.7 with tool-result truncation, a 2-file 60-line scope cap, a 5-step plan minimum, the done gate and test-on-nonzero |

`personal` is the profile SyPi selects on a clean install.

## Switch from the Settings screen

Open the Settings screen and pick the `profiles` category.

```
/settings profiles
```

The left pane lists every profile in your state directory. The right pane shows the selected
profile's description, where it came from, and four facts drawn from its fields: `model`,
`permissions`, `memory`, and `changes`. Fields the summary does not cover are counted, and
`edit profile` shows the raw JSON.

Press enter on a profile to open its actions:

| Action           | What it does                               |
| ---------------- | ------------------------------------------ |
| use this profile | applies it to this session                 |
| duplicate        | copies it to `<name>-2` and opens the copy |
| delete           | moves it to a timestamped backup           |
| edit profile     | opens the JSON editor                      |
| back to profiles | returns to the list                        |

## Where your choice is saved

The active profile name lives in the global state file.

```bash
cat ~/.sypi/state.json
```

```json
{
  "cache": {
    "effortMigratedFromModels": true
  },
  "activeProfile": "work"
}
```

Profile files themselves live one directory down.

```bash
ls ~/.sypi/profiles/
```

```
economy.json  frontier.json  personal.json  work.json
```

## Pin a profile to one project

Write the profile name into a file in the repository's own `.sypi/` directory.

```bash
mkdir -p .sypi && echo work > .sypi/profile
```

SyPi reads that pin only after you grant project trust. A pin beats the saved global choice, so
`/profile personal` in a pinned project reports the switch and then keeps using the pinned profile:

```
profile: personal saved; effective profile remains work due to project profile pin
```

SyPi resolves the active profile in this order, first hit wins:

1. `.sypi/profile` in the current directory, when the project is trusted.
2. `activeProfile` in `~/.sypi/state.json`.
3. `personal`.

## Create a profile

Open `/settings profiles`, select `new profile`, type a name, and press enter. SyPi writes an empty
profile and opens it in the JSON editor.

A profile name starts with a letter or a digit and then uses letters, digits, dots, dashes, and
underscores, up to 48 characters.

## If a profile name is rejected

SyPi shows this when the name breaks the pattern or is already taken:

```
profile: use a unique name with letters, digits, dot, dash, or underscore
```

Pick a different name.

## If you delete a profile

Deleting renames the file to a timestamped backup beside it, so nothing is lost:

```
profile: deleted nite - backed up to ~/.sypi/profiles/nite.json.bak-2026-08-05T14-08-11-004Z
```

SyPi refuses to delete the last remaining profile. If the deleted profile was active, SyPi switches
to another one and reloads.

## If a named profile does not exist

`/profile <name>` fails when there is no file for that name:

```
profile "night" does not exist at ~/.sypi/profiles/night.json
```

Run `ls ~/.sypi/profiles/` to see the names you have.

## Next

- [Change a profile setting](edit-a-profile.md) — edit a profile field and see the effect
- [Profile fields](../reference/profile-fields.md) — every field, its default, and what it controls
- [Change a setting](change-a-setting.md) — the Settings screen and `settings.json`
