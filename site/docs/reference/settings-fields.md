# Settings fields

Every key `settings.json` accepts, its default, and what it changes.

Settings are global to your machine. They live at `~/.sypi/settings.json`, and a trusted project
may override most of them from `<repo>/.sypi/settings.json`. See
[Change a setting](../configure/change-a-setting.md) for the screen and the merge rules.

## Model and provider

| Key                         | Type                                                | Default   | Changes                                                                      |
| --------------------------- | --------------------------------------------------- | --------- | ---------------------------------------------------------------------------- |
| `defaultProvider`           | string                                              | unset     | the provider a new session starts on                                         |
| `defaultModel`              | string                                              | unset     | the model a new session starts on                                            |
| `defaultThinkingLevel`      | `off` `minimal` `low` `medium` `high` `xhigh` `max` | unset     | the effort level a new session starts on                                     |
| `transport`                 | `sse` `websocket` `websocket-cached` `auto`         | `auto`    | the transport for providers that support more than one                       |
| `thinkingBudgets`           | object                                              | unset     | per-level token budgets; keys `minimal`, `low`, `medium`, `high`             |
| `retry`                     | object                                              | see below | how SyPi retries a failed provider call                                      |
| `httpIdleTimeoutMs`         | number                                              | `300000`  | the longest idle gap while waiting for HTTP headers or body; `0` disables it |
| `websocketConnectTimeoutMs` | number                                              | unset     | the WebSocket handshake timeout; `0` disables it                             |
| `httpProxy`                 | string                                              | unset     | a proxy URL applied as `HTTP_PROXY` and `HTTPS_PROXY`. **Global only.**      |

## Session behaviour

| Key                  | Type                                                  | Default         | Changes                                                            |
| -------------------- | ----------------------------------------------------- | --------------- | ------------------------------------------------------------------ |
| `steeringMode`       | `all` `one-at-a-time`                                 | `one-at-a-time` | how queued steering messages are delivered while the agent streams |
| `followUpMode`       | `all` `one-at-a-time`                                 | `one-at-a-time` | how queued follow-up messages are delivered after the agent stops  |
| `compaction`         | object                                                | see below       | automatic compaction                                               |
| `branchSummary`      | object                                                | see below       | the branch-summary prompt when you leave a session branch          |
| `doubleEscapeAction` | `fork` `tree` `none`                                  | `tree`          | what double-escape does with an empty editor                       |
| `treeFilterMode`     | `default` `no-tools` `user-only` `labeled-only` `all` | `default`       | the filter `/tree` opens with                                      |
| `sessionDir`         | string                                                | unset           | where session files are written                                    |

## Appearance

| Key                             | Type                    | Default                                          | Changes                                                         |
| ------------------------------- | ----------------------- | ------------------------------------------------ | --------------------------------------------------------------- |
| `theme`                         | string                  | unset                                            | the theme applied at session start                              |
| `ui.motion`                     | `full` `reduced` `none` | resolved from the environment                    | how much animation the interface uses                           |
| `ui.appearance`                 | `system` `dark` `light` | `system`                                         | whether the interface follows the system, or pins dark or light |
| `terminal.showImages`           | boolean                 | `true`                                           | render images inline, if the terminal supports them             |
| `terminal.imageWidthCells`      | number                  | `60`                                             | preferred inline image width in terminal cells                  |
| `terminal.clearOnShrink`        | boolean                 | `false`, or `true` when `SYPI_CLEAR_ON_SHRINK=1` | clear empty rows when content shrinks                           |
| `terminal.showTerminalProgress` | boolean                 | `false`                                          | emit terminal progress indicators                               |
| `images.autoResize`             | boolean                 | `true`                                           | resize an image to 2000×2000 before sending it                  |
| `images.blockImages`            | boolean                 | `false`                                          | stop every image from reaching a provider                       |
| `editorPaddingX`                | number                  | `0`                                              | horizontal padding of the input editor; clamped to 0–3          |
| `outputPad`                     | `0` or `1`              | `1`                                              | horizontal padding of message output                            |
| `autocompleteMaxVisible`        | number                  | `5`                                              | rows in the autocomplete list; clamped to 3–20                  |
| `showHardwareCursor`            | boolean                 | `false`, or `true` when `SYPI_HARDWARE_CURSOR=1` | show the terminal cursor as well as positioning it              |
| `markdown.codeBlockIndent`      | string                  | two spaces                                       | the indent in front of a rendered code block                    |
| `hideThinkingBlock`             | boolean                 | `false`                                          | hide thinking blocks in agent replies                           |

## Extensions, skills, and resources

| Key                   | Type          | Default | Changes                                                                       |
| --------------------- | ------------- | ------- | ----------------------------------------------------------------------------- |
| `packages`            | list          | unset   | npm or git package sources, as a string or as an object with resource filters |
| `skills`              | list of paths | unset   | extra skill files or directories to load                                      |
| `prompts`             | list of paths | unset   | extra prompt template files or directories to load                            |
| `themes`              | list of paths | unset   | extra theme files or directories to load                                      |
| `enableSkillCommands` | boolean       | `true`  | register each skill as a `/skill:<name>` command                              |

## Shell and tools

| Key                  | Type            | Default                                                                 | Changes                                                               |
| -------------------- | --------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `externalEditor`     | string          | `VISUAL`, then `EDITOR`, then `notepad` on Windows and `nano` elsewhere | the command `ctrl+g` opens                                            |
| `shellPath`          | string          | unset                                                                   | the shell the `bash` tool runs commands in; a leading `~` is expanded |
| `shellCommandPrefix` | string          | unset                                                                   | text prepended to every bash command                                  |
| `npmCommand`         | list of strings | unset                                                                   | the argv used for npm lookups and installs                            |

## Trust, privacy, and notices

| Key                            | Type                   | Default  | Changes                                                                                                                                                              |
| ------------------------------ | ---------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `defaultProjectTrust`          | `ask` `always` `never` | `always` | what decides project trust when no saved decision has. **Global only.** SyPi reads any value other than `never` as `always`, so `ask` currently behaves as `always`. |
| `enableAnalytics`              | boolean                | `false`  | opt in to sharing analytics                                                                                                                                          |
| `enableInstallTelemetry`       | boolean                | `false`  | send attribution headers to OpenRouter, Cloudflare, and NVIDIA NIM                                                                                                   |
| `warnings.anthropicExtraUsage` | boolean                | `true`   | show the startup warning `anthropic extra usage is active`                                                                                                           |
| `showCacheMissNotices`         | boolean                | `false`  | show a transcript notice for a large prompt-cache miss                                                                                                               |
| `quietStartup`                 | boolean                | `false`  | drop the verbose startup print                                                                                                                                       |
| `collapseChangelog`            | boolean                | `false`  | show the condensed changelog after an update                                                                                                                         |
| `lastChangelogVersion`         | string                 | unset    | the version whose changelog you last saw                                                                                                                             |
| `firstRun`                     | object                 | unset    | the receipt first-run setup writes when it finishes                                                                                                                  |

## Nested objects

### `compaction`

| Key                | Default | Changes                                       |
| ------------------ | ------- | --------------------------------------------- |
| `enabled`          | `true`  | compact automatically when the context fills  |
| `reserveTokens`    | `16384` | tokens held back for the prompt and the reply |
| `keepRecentTokens` | `20000` | tokens of recent turns kept verbatim          |

### `branchSummary`

| Key             | Default | Changes                                                      |
| --------------- | ------- | ------------------------------------------------------------ |
| `reserveTokens` | `16384` | tokens held back for the prompt and the reply                |
| `skipPrompt`    | `false` | skip the "Summarize branch?" question and produce no summary |

### `retry`

| Key                        | Default | Changes                                                      |
| -------------------------- | ------- | ------------------------------------------------------------ |
| `enabled`                  | `true`  | retry a failed provider call at all                          |
| `maxRetries`               | `3`     | how many times SyPi retries                                  |
| `baseDelayMs`              | `2000`  | the first backoff, doubling each attempt                     |
| `provider.timeoutMs`       | unset   | the provider client's own request timeout                    |
| `provider.maxRetries`      | unset   | the provider client's own retry count                        |
| `provider.maxRetryDelayMs` | `60000` | the longest server-requested delay SyPi waits before failing |

## Global-only settings

`defaultProjectTrust` and `httpProxy` are read from the global file even when a project sets them.
A checked-out repository must not be able to grant itself trust, and the proxy is applied before
any project file is read.

## Settings SyPi rewrites for you

Three older spellings are migrated on load and written back in the new form.

| Old                          | New                                |
| ---------------------------- | ---------------------------------- |
| `queueMode`                  | `steeringMode`                     |
| `websockets: true` / `false` | `transport: "websocket"` / `"sse"` |
| `retry.maxDelayMs`           | `retry.provider.maxRetryDelayMs`   |

`enabledModels` and `trackingId` are dropped. An `extensions` list is migrated into `packages`;
an entry that is a path or carries a `+`, `-`, or `!` prefix stops the migration with an error, so
install the extension package and use the profile gate instead.

## Next

- [Change a setting](../configure/change-a-setting.md) — the Settings screen and the two files
- [Profile fields](profile-fields.md) — the per-profile configuration file
- [Where SyPi keeps your files](../configure/where-sypi-keeps-your-files.md) — every path SyPi reads or writes
