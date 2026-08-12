# Run your first session

Start SyPi in a project, answer the six setup steps, and send your first request.

Build the checkout once, then start SyPi from the project you want to work on:

```bash
cd ~/code/sypi
npm run build:packages
cd ~/code/my-project
node ~/code/sypi/packages/coding-agent/dist/cli.js
```

The first start opens setup:

```
                                          ████
                                          sypi
                                          ----

                                    welcome to sypi
                     your code stays yours; choices stay reversible
                  edit choices in /settings; replay with sypi --setup

                             enter begin  esc setup options
```

Press `enter`.

## The six setup steps

Setup runs on the first start only. It shows six dots at the bottom of the screen and fills one dot per step.

| Step | Screen title                                                    | What you choose                                                              |
| ---- | --------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| 1    | `setup · appearance`                                            | A dark or a light terminal palette                                           |
| 2    | `setup · diagnostics`                                           | Keep diagnostics local, or share anonymous diagnostics                       |
| 3    | `setup · model access`                                          | Use a configured provider, connect one, pick a known model, or start offline |
| 4    | `setup · connect a provider`, or `setup · configured providers` | Which provider to use                                                        |
| 5    | `setup · connect <provider>`                                    | The sign-in itself                                                           |
| 6    | `setup · known models`                                          | The model to save as the default for new sessions                            |

Steps 4, 5 and 6 depend on what you chose at step 3. Choosing an offline start skips them.

Every choice screen takes the same keys:

| Key                    | Action                      |
| ---------------------- | --------------------------- |
| `up`, `down`, `j`, `k` | Move the selection          |
| `enter`                | Confirm and continue        |
| `esc`                  | Open the setup options menu |

The model-access screen adds two more: `r` reloads the provider catalog, and `o` starts offline.

This is step 1:

```
setup · appearance
────────────────────────────────────────────────────────────────────────────
start with dark; change it later in /settings
> dark terminal palette
  light terminal palette

● ○ ○ ○ ○ ○
up/down move  enter continue  esc setup options
```

Diagnostics are off by default. The selected option on step 2 is `keep diagnostics local`.

## Leave setup and come back to it

Press `esc` on any setup screen to open the setup options menu:

```
setup options
────────────────────────────────────────────────────────────────────────────
skip saves this choice; leave asks again on the next start
> resume setup
  skip future setup
  leave setup pending

● ● ● ○ ○ ○
up/down move  enter choose  esc back
```

`leave setup pending` starts the session now and asks again next time. `skip future setup` records the choice and stops asking.

Run setup again at any time:

```bash
node ~/code/sypi/packages/coding-agent/dist/cli.js --setup
```

A completed setup asks before it replays your choices.

## What the session screen shows

After setup, SyPi opens on the home screen:

```
                                          sypi
                                         v0.4.0

                                type a request to start
                   trusted · mock-model · 0 skills · 2 needs review
                   / command palette · /settings · /resume

enter send · esc cancel · f2 select text

╭─ sypi input active ──────────────────────────────────────────────────────╮
│                                                                          │
╰─ enter send  / palette  tab complete  shift+tab plan ────────────────────╯
 Mock medium ▏ context ░░░░░ 0% 200k ▏ trusted
 elapsed under 1m · /Users/you/code/my-project
```

The line under the version names the active profile, the model, the skill count, and anything that needs attention. Your screen names the model you selected. The box is the composer. The two lines below it are the statusline.

## Send your first request

Type a request into the composer and press `enter`. Write what you want changed, and where:

```
add a --dry-run flag to the export command in src/cli/export.ts
```

The agent reads the files it needs, then proposes or makes the change. Each tool call renders as a card in the transcript above the composer.

## What happens when the agent wants to run a command

The active profile decides. A clean install selects the Personal (`trusted`)
profile, whose seeded ruleset allows the standard tool set while unfamiliar
actions and the safety floor still stop for review:

```
# sypi seed: Personal profile (`trusted`) — standard tools are allowed; unfamiliar actions still ask.
{"action":"allow","tool":"bash"}
```

The safety floor still applies. It denies destructive patterns whatever the ruleset says.

Switch to a profile that asks before it acts with `/profile`, or change the approval posture in `/settings`.

## Stop a turn, clear the composer, and quit

| Key      | Action                                     |
| -------- | ------------------------------------------ |
| `esc`    | Cancel the running turn                    |
| `ctrl+c` | Clear the composer                         |
| `ctrl+d` | Exit, when the composer is empty           |
| `ctrl+z` | Suspend to the background (not on Windows) |

`/exit` quits from the composer. `/quit` is an alias for it.

## If the model line reads "no model"

You have no provider configured. Type `/login` and pick a provider, or read [Connect a model provider](connect-a-model.md).

## If the screen reports warnings

The home screen prints a warning count and points at the health check:

```
2 warnings — resource needs review · /doctor
```

Type `/doctor` to see what each warning is.

## Next

- [Connect a model provider](connect-a-model.md) — sign in, check the sign-in, and sign out
- [Approve or deny a tool call](../session/approve-or-deny-a-tool-call.md) — what the prompt shows and what each choice saves
- [Check what is broken](../fix/run-the-health-check.md) — one read-only check that names what is failing
