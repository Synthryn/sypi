# Settings

SyPi uses JSON settings files with project settings overriding global settings.

| Location                | Scope                       |
| ----------------------- | --------------------------- |
| `~/.sypi/settings.json` | Global (all projects)       |
| `.sypi/settings.json`   | Project (current directory) |

Edit directly or use `/settings` for common options. `/settings profiles` is the only route for
profile selection and editing: choose a profile, then use its sectioned typed browser.
The advanced tab includes full global and trusted-project JSON editors for settings that do not
have a dedicated row yet.

The `system prompt` tab shows the exact effective prompt held by the live session. Its `base
instructions` editor replaces the generated base for the active profile while keeping runtime
tools, skills, project context, and working-directory sections generated. Its `append instructions`
editor adds plain text after that base. Clearing either layer restores inheritance; saving reloads
the session before the preview is refreshed.

## Project Trust

On interactive startup, sypi asks before trusting a project folder that contains project-local settings, resources, or project `.agents/skills` and has no saved decision for the folder or a parent folder in `~/.sypi/trust.json`. Trusting a project allows sypi to load `.sypi/settings.json` and `.sypi` resources, install missing project packages, and execute project extensions.

Non-interactive modes (`-p`, `--mode json`, and `--mode rpc`) do not show a trust prompt. Without an applicable saved trust decision, they use `defaultProjectTrust` from global settings: `ask` (default) and `never` ignore those project resources, while `always` trusts them. Pass `--approve`/`-a` or `--no-approve`/`-na` to override project trust for one run.

If no extension or saved decision applies, `defaultProjectTrust` controls the fallback behavior. Set it to `"ask"`, `"always"`, or `"never"` in `~/.sypi/settings.json`, or change it with `/settings`.

`sypi config` and package commands use the same project trust flow, except `sypi update` never prompts. Pass `--approve` to trust project-local settings for one command or `--no-approve` to ignore them.

Use `/trust` in interactive mode to save a project trust decision for future sessions, including trust for the immediate parent folder. It writes `~/.sypi/trust.json` only; the current session is not reloaded, so restart sypi for changes to take effect.

## All Settings

### Model & Thinking

| Setting                | Type    | Default | Description                                                             |
| ---------------------- | ------- | ------- | ----------------------------------------------------------------------- |
| `defaultProvider`      | string  | -       | Default provider (e.g., `"anthropic"`, `"openai"`)                      |
| `defaultModel`         | string  | -       | Default model ID                                                        |
| `defaultThinkingLevel` | string  | -       | `"off"`, `"minimal"`, `"low"`, `"medium"`, `"high"`, `"xhigh"`, `"max"` |
| `hideThinkingBlock`    | boolean | `false` | Hide thinking blocks in output                                          |
| `toolOutputExpanded`   | boolean | `false` | Start tool cards expanded; the live toggle still changes the session    |
| `showCacheMissNotices` | boolean | `false` | Show transcript notices for significant prompt-cache misses             |
| `thinkingBudgets`      | object  | -       | Custom token budgets per thinking level                                 |

#### thinkingBudgets

```json
{
  "thinkingBudgets": {
    "minimal": 1024,
    "low": 4096,
    "medium": 10240,
    "high": 32768
  }
}
```

### UI & Display

| Setting                  | Type    | Default                                                                | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------ | ------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `theme`                  | string  | `"dark"`                                                               | Theme name (`"dark"`, `"light"`, or custom)                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `externalEditor`         | string  | `$VISUAL`, then `$EDITOR`, then Notepad on Windows or `nano` elsewhere | Command for Ctrl+G external editor; takes precedence over environment variables                                                                                                                                                                                                                                                                                                                                                                                   |
| `quietStartup`           | boolean | `false`                                                                | Hide startup header                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `showStarInvite`         | boolean | `true`                                                                 | Occasionally show a dismissible GitHub star invite on the idle home screen                                                                                                                                                                                                                                                                                                                                                                                        |
| `defaultProjectTrust`    | string  | `"ask"`                                                                | Fallback project trust behavior: `"ask"`, `"always"`, or `"never"`. Global setting only                                                                                                                                                                                                                                                                                                                                                                           |
| `collapseChangelog`      | boolean | `false`                                                                | Show condensed changelog after updates                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `enableInstallTelemetry` | boolean | `false`                                                                | Add provider attribution headers identifying this coding agent to OpenRouter, Cloudflare, and direct NVIDIA NIM requests. No install or update ping is sent. This does not control update checks                                                                                                                                                                                                                                                                  |
| `enableTelemetry`        | boolean | `false`                                                                | Core-owned local recorder for session, project path, provider, model, turn, tool-call, provider-request, token, cost, and latency metrics in `~/.sypi/telemetry/telemetry.db`. It is not an extension package, sends no network traffic, and retains at most 2,000 runs, 20,000 turns, 50,000 tool calls, and 50,000 provider requests. Enabling takes effect after `/reload` or the next launch; disabling stops new records immediately.                        |
| `enableAnalytics`        | boolean | `false`                                                                | Opt-in anonymous product telemetry. It has no install or tracking identifier, and accepts only allowlisted feature/tool/command names with counts, or approved error codes with shipped-relative stack frames. Prompts, context, file/project identifiers, detailed content, and credentials are rejected. No product transport or telemetry retention store is currently configured; any future transport must publish its retention contract before activation. |
| `doubleEscapeAction`     | string  | `"tree"`                                                               | Action for double-escape: `"tree"`, `"fork"`, or `"none"`                                                                                                                                                                                                                                                                                                                                                                                                         |
| `treeFilterMode`         | string  | `"default"`                                                            | Default filter for `/tree`: `"default"`, `"no-tools"`, `"user-only"`, `"labeled-only"`, `"all"`                                                                                                                                                                                                                                                                                                                                                                   |
| `editorPaddingX`         | number  | `0`                                                                    | Horizontal padding for input editor (0-3)                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `composerPlaceholder`    | string  | built-in hint                                                          | Single-line hint shown while the message composer is empty                                                                                                                                                                                                                                                                                                                                                                                                        |
| `outputPad`              | number  | `1`                                                                    | Horizontal padding for user messages, assistant messages, and thinking (0 or 1)                                                                                                                                                                                                                                                                                                                                                                                   |
| `autocompleteMaxVisible` | number  | `5`                                                                    | Max visible items in autocomplete dropdown (3-20)                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `composerHistoryLimit`   | number  | `100`                                                                  | Prompts kept in memory for up/down recall (0-500); `0` disables recall. This does not change persisted session history                                                                                                                                                                                                                                                                                                                                            |
| `showHardwareCursor`     | boolean | `false`                                                                | Show the terminal cursor while TUI positions it for IME support                                                                                                                                                                                                                                                                                                                                                                                                   |
| `showWorkingStatus`      | boolean | `true`                                                                 | Show the live working indicator while the agent runs; changes from Settings apply immediately                                                                                                                                                                                                                                                                                                                                                                     |
| `ui.motion`              | string  | `"full"`                                                               | Animation budget: `"full"`, `"reduced"`, or `"none"`; `NO_MOTION` and `SYPI_MOTION` still override it                                                                                                                                                                                                                                                                                                                                                             |

For VS Code, include `--wait` so sypi resumes after the editor exits:

```json
{
  "externalEditor": "code --wait"
}
```

### Provider attribution and offline mode

OpenRouter app attribution is always sent so OpenRouter can identify SyPi in its rankings. `enableInstallTelemetry` controls the additional attribution headers added to Cloudflare and direct NVIDIA NIM requests. No install or update ping is sent, and no usage is reported anywhere.

Use `--offline` or `SYPI_OFFLINE=1` to disable startup network operations, including package update checks. Attribution headers ride on provider requests rather than startup, so `enableInstallTelemetry` or `SYPI_TELEMETRY=0` controls the optional Cloudflare and NVIDIA NIM headers.

The Settings screen also exposes the resource-discovery switchboard. `discovery.enabled` controls
skills, MCP servers, commands, and tools as a whole; `discovery.allowUntrusted` allows project
resources before trust. Per-source and per-kind switches remain available in the full JSON editor.

### Debugging

The `/settings debug` tab is a read-only diagnostic surface for the current process. It provides:

- a masked, searchable view of SyPi flags, terminal variables, and provider-variable presence;
- live process, session, model, terminal, and settings facts; and
- a debug log capture containing terminal render widths and runtime facts.

The Advanced tab contains the `debug` switch. `SYPI_DEBUG=1` (also `true`, `yes`, or `on`) enables
the same mode for one launch and overrides the persisted switch. Session messages are included in
the settings debug log only while debug mode is enabled. Credential-shaped environment values are
never displayed; only their presence is reported.

```json
{ "debug": true }
```

### Network

| Setting     | Type   | Default | Description                                                                    |
| ----------- | ------ | ------- | ------------------------------------------------------------------------------ |
| `httpProxy` | string | -       | HTTP proxy URL applied as `HTTP_PROXY` and `HTTPS_PROXY`. Global setting only. |

```json
{
  "httpProxy": "http://127.0.0.1:7890"
}
```

### Custom model definitions

The integrations tab opens a credential-blind editor for `models.json`. It exposes custom provider
endpoints, model definitions, model overrides, routing, compatibility, pricing, and non-secret
headers. API keys and sensitive header values display as `<preserved>` and are carried through
save operations; use `/login` or `/logout` for credentials.

The active profile's `tools` list is edited from Profiles as a guided one-item-per-row list. An
inherited list uses the session defaults; an empty list intentionally starts with no active tools.

### Warnings

| Setting                        | Type    | Default | Description                                                              |
| ------------------------------ | ------- | ------- | ------------------------------------------------------------------------ |
| `warnings.anthropicExtraUsage` | boolean | `true`  | Show a warning when Anthropic subscription auth may use paid extra usage |

```json
{
  "warnings": {
    "anthropicExtraUsage": false
  }
}
```

### Compaction

| Setting                       | Type    | Default | Description                            |
| ----------------------------- | ------- | ------- | -------------------------------------- |
| `compaction.enabled`          | boolean | `true`  | Enable auto-compaction                 |
| `compaction.reserveTokens`    | number  | `16384` | Tokens reserved for LLM response       |
| `compaction.keepRecentTokens` | number  | `20000` | Recent tokens to keep (not summarized) |

Profiles can additionally set `compaction.protectedRecentTokens` to protect a specific recent
token budget during profile-driven compaction. The profile editor exposes it under context and
memory.

```json
{
  "compaction": {
    "enabled": true,
    "reserveTokens": 16384,
    "keepRecentTokens": 20000
  }
}
```

### Branch Summary

| Setting                       | Type    | Default | Description                                                                    |
| ----------------------------- | ------- | ------- | ------------------------------------------------------------------------------ |
| `branchSummary.reserveTokens` | number  | `16384` | Tokens reserved for branch summarization                                       |
| `branchSummary.skipPrompt`    | boolean | `false` | Skip "Summarize branch?" prompt on `/tree` navigation (defaults to no summary) |

### Retry

| Setting                          | Type     | Default     | Description                                                              |
| -------------------------------- | -------- | ----------- | ------------------------------------------------------------------------ |
| `retry.enabled`                  | boolean  | `true`      | Enable automatic agent-level retry on transient errors                   |
| `retry.maxRetries`               | number   | `3`         | Maximum agent-level retry attempts                                       |
| `retry.baseDelayMs`              | number   | `2000`      | Base delay for agent-level exponential backoff (2s, 4s, 8s)              |
| `retry.failoverModels`           | string[] | `[]`        | Ordered exact `provider/model` references; empty means no model failover |
| `retry.provider.timeoutMs`       | number   | SDK default | Provider/SDK request timeout in milliseconds                             |
| `retry.provider.maxRetries`      | number   | `0`         | Provider/SDK retry attempts                                              |
| `retry.provider.maxRetryDelayMs` | number   | `60000`     | Max server-requested delay before failing (60s)                          |

When a provider requests a retry delay longer than `retry.provider.maxRetryDelayMs`, the request fails immediately with an informative error instead of waiting silently. Set it to `0` to disable the limit.

Failover runs only after the normal retry budget is exhausted. `retry.failoverModels` is an ordered, user-supplied list of exact `provider/model` references; SyPi never derives entries from the available model catalog. An absent or empty list leaves failover disabled, as does `retry.enabled: false`.

Keep `retry.provider.maxRetries` at `0` unless provider-level retries are explicitly needed. Setting it above `0` can make SDK/provider retries handle out-of-usage-limit errors before SyPi sees them, which may block the agent until the provider quota resets in some circumstances.

```json
{
  "retry": {
    "enabled": true,
    "maxRetries": 3,
    "baseDelayMs": 2000,
    "failoverModels": ["openai/gpt-4.1-mini", "google/gemini-2.5-flash"],
    "provider": {
      "timeoutMs": 3600000,
      "maxRetries": 0,
      "maxRetryDelayMs": 60000
    }
  }
}
```

### Message Delivery

| Setting                     | Type   | Default           | Description                                                                                                                      |
| --------------------------- | ------ | ----------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `steeringMode`              | string | `"one-at-a-time"` | How steering messages are sent: `"all"` or `"one-at-a-time"`                                                                     |
| `followUpMode`              | string | `"one-at-a-time"` | How follow-up messages are sent: `"all"` or `"one-at-a-time"`                                                                    |
| `toolExecution`             | string | `"parallel"`      | Schedule independent tool calls in `"parallel"`, or run every call in response order with `"sequential"`                         |
| `transport`                 | string | `"auto"`          | Preferred transport for providers that support multiple transports: `"sse"`, `"websocket"`, `"websocket-cached"`, or `"auto"`    |
| `httpIdleTimeoutMs`         | number | `300000`          | HTTP header/body idle timeout in milliseconds, also used by providers with explicit stream idle timeouts. Set to `0` to disable. |
| `websocketConnectTimeoutMs` | number | `15000`           | WebSocket connect/open handshake timeout in milliseconds for providers that support WebSocket transports. Set to `0` to disable. |

### Terminal & Images

| Setting                    | Type    | Default | Description                                               |
| -------------------------- | ------- | ------- | --------------------------------------------------------- |
| `terminal.showImages`      | boolean | `true`  | Show images in terminal (if supported)                    |
| `terminal.imageWidthCells` | number  | `60`    | Preferred inline image width in terminal cells            |
| `terminal.clearOnShrink`   | boolean | `false` | Clear empty rows when content shrinks (can cause flicker) |
| `images.autoResize`        | boolean | `true`  | Resize images to 2000x2000 max                            |
| `images.blockImages`       | boolean | `false` | Block all images from being sent to LLM                   |

### Shell

| Setting              | Type     | Default | Description                                                                                                    |
| -------------------- | -------- | ------- | -------------------------------------------------------------------------------------------------------------- |
| `shellPath`          | string   | -       | Custom shell path (e.g., for Cygwin on Windows); supports a leading `~` for the home directory                 |
| `shellCommandPrefix` | string   | -       | Prefix for every bash command (e.g., `"shopt -s expand_aliases"`)                                              |
| `npmCommand`         | string[] | -       | Command argv used for npm package lookup/install operations (e.g., `["mise", "exec", "node@20", "--", "npm"]`) |

```json
{
  "npmCommand": ["mise", "exec", "node@20", "--", "npm"]
}
```

`npmCommand` is used for all npm package-manager operations, including installs, uninstalls, and dependency installs inside git packages. User-scoped npm packages install under `~/.sypi/npm/`; project-scoped npm packages install under `.sypi/npm/`. Use argv-style entries exactly as the process should be launched. When `npmCommand` is configured, git package dependency installs use plain `install` to avoid npm-specific flags in wrappers or alternate package managers.

### Sessions

| Setting      | Type   | Default | Description                                                                             |
| ------------ | ------ | ------- | --------------------------------------------------------------------------------------- |
| `sessionDir` | string | -       | Directory where session files are stored. Accepts absolute or relative paths, plus `~`. |

```json
{ "sessionDir": ".sypi/sessions" }
```

When multiple sources specify a session directory, precedence is `--session-dir`, `SYPI_CODING_AGENT_SESSION_DIR`, then `sessionDir` in settings.json.

### Markdown

| Setting                    | Type   | Default | Description                 |
| -------------------------- | ------ | ------- | --------------------------- |
| `markdown.codeBlockIndent` | string | `"  "`  | Indentation for code blocks |

### Resources

These settings define where to load extensions, skills, prompts, and themes from.

Paths in `~/.sypi/settings.json` resolve relative to `~/.sypi`. Paths in `.sypi/settings.json` resolve relative to `.sypi`. Absolute paths and `~` are supported.

| Setting               | Type     | Default | Description                                |
| --------------------- | -------- | ------- | ------------------------------------------ |
| `packages`            | array    | `[]`    | npm/git packages to load resources from    |
| `extensions`          | string[] | `[]`    | Local extension file paths or directories  |
| `skills`              | string[] | `[]`    | Local skill file paths or directories      |
| `prompts`             | string[] | `[]`    | Local prompt template paths or directories |
| `themes`              | string[] | `[]`    | Local theme file paths or directories      |
| `enableSkillCommands` | boolean  | `true`  | Register skills as `/skill:name` commands  |

Arrays support glob patterns and exclusions. Use `!pattern` to exclude. Use `+path` to force-include an exact path and `-path` to force-exclude an exact path.

#### packages

String form loads all resources from a package:

```json
{
  "packages": ["sypi-skills", "@org/my-extension"]
}
```

Object form filters which resources to load:

```json
{
  "packages": [
    {
      "source": "sypi-skills",
      "skills": ["brave-search", "transcribe"],
      "extensions": []
    }
  ]
}
```

See [packages.md](packages.md) for package management details.

## Example

```json
{
  "defaultProvider": "anthropic",
  "defaultModel": "claude-sonnet-4-20250514",
  "defaultThinkingLevel": "medium",
  "theme": "dark",
  "compaction": {
    "enabled": true,
    "reserveTokens": 16384,
    "keepRecentTokens": 20000
  },
  "retry": {
    "enabled": true,
    "maxRetries": 3
  },
  "warnings": {
    "anthropicExtraUsage": true
  },
  "packages": ["sypi-skills"]
}
```

## Project Overrides

Project settings (`.sypi/settings.json`) override global settings. Nested objects are merged:

```json
// ~/.sypi/settings.json (global)
{
  "theme": "dark",
  "compaction": { "enabled": true, "reserveTokens": 16384 }
}

// .sypi/settings.json (project)
{
  "compaction": { "reserveTokens": 8192 }
}

// Result
{
  "theme": "dark",
  "compaction": { "enabled": true, "reserveTokens": 8192 }
}
```

# Profile hooks

Profiles may run direct commands for lifecycle events. Project profile hooks apply only after project trust. Commands run in the session workspace, never use a shell, and receive only `PATH` plus `SYPI_HOOK_EVENT`; put arguments in `args`, never interpolate shell text. Blocking hooks stop their event with a remedy; advisory hooks report failure and continue.

```json
{
  "hooks": {
    "tool_execution_start": [
      { "command": "./scripts/audit-tool", "args": ["--record"], "gate": "blocking" }
    ],
    "session_compact": [{ "command": "logger", "args": ["sypi compact"] }]
  }
}
```
