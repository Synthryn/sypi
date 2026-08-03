# Profile configuration

Profiles keep working defaults together: model selection, effort, permissions,
theme, and optional capabilities. Use `/profile` for guided editing; it
validates values and scopes changes to the active profile.

Global profile files live under the sypi state root. A trusted project may add
a limited `.sypi` override. Unknown or invalid settings do not expose secrets
and should be corrected through the profile surface.

Every key below is optional. Its file-level default is **unset**: the named
component then applies its safe, opinionated effective default. The generated
JSON schema provides the nested keys, types, and field-level descriptions for
editors; the table is the discoverable map of every supported top-level field.

| Field              | Default                             | Controls                                                          |
| ------------------ | ----------------------------------- | ----------------------------------------------------------------- |
| `description`      | unset                               | A one-line purpose shown beside the profile name.                 |
| `extensions`       | unset (all enabled)                 | The extension allowlist or denylist.                              |
| `permissions`      | unset (`personal`)                  | The permission ruleset name.                                      |
| `mcp`              | unset                               | Active MCP server configurations.                                 |
| `model`            | unset                               | The preferred model id.                                           |
| `catalog`          | unset                               | Where model ids are resolved.                                     |
| `theme`            | unset (`maple`)                     | The terminal theme applied at session start.                      |
| `skills`           | unset (all enabled)                 | The skill allowlist or denylist.                                  |
| `subagentPreset`   | unset                               | The stored subagent preset override.                              |
| `effort`           | unset                               | The default thinking level.                                       |
| `bashTimeout`      | unset                               | Default and maximum bash timeouts.                                |
| `bash`             | unset (minimization off)            | Bash result minimization.                                         |
| `compaction`       | unset                               | Automatic compaction and tool-result pruning.                     |
| `read`             | unset                               | Line count at which a file read requests a structural summary.    |
| `memory`           | unset                               | Memory capture, search, consolidation, and local embedding.       |
| `rtk`              | unset                               | Shell-proxy binary and bypass prefix.                             |
| `statusline`       | unset (all indicators off)          | Statusline indicators and warning thresholds.                     |
| `usageLedger`      | unset                               | Subscription usage windows and alert thresholds.                  |
| `inclean`          | unset (filler cleaning on)          | Input filler-word cleaning.                                       |
| `style`            | unset (both rules on)               | Terse-output and minimal-solution prompt rules.                   |
| `hooks`            | unset                               | Credential-free lifecycle commands.                               |
| `verify`           | unset                               | Verification gates, receipts, citations, and diagnostics.         |
| `scratch`          | unset (7 days)                      | Scratch-workspace retention.                                      |
| `notepad`          | unset (enabled)                     | Low-context session work notes.                                   |
| `ext`              | unset (32 MiB)                      | Optional-extension transpilation cache size.                      |
| `outclean`         | unset (off)                         | Finished-message prose cleanup.                                   |
| `loopguard`        | unset                               | Loop detection and API-spend limits.                              |
| `drift`            | unset                               | Drift, detour, and classifier checks.                             |
| `scope`            | unset                               | Read-before-edit, task scope, and blast-radius checks.            |
| `playbook`         | unset (off)                         | Matching playbook injection.                                      |
| `plan`             | unset (3 steps)                     | Draft-plan minimum step count.                                    |
| `cacheaudit`       | unset (off)                         | Passive prompt-cache audit.                                       |
| `approval`         | unset (`suggest`)                   | Approval posture and auto-approved tools.                         |
| `sandbox`          | unset                               | Sandbox mode, escape approval, and trusted folders.               |
| `osc`              | unset (all off)                     | Terminal OSC hyperlinks, marks, and progress.                     |
| `codegraph`        | unset (lazy)                        | Native code-graph indexing.                                       |
| `web`              | unset                               | Web fetch and search backends.                                    |
| `tracker`          | unset (`github`, read-only)         | Issue-tracker backend and repository.                             |
| `codeIntel`        | unset                               | Language-server launch commands.                                  |
| `debug`            | unset                               | Debug-adapter binary selection.                                   |
| `providers`        | unset                               | Non-secret provider endpoints and client identity options.        |
| `openrouter`       | unset                               | Model-to-provider pins.                                           |
| `subagents`        | unset                               | Per-role model and effort overrides.                              |
| `survey`           | unset (enabled)                     | Session-start repository survey and token cap.                    |
| `ui`               | unset (`full`, `carded`, `session`) | Motion, transcript density, and escape reach.                     |
| `budget`           | unset                               | Prefix token budgeting, compaction pressure, and cache policy.    |
| `commands`         | unset                               | Per-profile command visibility, disablement, rename, and aliases. |
| `sessions`         | unset (60 characters)               | Automatic session-name length.                                    |
| `checkpoint`       | unset (20, 400, 500)                | Checkpoint listing and branch-review output budgets.              |
| `toolresult`       | unset                               | Tool-result condensation and hard output ceilings.                |
| `swagger`          | unset                               | OpenAPI download and rendering limits.                            |
| `netpeek`          | unset                               | Browser network-capture capacity, list size, and timeout.         |
| `slop`             | unset                               | Slop-scan git timeout and directory expansion cap.                |
| `digest`           | unset                               | Since-last-session commit recap limits.                           |
| `goal`             | unset                               | Goal continuation and output-token backstops.                     |
| `astEdit`          | unset (120 seconds)                 | ast-grep execution timeout.                                       |
| `view`             | unset (500 files)                   | Markdown-picker file limit.                                       |
| `promptGuidelines` | unset (on)                          | Standing prompt-guideline injection.                              |
| `promptDocs`       | unset (off)                         | Bundled-documentation prompt hint.                                |

See [Profiles](../concepts/profiles.md) for precedence and
[Permissions](../concepts/permissions.md) for authority settings.
