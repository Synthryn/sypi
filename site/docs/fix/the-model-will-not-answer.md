# The model will not answer

Fix a rejected credential, a missing model, a rate limit, or a turn that never comes back.

Check the credential store first:

```bash
sypi auth list
```

```
No stored credentials
```

A signed-in machine prints one line per provider. The line above means SyPi has nothing to send your request with.

## Sign in again

Inside a session:

```
/login
```

`/login <provider>` skips the picker. The flow opens the provider's OAuth page, or asks for an API key.

From the command line:

```bash
sypi auth login <provider> --api-key <key>
```

```
sypi auth login - sign in

Usage:
  sypi auth login <provider> --api-key <key> [--mode text|json]

Output: text, json
```

Sign out with `/logout` in a session, or `sypi auth logout <provider>`.

## If SyPi says there is no API key

```
No API key found for the selected model.

Use /login to log into a provider via OAuth or API key, then use /model to select a model.
```

The model you selected belongs to a provider you have no credential for. Sign in to that provider, or pick a model from a provider you are signed in to with `/model`.

Two related messages name a different gap. `No models available.` means no provider is reachable at all. `No model selected.` means you are signed in but no model is chosen yet.

In print mode these go to standard error and the process exits with status `1`.

## If a sign-in expired

SyPi watches the sign-ins for `anthropic`, `kimi-coding`, `minimax`, `xai`, and `openrouter`. Fifteen minutes before one expires it puts a banner in the session:

```
auth: credentials expiring: anthropic (expired), kimi (~12m left); re-auth to avoid a mid-session failure
```

Run `/login` for the named provider before the turn that would fail.

An OAuth sign-in that carries a refresh token renews itself when SyPi next uses it. One without a refresh token does not. The health check tells the two apart. Run `/doctor`, open `Connectivity`, and read `provider auth`:

```
anthropic — oauth, access expired — refreshes on use
xai — oauth, expired and no refresh token [INVALID] — sign in again or replace its credential
```

That check reads the active profile's credential store only. Switching profiles
can therefore change which providers are configured; sign in again with
`/login` when the selected profile has no credential. Environment credentials
and explicit caller-owned auth paths are separate from the profile store.

## If the model catalog is broken

The home screen raises `model catalog needs attention` as an error when the model catalog fails to load. Open the entry to read the cause. The detail names the part that failed: `models.json` itself, one provider by id, an availability refresh, or a catalog refresh.

`previous model unavailable` is the softer case. The model from your last session is gone and SyPi chose another. Pick one with `/model`.

## If the statusline shows `blocked`

The `blocked` segment is the usage backoff timer. It appears in red while a provider's usage window bars new requests, and it shows the time left. It disappears when the window resets. Nothing you change locally shortens it. Switch to a model from another provider with `/model`, or wait.

## Change how SyPi retries

Retries live in `settings.json`, not in a profile.

| Setting                          | Default | What it controls                                              |
| -------------------------------- | ------- | ------------------------------------------------------------- |
| `retry.enabled`                  | `true`  | whether SyPi retries a failed request at all                  |
| `retry.maxRetries`               | `3`     | how many times SyPi retries                                   |
| `retry.baseDelayMs`              | `2000`  | the first delay; each retry doubles it, so 2s, 4s, 8s         |
| `retry.provider.timeoutMs`       | —       | the request timeout the provider client uses                  |
| `retry.provider.maxRetries`      | —       | retries inside the provider client                            |
| `retry.provider.maxRetryDelayMs` | `60000` | the longest server-requested delay SyPi waits before it fails |

Edit `~/.sypi/settings.json` for every project, or `<project>/.sypi/settings.json` for one.

## If a turn is slow rather than stuck

Three things lengthen a turn, and each has its own control.

- Effort. A high effort level makes the model think longer. Lower it with `/effort`.
- Context. A long session sends more text every turn. Shorten it with `/compact`.
- Retries. A failing provider adds the retry delays above before it gives up.

Press `esc` to stop a turn that is running.

## Work with no network

```bash
sypi --offline
```

This turns off the network work SyPi does at start, including the model catalog refresh. `SYPI_OFFLINE=1` does the same for every run in that shell.

## Next

- [Connect a model provider](../start/connect-a-model.md) — which providers work, and how to sign in to each.
- [Check what is broken](run-the-health-check.md) — what `/doctor` checks and how to read each finding.
- [Change the model](../session/change-the-model.md) — switch model or provider for this session.
