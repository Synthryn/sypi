# Change how hard the model thinks

Effort is how much reasoning the model spends before it answers. Raise it for a hard problem, lower
it for routine work.

```
/effort
```

A picker opens with the levels the current model supports.

```
effort
↑↓ move · enter pick · q/esc close
```

SyPi confirms the change and names the profile it saved into:

```
effort: high (saved to profile trusted)
```

## The seven levels

| Level     | What it asks for                             |
| --------- | -------------------------------------------- |
| `off`     | no extended thinking, and the fastest answer |
| `minimal` | minimal reasoning                            |
| `low`     | light reasoning                              |
| `medium`  | balanced reasoning                           |
| `high`    | deep reasoning                               |
| `xhigh`   | very deep reasoning                          |
| `max`     | maximum reasoning, and the slowest answer    |

A higher level costs more tokens and more time. Nothing else changes: the tools, the permission
rules, and the context stay as they are.

## Set a level without the picker

```
/effort high
```

The picker is not needed, and this form works where there is no interactive screen.

## Which levels a model offers

The picker lists only what the current model takes.

| The model                      | Levels offered                               |
| ------------------------------ | -------------------------------------------- |
| does not reason                | `off` alone                                  |
| declares which levels it takes | `off`, plus every level it does not rule out |
| is not in the catalog          | all seven                                    |

The level marked `(default)` in the picker is the one the active profile falls back to.

Switching model re-clamps your level to what the new model supports, so a level a model cannot take
never reaches a request.

## Where your choice is saved

`/effort` writes the level into `~/.sypi/effort-preferences.json`, keyed by profile. Each profile
therefore carries its own level, and switching profiles switches the level with it.

SyPi resolves the level in this order, first hit wins:

1. `--thinking <level>` or a `:<level>` suffix on `--model`, for one run.
2. the level you saved with `/effort`.
3. the `effort` field in the active profile.

The `defaultThinkingLevel` setting in `settings.json` sets the level a new session starts on.

## Set a level for a profile

Put it in the profile file rather than saving it per session:

```json
{
  "effort": "low"
}
```

The seeded profiles leave effort at the normal default so you can shape them
for your own work. A custom profile can set `"effort": "high"` or
`"effort": "low"`.

A level you pick with `/effort` wins over the profile field until you change it.

## Set a level for one run

```bash
sypi --thinking high "why does the parser drop the last token"
```

The shorthand does the same on the model flag:

```bash
sypi --model sonnet:high
```

## Bind a key to it

No key cycles effort. The `app.thinking.cycle` action exists and ships with no binding, so a stray
keystroke cannot change effort behind your back. Bind it yourself in `~/.sypi/keybindings.json`:

```json
{
  "app.thinking.cycle": "ctrl+shift+e"
}
```

See [Rebind a key](../configure/rebind-a-key.md).

## Read the current level

The statusline's `model` cell prints the level beside the model:

```
sonnet-4-5 high
```

The level is hidden while no model is selected.

## Cap what a level spends

`thinkingBudgets` in `settings.json` sets a token budget per level, for providers that take one:

```json
{
  "thinkingBudgets": { "minimal": 1024, "low": 4096, "medium": 8192, "high": 16384 }
}
```

## If the level is refused

**`effort: invalid level "hi" — valid: off, minimal, low, medium, high, xhigh, max`.** Spell the
level exactly as the table above does.

**`effort: needs an interactive UI to pick — use /effort <level>`.** There is no screen to open a
picker on. Name the level as an argument.

## If effort jumps to xhigh on its own

Orchestration mode raised it. `/agents ultra` sets `xhigh` while it is on and restores your previous
level when you turn it off. Run `/agents ultra status` to see whether it is on.

## Next

- [Change the model](change-the-model.md): pick the model and see which effort levels it takes
- [Run work in subagents](../extend/run-work-in-subagents.md): each subagent carries its own effort
- [Profile fields](../reference/profile-fields.md): the `effort` field and related fields
