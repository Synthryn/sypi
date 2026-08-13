# A command or extension is missing

Find out why a slash command or a tool is not there, and turn it back on.

```
/doctor
```

The health check reads your profile, your install list, and the live tool registry. It names a gate entry that matches no extension, and it counts the extension packages it found.

## Check whether it is core or optional

Core extensions run from your first session. Optional extensions do nothing until you install them. The [Extension catalog](../reference/extension-catalog.md) marks every name.

Settings > Extensions says the same thing for one entry. Select it and read the
pane: `status` reads `installed` or `available`, and `core` reads `core - ships
in product` or `optional`.

Two core packages ship with the product but stay out of the default set: `editor` and `budget`. `/budget` is not in a default session.

## Check the profile extension gate

The active profile decides what runs among what exists. The `extensions` block is either a whitelist or a blacklist:

```json
{
  "extensions": {
    "enabled": ["sypi-web", "sypi-skills"]
  }
}
```

A profile with `enabled` runs those names and nothing else, including the core set. A profile with `disabled` runs everything except those names. A profile with no `extensions` block runs everything.

None of the four shipped profiles carries an `extensions` block, so a clean install runs the whole core set.

Open the file at `~/.sypi/profiles/<name>.json`. Remove the name from `disabled`, or add it to `enabled`.

## The names the gate matches

The gate matches the directory that holds the extension's entry file, not the npm package name. For the core set that is the package directory:

`sypi-ask`, `sypi-budget`, `sypi-checkpoint`, `sypi-compaction`, `sypi-context`, `sypi-editor`, `sypi-ext`, `sypi-goal`, `sypi-hashline`, `sypi-loopguard`, `sypi-mcp`, `sypi-notify`, `sypi-osc`, `sypi-permissions`, `sypi-plan`, `sypi-redact`, `sypi-report`, `sypi-rtk`, `sypi-sandbox`, `sypi-scratch`, `sypi-sessions`, `sypi-skills`, `sypi-slashguard`, `sypi-subagents`, `sypi-theme`, `sypi-web`.

Two entries do not follow the package name:

- The task board's entry file is `sypi-plan/tasks/index.js`, so its gate name is `tasks`. `sypi-plan` gates the plan half alone.
- The health check's entry file is `sypi-doctor/runtime/index.js`, so its gate name is `runtime`.

A gate name that matches nothing changes nothing. `/doctor` reports it under configuration findings:

```
extensions.enabled "<name>" — no such extension (typo? it never loads)
```

The blacklist form reads `extensions.disabled "<name>" — no such extension (typo? disables nothing)`.

`/doctor` checks a gate name against the package directory names. It reports `tasks` and `runtime` as dangling even though the loader matches them.

## The extension is installed but does not run

SyPi says so at the start of the session:

```
extensions installed but not running: sypi-scope - this profile's extension whitelist does not name them, update the active profile in Settings
```

With a blacklist the same warning ends `- this profile disables them`.

This happens when an install skipped the profile bookkeeping — a hand-edited
`settings.json`, `sypi resource install`, or a project settings entry. Settings

> Extensions records the choice in the gate for you.

## Check whether the install landed

```bash
sypi resource list
```

```
No packages installed.
```

An installed source appears under `User packages:` or `Project packages:`. If your extension is not listed, the install did not finish. Read [Install an extension](../extend/install-an-extension.md) for the failure receipts.

Look at the file the install writes:

```bash
cat ~/.sypi/settings.json
```

The `packages` array holds one entry per installed source.

## Reload after a change

The extension set resolves at load time.

```
/reload
```

Settings > Extensions reloads for you after an install or a removal. A
hand-edited profile or `settings.json` needs `/reload`, or a restart.

## The profile hides or disables a command

The `commands` block in a profile controls names, not code:

| Field      | What it does                                                                  |
| ---------- | ----------------------------------------------------------------------------- |
| `hidden`   | the command stays live but leaves the slash menu, autocomplete, and the model |
| `disabled` | the command stays listed and refuses until you remove it from this field      |
| `rename`   | a registered command answers to one different name                            |
| `alias`    | an extra name resolves to a command                                           |

A command that is hidden still runs when you type it. A command that is disabled does not.

## If the command name looks close but is wrong

SyPi catches an unknown leading slash command before it reaches the model:

```
unknown command /comapct - did you mean /compact?
```

With no near match the warning ends differently:

```
unknown command /qqq - check the name, or drop the leading / to send it as a message
```

The suggestion accepts an edit distance up to two characters, or half the name's length, whichever is larger.

Three names in the source registry are recorded as rejected and do not exist as commands: `copy`, `hotkeys`, and `ultracode`. The subagent command is `/agents`.

## If a tool is missing rather than a command

An extension's tools appear only when the extension loads. Find the owner in the [Extension catalog](../reference/extension-catalog.md), then check the gate above.

Three built-in tools are off by default rather than missing: `grep`, `find`, and `ls`. Turn one on for a run with `--tools`.

## If a tool call was denied and you were never asked

That is a rule or the safety floor, not a missing extension. A safety-floor denial names itself:

```
Blocked by mandatory command safety floor: <reason>
```

No permission rule overrides the safety floor, including a blanket allow. Every other denial comes from your approval posture or from a rule you can change. Read [Approve or deny a tool call](../session/approve-or-deny-a-tool-call.md).

## If the extension refuses to load

The loader checks the package's declared API range before it imports the module. This build is extension API `0.3`, and every shipped package declares `>=0.3 <0.4`. The refusal names the extension and both ranges:

```
<name> needs extension api <range> but this build is 0.3 - update the extension, or run a build in its range
```

A package with no declaration is refused too: `<name> does not declare sypi.extensionApi - update the extension package for this build`.

## Next

- [Install an extension](../extend/install-an-extension.md) — install, remove, and read an install failure.
- [Extension catalog](../reference/extension-catalog.md) — which names are core, and which commands each extension adds.
- [Check what is broken](run-the-health-check.md) — what `/doctor` checks and what each finding means.
