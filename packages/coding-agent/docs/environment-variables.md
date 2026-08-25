# Environment Variables

SyPi uses environment variables in three ways:

- Variables such as `SYPI_OFFLINE` configure the SyPi process.
- SyPi sets `SYPI_CODING_AGENT` so child processes can detect that they run inside SyPi.
- Commands run by the LLM-callable bash tool receive `SYPI_*` variables describing the current session.

Provider API-key variables are documented separately in [Providers](providers.md#environment-variables-or-auth-file).

## Process Marker

The CLI and RPC entry points set `SYPI_CODING_AGENT=true`. Child processes inherit it and can use it to detect that they run inside SyPi. It is not session-specific and is not set automatically when SyPi is embedded through the SDK.

## Bash Tool Session Environment

Commands run by the bash tool receive the current SyPi session state:

| Variable               | Description                                                                                     |
| ---------------------- | ----------------------------------------------------------------------------------------------- |
| `SYPI_SESSION_ID`      | Current session ID                                                                              |
| `SYPI_SESSION_FILE`    | Absolute path to the current session JSONL file; unset for ephemeral sessions                   |
| `SYPI_PROVIDER`        | Currently selected model provider                                                               |
| `SYPI_MODEL`           | Currently selected model ID                                                                     |
| `SYPI_REASONING_LEVEL` | Current effective reasoning level: `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, or `max` |

The values are resolved when each command starts. Switching models or changing the reasoning level therefore affects the next bash command without restarting SyPi. `SYPI_PROVIDER` and `SYPI_MODEL` identify the selected SyPi model, not a different upstream model that a router may choose internally.

When asked which model or provider is running, inspect these variables instead of inferring the answer from the system prompt:

```bash
printf '%s/%s\n' "$SYPI_PROVIDER" "$SYPI_MODEL"
printf 'reasoning=%s session=%s\n' "$SYPI_REASONING_LEVEL" "$SYPI_SESSION_ID"
```

The session file can be inspected directly when the session is persistent:

```bash
if [ -n "$SYPI_SESSION_FILE" ]; then
  tail -n 1 "$SYPI_SESSION_FILE"
fi
```

These variables are injected into the LLM-callable bash tool. They are not injected into user-entered `!` or `!!` commands.

### Custom Bash Tools

Bash tools created with `createBashTool()` expose the session environment by default when registered with SyPi. Injection happens before `spawnHook`, so a hook receives the variables in `ctx.env`:

```typescript
const bashTool = createBashTool(cwd, {
  spawnHook: (ctx) => ({
    ...ctx,
    env: { ...ctx.env, CI: "1" },
  }),
});
```

Disable session metadata independently of the spawn hook:

```typescript
const bashTool = createBashTool(cwd, {
  exposeSessionEnvironment: false,
  spawnHook: (ctx) => ctx,
});
```

When disabled, SyPi removes inherited values for these variables so nested SyPi processes do not expose stale parent-session metadata.

## SyPi Process Configuration

These variables are read by SyPi itself:

| Variable                        | Description                                                                                           |
| ------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `SYPI_CODING_AGENT_DIR`         | Override the config directory; default is `~/.sypi`                                                   |
| `SYPI_CODING_AGENT_SESSION_DIR` | Override session storage; overridden by `--session-dir`                                               |
| `SYPI_PACKAGE_DIR`              | Override the package directory, useful for Nix/Guix store paths                                       |
| `SYPI_OFFLINE`                  | Disable startup network operations, including update checks and package updates                       |
| `SYPI_DEBUG`                    | Enable debug mode for the current launch; the `/settings debug` tab also exposes this flag            |
| `SYPI_PROFILE`                  | Save an interactive CPU, event-loop, and TUI profile on exit when set to `1`/`true`/`yes`             |
| `SYPI_TELEMETRY`                | Override optional Cloudflare and NVIDIA NIM attribution headers: `1`/`true`/`yes` or `0`/`false`/`no` |
| `SYPI_CACHE_RETENTION`          | Set to `long` for extended provider prompt caching where supported                                    |
| `SYPI_HARDWARE_CURSOR`          | Set to `1` to show the hardware cursor; see [Terminal setup](terminal-setup.md)                       |
| `VISUAL`, `EDITOR`              | External editor fallback when `externalEditor` is unset                                               |
| `HTTP_PROXY`, `HTTPS_PROXY`     | Proxy outbound HTTP requests                                                                          |

Provider credentials such as `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, and cloud-provider configuration are listed in [Providers](providers.md#environment-variables-or-auth-file).

Set `SYPI_PROFILE=1` before launching `sypi` to profile an interactive session. On exit, SyPi writes a text summary and Chrome-compatible `.cpuprofile` file under `~/.sypi/profiles/`, or the `profiles` directory under `SYPI_CODING_AGENT_DIR`.

Set `SYPI_DEBUG=1` before launching `sypi` to enable the debug mode override. In interactive mode,
`/settings debug` shows a searchable, masked environment snapshot and live runtime facts. The
same mode can be persisted with the `debug` switch in the Advanced settings tab. The debug log
action captures terminal rendering and runtime facts; it includes session messages only when debug
mode is enabled.
