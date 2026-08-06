# Change the model

Pick which model answers, in a session or on the command line.

```
/model
```

A picker opens over the transcript. Type to filter it, press `enter` to pick, press `esc` to close.

```
model
↑↓ move · enter pick · type to filter · esc close
```

SyPi confirms the change in the status line:

```
model: claude-sonnet-5
```

`/models` is an alias for `/model`.

## Switch without opening the picker

Name the model as an argument:

```
/model anthropic/claude-sonnet-5
```

An exact match switches at once. Anything else opens the picker with your text already in the
filter, so a partial name is a search rather than an error.

## Switch with a key

| Key            | What it does                   |
| -------------- | ------------------------------ |
| `ctrl+l`       | opens the picker               |
| `ctrl+p`       | switches to the next model     |
| `shift+ctrl+p` | switches to the previous model |

Cycling walks the models you are signed in to, in the order the picker lists them. It reports the
model it landed on, and the effort level when the model reasons:

```
switched to Claude Sonnet 5 (thinking: high)
```

With one model available, cycling reports `only one model available` and changes nothing.

## What changing the model changes

| What             | Effect                                                                                                |
| ---------------- | ----------------------------------------------------------------------------------------------------- |
| This session     | The next turn goes to the new model.                                                                  |
| Later sessions   | SyPi writes `defaultProvider` and `defaultModel` into `settings.json`, so a new session starts on it. |
| The session file | A model-change entry is appended. `/tree` shows it under the `all` filter.                            |
| The effort level | SyPi re-clamps it to what the new model supports.                                                     |
| The context      | Nothing is dropped. The conversation carries over as it is.                                           |

## Start on a model

```bash
sypi --model anthropic/claude-sonnet-5
```

`--model` takes a `provider/id` pair, or an id on its own with `--provider`:

```bash
sypi --provider openai --model gpt-4o-mini
```

Add an effort level after a colon:

```bash
sypi --model sonnet:high
```

`--thinking <level>` does the same as a separate flag.

## Find a model id

```bash
sypi models list
```

```
provider  model                context  max-out  thinking  images
openai    gpt-4                8.2K     8.2K     no        no
openai    gpt-4-turbo          128K     4.1K     no        yes
openai    gpt-4.1              1.0M     32.8K    no        yes
```

Narrow the list with a search term or a provider:

```bash
sypi models list sonnet --provider anthropic
```

`--mode json` prints the same list as JSON.

The list holds models from providers you are signed in to. A model you cannot reach is not on it.

## Set the model a new session starts on

Three places set it, and the last one to run wins.

| Where                          | Key                                  | Scope         |
| ------------------------------ | ------------------------------------ | ------------- |
| `~/.sypi/settings.json`        | `defaultProvider` and `defaultModel` | every project |
| `~/.sypi/profiles/<name>.json` | `model`                              | that profile  |
| the command line               | `--model`, `--provider`              | one run       |

Picking a model in a session writes the settings keys for you, so the model you used last is the
model you start on.

## If SyPi says there is no API key

```
No API key found for the selected model.

Use /login to log into a provider via OAuth or API key, then use /model to select a model.
```

The model belongs to a provider you hold no credential for. Sign in to that provider, or pick a
model from one you are signed in to. See
[Connect a model provider](../start/connect-a-model.md).

Switching directly to such a model fails with the provider and the id in the message:

```
No API key for anthropic/claude-sonnet-5
```

## If the statusline reads `no model · /model`

No model is selected yet. Run `/model` and pick one. The effort level stays hidden until a model is
chosen.

## If the model you used last is gone

The home screen raises `previous model unavailable`. SyPi fell back to another model rather than
refusing to start. Run `/model` and pick a current one.

## If the picker lists nothing

```
No models available. Use /login to log into a provider via OAuth or API key, then use /model to select a model.
```

No provider is reachable. Sign in with `/login`.

## Next

- [Connect a model provider](../start/connect-a-model.md) — the 38 providers and how each one signs in
- [Change how hard the model thinks](change-the-effort.md) — the seven effort levels, and which models take them
- [The model will not answer](../fix/the-model-will-not-answer.md) — expired credentials, rate limits, and retries
