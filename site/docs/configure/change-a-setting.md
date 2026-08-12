# Change a setting

Settings are the choices that follow you across every profile. They live in `settings.json`, and
the Settings screen edits them.

```
/settings
```

The screen opens with thirteen categories on the left and that category's rows on the right. Type
to search. Press enter to change a row. The middle pane keeps setting rows readable while the
inspector explains the selected value and action.

Press `/` from any plain Settings pane to open the all-settings palette. Search by setting name,
category, group, or description, then press enter to jump straight to the matching row. Escape
closes the palette without changing anything.

## Jump straight to a category

Give `/settings` one argument to land on a category or a row.

| What you type                | Where you land                               |
| ---------------------------- | -------------------------------------------- |
| `/settings`                  | the categories list                          |
| `/settings appearance`       | the appearance category                      |
| `/settings appearance/theme` | the appearance category, theme row selected  |
| `/settings statusline-order` | appearance, statusline segments row selected |

A row that is named this way is selected, not opened. Press enter to open it.

Four compatibility spellings route into the same screen: `/config` opens it, `/profile` opens the
profiles category, `/theme` opens the theme row, and `/presentation` opens the presentation row.

## Keys on the Settings screen

| Key          | Effect                                 |
| ------------ | -------------------------------------- |
| enter or `→` | open the selected category             |
| tab or `←`   | go back to the categories list         |
| any letter   | search the rows in the open category   |
| `/`          | search every setting and jump to a row |
| esc          | close the screen                       |

## The thirteen categories

| Category           | What it holds                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------ |
| profiles           | the profile picker, and per-profile editing                                                |
| models & providers | find a provider, find a model, and set the thinking level                                  |
| appearance         | theme, terminal presentation, statusline segments, motion, images, and padding             |
| interaction        | steering and follow-up delivery, response behavior, autocomplete, and session naming       |
| context            | compaction, branch summaries, thinking budgets, and context-pressure controls              |
| tools              | skills, resource discovery, tree views, web access, browser capture, and loop protection   |
| files              | session storage and scratch-workspace retention                                            |
| shell & commands   | shell path, command prefixes, and package commands                                         |
| integrations       | network and transport, subscription usage, custom model definitions, and external services |
| extensions         | installed extensions, extension packages, and extension-owned controls                     |
| permissions        | default project trust, approval posture, and permission rules                              |
| diagnostics        | warnings, retries, terminal progress, and checkpoint recovery                              |
| advanced           | changelog, startup, reset, and other low-frequency controls                                |

Rows contributed by an extension appear in the category the extension declares. The profile
page is the only place for profile selection and editing: choose a profile first, then open its
typed settings. A row SyPi does not recognise lands in `advanced`.

## A setting is not a profile field

|            | Setting                        | Profile field                                  |
| ---------- | ------------------------------ | ---------------------------------------------- |
| Lives in   | `settings.json`                | `profiles/<name>.json`                         |
| Scope      | every profile                  | one profile                                    |
| Changed by | the Settings screen            | the Settings screen, or the file               |
| Good for   | your machine and your terminal | how the agent works on this kind of repository |

Your theme, your padding, and your editor command are settings: you want them everywhere. Your
permission ruleset, your scope caps, and your effort are profile fields: you want them to differ
between your own project and someone else's.

Inside Profiles, choose `edit settings` for the searchable typed editor. Each row shows `inherit`
when the active profile does not override the field; choose it again to clear an override.
Structured fields such as hooks, MCP maps, thresholds, and command policies open guided controls
for their individual entries, so their full shape stays editable without exposing a document editor.

For the long tail, `advanced` includes `global settings document` and, in a trusted project,
`project settings document`. Integrations also includes a credential-blind `custom model
definitions` editor for `models.json`; API keys and sensitive header values are masked and
preserved while endpoints, models, routing, compatibility, pricing, and non-secret headers remain
editable. The full settings editors accept complete JSON objects and preserve unknown future keys,
so a new extension or setting does not become unreachable while waiting for a dedicated row.

## Where the two settings files live

```bash
cat ~/.sypi/settings.json
```

```json
{
  "theme": "dark",
  "defaultProjectTrust": "ask",
  "terminal": {
    "showTerminalProgress": true
  }
}
```

| Scope   | Path                         | Read when              |
| ------- | ---------------------------- | ---------------------- |
| global  | `~/.sypi/settings.json`      | always                 |
| project | `<repo>/.sypi/settings.json` | the project is trusted |

Set `SYPI_CODING_AGENT_DIR` to move the global file with the rest of the state directory.

## How the two files combine

SyPi reads the global file, then merges the project file over it. The project value wins for any
key it sets. An object-valued key merges one level deep, so a project file that sets
`terminal.showImages` leaves your global `terminal.imageWidthCells` alone. An array replaces the
array below it.

Until you grant project trust, SyPi does not read the project file at all, and writes to it fail:

```
Project is not trusted; refusing to write project settings
```

## Settings that are global only

Two keys are read from the global file even when a project sets them:

| Key                   | Why                                                             |
| --------------------- | --------------------------------------------------------------- |
| `defaultProjectTrust` | a checked-out repository must not be able to grant itself trust |
| `httpProxy`           | it is applied once, before any project file is read             |

## Edit settings.json by hand

Open the file, change a value, and save. SyPi loads it at startup, and reads it again on `/reload`:

```
reloading keybindings, extensions, skills, prompts, themes, and context files …
```

If the JSON is malformed, SyPi reports the failure and carries on with the settings it already has,
rather than refusing to start.

## If first-run setup will not finish

A malformed `firstRun` receipt inside the global file blocks setup:

```
settings: repair malformed first-run completion before continuing
```

Fix the JSON in `~/.sypi/settings.json`, then start SyPi again. To run setup from the top, open
`/settings advanced` and choose `reset onboarding`.

## Next

- [Settings fields](../reference/settings-fields.md): every key in `settings.json` and its default
- [Change a profile setting](edit-a-profile.md): the other configuration file, and how it layers
- [Where SyPi keeps your files](where-sypi-keeps-your-files.md): every path SyPi reads or writes
