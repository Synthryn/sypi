# Profile fields

Every top-level field a profile can hold, what it controls, and the default that applies when you
leave it out.

Every field is optional. A field you do not set is **unset**, and the component that owns it uses
its own default. A field with a bad value falls back to that same default and warns once per
session.

Profiles live at `~/.sypi/profiles/<name>.json`. See
[Change a profile setting](../configure/edit-a-profile.md) for how to edit one.

## Top-level fields

| Field              | Type     | Controls                                                                          |
| ------------------ | -------- | --------------------------------------------------------------------------------- |
| `description`      | string   | one line saying who this profile is for; shown beside its name in the picker      |
| `prompt`           | object   | profile-owned base and append instructions for the system prompt                  |
| `tools`            | string[] | active tool names for this profile; absent uses the session default               |
| `subagentTools`    | string[] | maximum tool names available to every subagent launched by this profile           |
| `extensions`       | gate     | which extensions load                                                             |
| `permissions`      | string   | permission ruleset name, resolved under `~/.sypi/profiles/<profile>/permissions/` |
| `mcp`              | object   | MCP server configurations active under this profile                               |
| `model`            | string   | a preferred model id, recorded in the profile and shown in the profile inspector  |
| `catalog`          | object   | where model ids are resolved from                                                 |
| `theme`            | string   | a theme name recorded in the profile                                              |
| `skills`           | gate     | which skills are discoverable                                                     |
| `subagentPreset`   | string   | subagent preset name; overrides the stored preset when set                        |
| `effort`           | string   | default effort level; a live `/effort` choice wins over it                        |
| `bashTimeout`      | object   | default and maximum bash timeouts                                                 |
| `bash`             | object   | bash result minimization                                                          |
| `compaction`       | object   | compaction tunables                                                               |
| `read`             | object   | line count at which a file read produces a structural summary                     |
| `memory`           | object   | memory tunables                                                                   |
| `rtk`              | object   | shell-proxy tunables                                                              |
| `statusline`       | object   | statusline segment toggles, order, and thresholds                                 |
| `usageLedger`      | object   | subscription usage-window ledger tunables                                         |
| `inclean`          | object   | input cleaning; ANSI stripping is always on                                       |
| `style`            | object   | standing style rules appended to every system prompt, subagents included          |
| `hooks`            | object   | commands SyPi runs on session lifecycle events                                    |
| `verify`           | object   | deterministic done-claim guards                                                   |
| `scratch`          | object   | scratch workspace retention                                                       |
| `ext`              | object   | optional-extension transpile cache                                                |
| `outclean`         | object   | output cleaning; code and tool arguments are never touched                        |
| `loopguard`        | object   | loop and spend guards                                                             |
| `drift`            | object   | drift and thrash detection                                                        |
| `scope`            | object   | scope and blast-radius guard                                                      |
| `playbook`         | object   | playbook injection                                                                |
| `plan`             | object   | plan drafting                                                                     |
| `cacheaudit`       | object   | automatic prompt-cache audit                                                      |
| `approval`         | object   | approval posture and auto-approved tools                                          |
| `sandbox`          | object   | macOS seatbelt sandbox; no effect off macOS                                       |
| `osc`              | object   | terminal OSC escapes; all off by default                                          |
| `codegraph`        | object   | native code graph                                                                 |
| `web`              | object   | web access backends, by name, never credentials                                   |
| `tracker`          | object   | issue-tracker backend selection; names only, never credentials                    |
| `codeIntel`        | object   | language-server launch command per language; environment variables override       |
| `debug`            | object   | debug adapters                                                                    |
| `providers`        | object   | non-secret provider configuration; keys and tokens stay in the credential store   |
| `openrouter`       | object   | upstream pins, model to provider slug                                             |
| `subagents`        | object   | per-role subagent overrides; roster definitions stay in `agents/*.md`             |
| `survey`           | object   | session-start repository survey                                                   |
| `ui`               | object   | interface behaviour shared by every surface                                       |
| `budget`           | object   | preflight token budgeting                                                         |
| `commands`         | object   | per-command visibility and naming                                                 |
| `sessions`         | object   | session auto-naming                                                               |
| `checkpoint`       | object   | checkpoint history and branch review                                              |
| `toolresult`       | object   | tool-result policy thresholds                                                     |
| `swagger`          | object   | OpenAPI query tunables                                                            |
| `netpeek`          | object   | browser network capture                                                           |
| `slop`             | object   | slop scan tunables                                                                |
| `digest`           | object   | since-last-session commit recap                                                   |
| `goal`             | object   | goal continuation backstops                                                       |
| `astEdit`          | object   | structural search and rewrite                                                     |
| `view`             | object   | inline markdown rendering                                                         |
| `promptGuidelines` | array    | custom prompt guidelines replacing the built-in set when present                  |
| `promptDocs`       | boolean  | point the model at the bundled documentation (default off)                        |

## Toggle gates

`extensions` and `skills` take the same shape:

```json
{ "enabled": ["..."], "disabled": ["..."] }
```

An `enabled` allowlist wins over a `disabled` list when both are present. A gate that is absent,
empty, or mistyped allows everything. Gates fail open, so a broken profile never removes your
tooling.

`tools` is a typed active-tool list rather than a gate. Each name is matched against the built-in
and extension tool registry; unknown names are ignored. An empty list intentionally starts the
profile with no active tools. CLI tool allow/deny flags still narrow the result.

`subagentTools` is an additional ceiling: a subagent receives only the intersection of its role
tools, `tools` when set, `subagentTools` when set, and the authority its parent received. A
subagent setting can therefore remove authority but cannot add it.

## Keys with a stated default

Every key below states its own default. Any key not listed either has no default of its own, or
takes its default from the component that reads it.

| Key                                | Default                                                               |
| ---------------------------------- | --------------------------------------------------------------------- |
| `approval.posture`                 | `suggest`                                                             |
| `astEdit.sgTimeoutMs`              | `120000`                                                              |
| `bash.minimizeOutput`              | off                                                                   |
| `budget.announceCache`             | `changes`; also accepts `always` and `never`                          |
| `cacheaudit.auto`                  | off                                                                   |
| `checkpoint.execOutputClamp`       | `500` characters kept from failed shadow-git output                   |
| `checkpoint.listLimit`             | `20` recent checkpoints addressable by list index                     |
| `checkpoint.reviewDiffLines`       | `400` lines for a model-facing branch diff                            |
| `codegraph.autoIndex`              | off; the index builds lazily                                          |
| `compaction.protectedRecentTokens` | no override; fresh context is protected by the host policy            |
| `digest.gitTimeoutMs`              | `2000`                                                                |
| `digest.maxShown`                  | `10` commits before the rest fold                                     |
| `digest.subjectMax`                | `72` characters                                                       |
| `drift.detour`                     | on                                                                    |
| `ext.transpileCacheMb`             | `32`; `0` keeps everything                                            |
| `goal.maxContinuations`            | `50`                                                                  |
| `goal.maxOutputTokens`             | `400000`                                                              |
| `inclean.filler`                   | on                                                                    |
| `loopguard.repeatLimit`            | `3` repeats within the window                                         |
| `loopguard.window`                 | `12` recent tool calls                                                |
| `netpeek.listLimit`                | `50`                                                                  |
| `netpeek.maxEntries`               | `500`                                                                 |
| `netpeek.timeoutMs`                | `10000`                                                               |
| `outclean.prose`                   | off                                                                   |
| `plan.minSteps`                    | `3`                                                                   |
| `scratch.ttlDays`                  | `7`                                                                   |
| `sessions.nameMax`                 | `60` characters                                                       |
| `slop.gitTimeoutMs`                | `5000`                                                                |
| `slop.maxDirExpansionFiles`        | `2000`                                                                |
| `style.minimalSolution`            | on                                                                    |
| `style.terseOutput`                | on                                                                    |
| `survey.enabled`                   | on                                                                    |
| `swagger.defaultLimit`             | `50` endpoints per page                                               |
| `swagger.maxBytes`                 | `8388608`                                                             |
| `swagger.maxDepth`                 | `8`                                                                   |
| `swagger.maxLimit`                 | `200`                                                                 |
| `toolresult.condenserMinTokens`    | `400`                                                                 |
| `toolresult.hardDetailsBytes`      | `16384`                                                               |
| `toolresult.hardResultBytes`       | `131072`                                                              |
| `toolresult.mcpHeadLines`          | `25`                                                                  |
| `toolresult.mcpTailLines`          | `5`                                                                   |
| `toolresult.virtualRead`           | off; trusted sessions may re-read spilled results when enabled        |
| `toolresult.mysqlKeepRows`         | `20`                                                                  |
| `toolresult.searchMinTokens`       | `400`                                                                 |
| `toolresult.webMinTokens`          | `800`                                                                 |
| `tracker.backend`                  | `github`                                                              |
| `tracker.readOnly`                 | on                                                                    |
| `tracker.repo`                     | the current directory's repository                                    |
| `ui.abortReach`                    | `session`, which includes detached background work; also `foreground` |
| `ui.density`                       | `carded`; also `compact` and `dense`                                  |
| `ui.motion`                        | `full`; also `reduced` and `none`                                     |
| `usageLedger.critical`             | `90` percent turns a window red                                       |
| `usageLedger.freshnessMs`          | `600000`                                                              |
| `usageLedger.warn`                 | `75` percent turns a window amber                                     |
| `verify.testOnNonzeroMode`         | `every-dirty-turn`; also `done-claim`                                 |
| `view.maxMdFiles`                  | `500`                                                                 |

## Bash timeouts

`bashTimeout.defaultMs` and `bashTimeout.maxMs` are the two tunables. SyPi uses 120000 ms as the
default timeout and clamps `maxMs` to 600000 ms, so a profile cannot raise the ceiling above ten
minutes.

## Statusline

| Key                             | Default                                                   |
| ------------------------------- | --------------------------------------------------------- |
| `statusline.tempo`              | off                                                       |
| `statusline.latency`            | off                                                       |
| `statusline.usageLimit`         | off                                                       |
| `statusline.contextMeter`       | off                                                       |
| `statusline.follow`             | off                                                       |
| `statusline.egress`             | off                                                       |
| `statusline.order`              | absent, which means the built-in order of all 21 segments |
| `statusline.thresholds.context` | `{ "warn": 70, "critical": 90 }`                          |
| `statusline.thresholds.usage`   | absent, which hands the levels to `usageLedger`           |

## Hooks

`hooks` takes one key per lifecycle event: `tool_execution_start`, `tool_execution_end`, `input`,
`session_start`, `session_shutdown`, `agent_end`, `session_before_compact`, and `session_compact`.

## Commands

`commands` takes four keys.

| Key        | Effect                                                          |
| ---------- | --------------------------------------------------------------- |
| `hidden`   | a list of names; the command disappears from the palette        |
| `disabled` | a list of names; the command is listed but cannot run           |
| `rename`   | name to name; the command answers to the new name instead       |
| `alias`    | name to target; the target command also answers to the new name |

A rename that collides with a name already taken is skipped. So is an alias whose target does not
exist.

## Next

- [Change a profile setting](../configure/edit-a-profile.md): edit these fields
- [Switch profiles](../configure/switch-profiles.md): what the four seeded profiles set
- [Settings fields](settings-fields.md): the other configuration file
