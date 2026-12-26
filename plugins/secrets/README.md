# Secrets

Keeps secret values out of what is sent to the model provider. Off until `enabled` is true.

- Secrets in the outgoing request (your messages, tool results, file contents) are replaced with stable placeholders such as `«secret:3f9a1c04b7e2»`. The same value keeps the same placeholder for the whole session, so the provider's prompt cache holds.
- When the model uses a placeholder in command arguments or in edit and write content, the real value is put back before the tool runs. Paths, search text and every other field keep the placeholder.
- The transcript you read still shows the real values; only the provider-bound request is changed.

## Install

```sh
sypi --plugin install secrets
```

Or open `/plugins` in a session, choose **Secrets**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## Package settings

| Setting       | Meaning                                                                                                                                                                                   | Default |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `enabled`     | Turn the plugin on.                                                                                                                                                                       | `false` |
| `detectKnown` | Find provider API keys, GitHub/GitLab/npm/Slack/Stripe tokens, AWS and Google keys, private key blocks, JWTs, bearer/basic auth and URL passwords by shape.                               | `true`  |
| `environment` | Named secret values, e.g. `{ "DEPLOY_TOKEN": "…" }` (up to 64; names are environment variable names, values 6-512 characters). Put into every command's environment and hidden in output. | `{}`    |
| `values`      | Exact values to hide wherever they appear (up to 64, 6-512 characters each).                                                                                                              | `[]`    |

## Limits

- A secret split across the pieces the host hands to the plugin (about 4,000 characters) is not seen; pieces break at line ends where possible, and a private key block of up to 8,192 characters is never split.
- Outside an `Authorization` header, a `Bearer` token is found only if it holds a digit, and `Basic` credentials only if they mix capitals, small letters and digits.
- A value found by its shape is hidden where the shape appears; list it in `values` to hide it everywhere.
- A session holds 1,024 secrets. Further ones are sent as `«secret:withheld»`, which is never turned back, and the plugin reports a warning.
- Placeholders are random and kept in the plugin's memory, per session; after a restart of the plugin, earlier placeholders are no longer restored.
- Placeholders in the arguments of MCP and plugin tools are not restored: the host lets hooks refuse those calls but not rewrite them.
- Named secrets (`environment`) are put into the environment of every command the agent runs, so the model writes `$DEPLOY_TOKEN` and never sees the value. The values travel to the command's process alone: approvals, reviews and the journal show only the variable names. Their values are hidden in tool results like `values`. Tell the model the variable names (for example in your instructions); the plugin adds no prompt text.
- It hides values; it cannot stop the model guessing one.
