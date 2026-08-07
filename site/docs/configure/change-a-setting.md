# Change a setting

Settings are the choices that follow you across every profile. They live in `settings.json`, and
the Settings screen edits them.

```
/settings
```

The screen opens with nine categories on the left and that category's rows on the right. Type to
search. Press enter to change a row.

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

| Key          | Effect                               |
| ------------ | ------------------------------------ |
| enter or `→` | open the selected category           |
| tab or `←`   | go back to the categories list       |
| any letter   | search the rows in the open category |
| esc          | close the screen                     |

## The nine categories

| Category           | What it holds                                                                                 |
| ------------------ | --------------------------------------------------------------------------------------------- |
| profiles           | the profile picker, and per-profile editing                                                   |
| permissions        | default project trust, and permission rules                                                   |
| appearance         | theme, terminal presentation, statusline segments, images, padding                            |
| interaction        | steering and follow-up delivery, thinking blocks, auto-compact, autocomplete, hardware cursor |
| models & providers | current model, thinking level, transport, HTTP idle timeout                                   |
| integrations       | subscription usage windows, provider attribution headers                                      |
| extensions         | installed extensions, extension packages, skill commands, tree filter                         |
| diagnostics        | warnings, terminal progress reporting                                                         |
| advanced           | changelog, quiet startup, clear-on-shrink, reset onboarding                                   |

Rows contributed by an extension appear in the category the extension declares. A row SyPi does
not recognise lands in `advanced`.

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

- [Settings fields](../reference/settings-fields.md) — every key in `settings.json` and its default
- [Change a profile setting](edit-a-profile.md) — the other configuration file, and how it layers
- [Where SyPi keeps your files](where-sypi-keeps-your-files.md) — every path SyPi reads or writes
