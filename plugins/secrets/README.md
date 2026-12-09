# Secrets

Keeps secret values out of what is sent to the model provider. Off until `enabled` is true.

- Secrets in the outgoing request (your messages, tool results, file contents) are replaced with stable placeholders such as `«secret:1»`. The same value keeps the same placeholder for the whole session, so the provider's prompt cache holds.
- When the model uses a placeholder in a tool call (command arguments, paths, search text, edit and write content), the real value is put back before the tool runs.
- The transcript you read still shows the real values; only the provider-bound request is changed.

## Package settings

| Setting       | Meaning                                                                                                                                                     | Default |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `enabled`     | Turn the plugin on.                                                                                                                                         | `false` |
| `detectKnown` | Find provider API keys, GitHub/GitLab/npm/Slack/Stripe tokens, AWS and Google keys, private key blocks, JWTs, bearer/basic auth and URL passwords by shape. | `true`  |
| `values`      | Exact values to hide wherever they appear (up to 64, 6-512 characters each).                                                                                | `[]`    |

## Limits

- A secret split across the 4,000-character pieces the host hands to the plugin is not seen; pieces break at line ends where possible.
- Placeholders are kept in the plugin's memory, per session; a restart of the plugin starts numbering again, and placeholders from before it are no longer restored.
- Placeholders in the arguments of MCP and plugin tools are not restored: the host lets hooks refuse those calls but not rewrite them.
- It hides values; it cannot stop the model guessing one.
