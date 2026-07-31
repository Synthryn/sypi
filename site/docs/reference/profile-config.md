# Profile Config Reference

Every option a profile can set, what it does, its allowed values, and its
default. This is the human-readable companion to the generated
`profile.schema.json` in the repo root.

For the concept this configures, see [Profiles](../concepts/profiles.md).

Times in `night` windows are local-hour integers (0-23); `end` may wrap past
midnight. Milliseconds are plain numbers.

## Identity & routing

Which model, prompt, ruleset, and presets this profile activates.

| Key              | Type / values                                            | Default                     | What it does                                                  |
| ---------------- | -------------------------------------------------------- | --------------------------- | ------------------------------------------------------------- |
| `description`    | string                                                   | unset                       | One line saying who this profile is for; shown in the picker. |
| `model`          | string (e.g. `anthropic/claude-...`)                     | unset (host/provider picks) | Preferred model for the session.                              |
| `catalog`        | `{ source?: "bundled" \| "index" \| "models-dev" }`      | `bundled`                   | Which model catalogs a model id resolves against.             |
| `permissions`    | string (ruleset name -> `sypi/permissions/<name>.jsonl`) | `personal`                  | Which permission ruleset gates tool calls.                    |
| `effort`         | `off` `minimal` `low` `medium` `high` `xhigh` `max`      | unset                       | Default thinking level; a live `/effort` choice wins over it. |
| `subagentPreset` | string (preset name)                                     | unset                       | Subagent roster preset to apply.                              |

### catalog

A model id resolves against catalogs in a declared order, floor first, and a
later source answers over an earlier one:

1. **the shipped snapshot** - committed with the release, always consulted,
   never reaches the network. Everything in it resolves on a machine with no
   connectivity.
2. **the published model index** - whatever the last explicit refresh wrote to
   disk. Consulted only when `catalog.source` is `index`; it is never fetched
   in the background.
3. **the models.dev index** - the public index at
   `https://models.dev/api.json`, as an explicit refresh last wrote it to
   disk. Consulted only when `catalog.source` is `models-dev`, and never
   fetched in the background either. The index is public, so no account or
   key is involved.
4. **your own model definitions** - `models.json` in the agent home, always
   consulted, always wins.

The two indexes are alternatives: `catalog.source` selects which of them joins
the snapshot and your own definitions, and `bundled` selects neither.

A model id that resolves in none of them is reported with the sources that were
consulted and how many models each held, so a miss says where it looked.

## What's enabled

Gates that turn features on or off. A gate with `enabled` acts as a
whitelist (only those named are on); otherwise `disabled` subtracts from
"all on".

| Key          | Type / values                                 | Default     | What it does                                                                  |
| ------------ | --------------------------------------------- | ----------- | ----------------------------------------------------------------------------- |
| `extensions` | `{ enabled?: string[], disabled?: string[] }` | all on      | Which extensions load.                                                        |
| `skills`     | `{ enabled?: string[], disabled?: string[] }` | all on      | Which skills are discoverable.                                                |
| `mcp`        | `Record<string, serverConfig>`                | `{}` (none) | External MCP servers to connect (per-server `enabled`, `profiles` allowlist). |

## Behavior

Runtime guards, budgets, and turn-time behavior.

### bashTimeout

| Key         | Type   | Default         | What it does                                                  |
| ----------- | ------ | --------------- | ------------------------------------------------------------- |
| `defaultMs` | number | `120000` (120s) | Timeout applied to a bash call that sets none.                |
| `maxMs`     | number | `600000` (600s) | Hard ceiling; any larger requested timeout is capped to this. |

### compaction

| Key                   | Type    | Default | What it does                                                               |
| --------------------- | ------- | ------- | -------------------------------------------------------------------------- |
| `autoCompact`         | boolean | `true`  | Auto-compact as context nears the model's cut point.                       |
| `truncateToolResults` | boolean | `true`  | Smart-prune stale/oversized tool output.                                   |
| `threshold`           | number  | `0.8`   | Context-fraction that triggers compaction, when no per-model rule applies. |
| `maxToolResultChars`  | number  | `8000`  | Per-tool-result character cap before truncation.                           |
| `segments`            | boolean | `false` | Segments recovery mode (per-segment markdown + summary pointers).          |

### memory

| Key             | Type             | Default                | What it does                                                                                                                                                |
| --------------- | ---------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `reSearch`      | boolean          | `false`                | Re-run memory search after a compaction.                                                                                                                    |
| `autoCapture`   | boolean          | `false`                | Boundary fact extractor grows the store from the transcript.                                                                                                |
| `dream`         | boolean          | `false`                | Gated consolidation pass that dedupes/reorganizes the store.                                                                                                |
| `localEmbedder` | `true` \| object | unset (uses fastembed) | Opt into an offline local embedder: `true` for the defaults, or `{ module, footprintMb }`. Absent, or too large for free memory -> falls back to fastembed. |

### verify

Deterministic, no-LLM guards that ground "done" claims in real outcomes.

| Key                 | Type                                          | Default                 | What it does                                                       |
| ------------------- | --------------------------------------------- | ----------------------- | ------------------------------------------------------------------ |
| `greenLie`          | boolean                                       | `true`                  | Trip when a success claim contradicts a non-zero exit.             |
| `doneGate`          | boolean                                       | `true`                  | Re-run the gate before accepting a done-claim.                     |
| `receipt`           | boolean                                       | `true`                  | Emit a proof-not-prose verification receipt.                       |
| `testOnNonzero`     | boolean                                       | `true`                  | Run tests when a command exits non-zero.                           |
| `testOnNonzeroMode` | `"every-dirty-turn"` \| `"done-claim"`        | `"every-dirty-turn"`    | When the mid-work gate fires; `done-claim` disables mid-work runs. |
| `citations`         | boolean                                       | `true`                  | Flag `file:line` citations that no longer point at a real line.    |
| `diagnosticsOnEdit` | boolean                                       | `false`                 | Pull diagnostics after an edit.                                    |
| `night`             | `{ start?: number, end?: number }` \| `false` | `{ start: 22, end: 7 }` | Quiet window that suppresses nags; `false` disables it.            |
| `gateTimeoutMs`     | number                                        | `120000`                | Wall-clock ceiling on one gate run.                                |
| `rateLimitMs`       | number                                        | `60000`                 | Minimum gap between guard fires.                                   |
| `debounceMs`        | number                                        | `8000`                  | Quiet gap after an edit before the mid-work gate runs; `0` off.    |

### drift

Nudges the agent back on track without becoming a token-burning nag.

| Key                   | Type                                          | Default                 | What it does                                                   |
| --------------------- | --------------------------------------------- | ----------------------- | -------------------------------------------------------------- |
| `classifier`          | boolean                                       | `false`                 | Blocking ask-vs-assume LLM classifier (opt-in).                |
| `detour`              | boolean                                       | `true`                  | Zero-LLM "too many reads without an edit" nudge.               |
| `detourThreshold`     | number                                        | `12`                    | Reads/searches since the last edit that trip the detour nudge. |
| `night`               | `{ start?: number, end?: number }` \| `false` | `{ start: 22, end: 7 }` | Quiet window; `false` disables it.                             |
| `rateLimitMs`         | number                                        | `300000`                | Minimum gap between nudges.                                    |
| `classifierTimeoutMs` | number                                        | `8000`                  | Ceiling on one (blocking) classifier query.                    |

### scope

Scope and blast-radius guard — three zero-LLM checks on the tool-call seam.

| Key              | Type                                          | Default                 | What it does                                       |
| ---------------- | --------------------------------------------- | ----------------------- | -------------------------------------------------- |
| `readBeforeEdit` | boolean                                       | `true`                  | Hard-block editing a file that was not read first. |
| `scopeGuard`     | boolean                                       | `true`                  | Soft-flag an edit outside the stated scope.        |
| `blastRadius`    | boolean                                       | `true`                  | Preview-and-block an over-large diff.              |
| `maxFiles`       | number                                        | `4`                     | Files touched before the blast-radius block fires. |
| `maxLines`       | number                                        | `150`                   | Lines changed before the blast-radius block fires. |
| `night`          | `{ start?: number, end?: number }` \| `false` | `{ start: 22, end: 7 }` | Quiet window; `false` disables it.                 |
| `rateLimitMs`    | number                                        | `60000`                 | Minimum gap between guard fires.                   |

### style

Standing style rules appended to every system prompt, subagents included.
Each is independent: setting one to `false` removes that rule's text from the
prompt entirely rather than negating it in prose.

| Key               | Type    | Default | What it does                                                                          |
| ----------------- | ------- | ------- | ------------------------------------------------------------------------------------- |
| `terseOutput`     | boolean | `true`  | Answer in terse prose — filler dropped, every technical detail kept.                  |
| `minimalSolution` | boolean | `true`  | Climb a smallest-change ladder and stop at the first rung that satisfies the request. |

### Other behavior keys

| Key                          | Type / values                         | Default     | What it does                                                                                                                                                    |
| ---------------------------- | ------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inclean.filler`             | boolean                               | `true`      | Compress filler words in interactive input (ANSI-strip is always on).                                                                                           |
| `outclean.prose`             | boolean                               | `false`     | Rewrite the finalized assistant message's prose terser after the fact.                                                                                          |
| `cacheAttribution`           | boolean                               | `false`     | Name why the prompt cache broke on each break.                                                                                                                  |
| `promptDocs`                 | boolean                               | `false`     | Tell the model where sypi's own documentation and examples live.                                                                                                |
| `cacheaudit.auto`            | boolean                               | `false`     | Passive once-per-session cache-audit notice.                                                                                                                    |
| `playbook.enabled`           | boolean                               | `false`     | Inject task-specific gotcha snippets on a trigger.                                                                                                              |
| `plan.minSteps`              | number                                | `3`         | Minimum recommended steps when drafting a plan.                                                                                                                 |
| `loopguard.budgetUsd`        | number                                | unset (off) | Hard-stop the session when API spend hits this USD cap.                                                                                                         |
| `scratch.ttlDays`            | number                                | `7`         | Days before the throwaway scratch workspace is cleaned up.                                                                                                      |
| `ext.transpileCacheMb`       | number                                | `32`        | Megabytes of transpiled extension modules kept on disk; `0` keeps all.                                                                                          |
| `usageLedger.windows`        | string[]                              | provider's  | Which subscription usage windows the ledger tracks.                                                                                                             |
| `usageLedger.warn`           | number (percent)                      | `75`        | Window utilization percent that turns the meter amber.                                                                                                          |
| `usageLedger.critical`       | number (percent)                      | `90`        | Window utilization percent that turns the meter red.                                                                                                            |
| `usageLedger.freshnessMs`    | number                                | `600000`    | How long a ledger reading stays fresh before it is re-derived.                                                                                                  |
| `queue.defaultLane`          | `steer` \| `followUp`                 | `steer`     | Default lane for type-ahead input.                                                                                                                              |
| `approval.posture`           | `suggest` \| `copilot` \| `autopilot` | `suggest`   | How aggressively in-cwd edits are auto-approved.                                                                                                                |
| `approval.autoApprove`       | string[] (globs)                      | `[]`        | Path globs whose edits/writes are auto-approved.                                                                                                                |
| `approval.autoTrustProjects` | boolean                               | `false`     | Answer the project-trust question "yes" automatically. Off because trusting a project runs its bundled extensions at your user account the moment you enter it. |

### sandbox

macOS seatbelt filesystem sandbox for the bash tool. No-op when the block is
absent, and on non-macOS. When the block is present but `mode` is unset it
defaults to `shadow` (turning the sandbox on never silently starts
blocking).

| Key              | Type / values                          | Default                       | What it does                                                             |
| ---------------- | -------------------------------------- | ----------------------------- | ------------------------------------------------------------------------ |
| `mode`           | `off` \| `shadow` \| `enforce`         | `shadow` (when block present) | Observe out-of-boundary writes (`shadow`) or kernel-enforce (`enforce`). |
| `approval`       | `never` \| `on-request` \| `untrusted` | `never`                       | When to prompt for an out-of-boundary write.                             |
| `trustedFolders` | string[]                               | `[]`                          | Extra paths treated as inside the boundary.                              |

## Display

Themed HUD and terminal polish. All optional, most off by default.

| Key                       | Type / values | Default                 | What it does                                                                                       |
| ------------------------- | ------------- | ----------------------- | -------------------------------------------------------------------------------------------------- |
| `theme`                   | string        | `maple`                 | TUI theme applied at session start.                                                                |
| `statusline.tempo`        | boolean       | `false`                 | Show the TTFT/tokens-per-sec tempo line.                                                           |
| `statusline.latency`      | boolean       | `false`                 | Show last-turn wall-clock latency.                                                                 |
| `statusline.usageLimit`   | boolean       | `false`                 | Show a peak provider-utilization pill.                                                             |
| `statusline.contextMeter` | boolean       | `false`                 | Render the context-rot % as a fill bar.                                                            |
| `statusline.follow`       | boolean       | `false`                 | Show the `basename:line` being touched.                                                            |
| `statusline.egress`       | boolean       | `false`                 | Show a distinct-egress-host ledger.                                                                |
| `statusline.thresholds`   | object        | `70`/`90` warn/critical | Per-segment warn/critical colour thresholds: `{ usage:{warn,critical}, context:{warn,critical} }`. |
| `osc.hyperlinks`          | boolean       | `false`                 | Clickable `file:line` terminal links.                                                              |
| `osc.marks`               | boolean       | `false`                 | Prompt/output marks.                                                                               |
| `osc.progress`            | boolean       | `false`                 | Dock/taskbar progress indicator.                                                                   |

## Web & data integrations

Access to the web and to data sources — selected **by name**, never with
credentials. Keys/passwords stay in the keyring.

### web

| Key             | Type / values          | Default                               | What it does                                         |
| --------------- | ---------------------- | ------------------------------------- | ---------------------------------------------------- |
| `fetchBackend`  | `plain` \| `crawl4ai`  | `plain`                               | Backend used to fetch a URL as markdown.             |
| `searchChain`   | array of backend names | `native`, `ddg`, `ddg-lite`, `mojeek` | Search order; the first leg with results wins.       |
| `searchBackend` | one backend name       | unset                                 | Pins search to that backend alone (no fall-through). |
| `searxngUrl`    | string (URL)           | unset                                 | Base URL of a self-hosted SearXNG instance.          |
| `cookieReuse`   | boolean                | `false`                               | Inactive placeholder (not yet implemented).          |

Backend names: `native` (the active model provider's own server-side search,
using the model credential you already configured — never a new key, and never
a subscription token), `ddg`, `ddg-lite`, `mojeek` (key-free scraped
endpoints), `searxng` and `crawl4ai` (self-hosted, opt-in). A leg that is
blocked, errors, or returns nothing hands over to the next; when every leg
misses, the tool reports each backend and its reason rather than an empty
result. Most providers have no native search, so the keyless legs are the real
default rather than a fallback.

### atlassian

| Key        | Type    | Default | What it does                                  |
| ---------- | ------- | ------- | --------------------------------------------- |
| `readOnly` | boolean | `true`  | Restrict to read-only Jira/Confluence scopes. |

### tracker

Selection and targeting only — the `github` backend authenticates through
`gh auth login`, and no credential is ever read from or written to a profile.

| Key        | Type    | Default            | What it does                                                  |
| ---------- | ------- | ------------------ | ------------------------------------------------------------- |
| `backend`  | string  | `github`           | Which issue-tracker backend answers (`github`: the `gh` CLI). |
| `repo`     | string  | unset (cwd's repo) | Repository the backend targets, `owner/name`.                 |
| `readOnly` | boolean | `true`             | Restrict to the read ops (`search`, `get_issue`).             |

## Provider & tooling config

Non-secret provider and language-tooling settings. Every credential
referenced here is stored in the credential store, never in the profile.

| Key                                   | Type / values                                            | Default               | What it does                                                               |
| ------------------------------------- | -------------------------------------------------------- | --------------------- | -------------------------------------------------------------------------- |
| `rtk.bypassPrefix`                    | string                                                   | `NORTK `              | Command prefix that bypasses the rtk proxy.                                |
| `rtk.binary`                          | string                                                   | `rtk`                 | rtk executable name/path.                                                  |
| `anthropic.rewriteMode`               | `aggressive` \| `path-safe` \| `technical-safe` \| `off` | `aggressive`          | URL/identity rewrite aggressiveness for the Claude provider.               |
| `providers.minimax.host`              | string                                                   | `""` (region default) | API host base for MiniMax; empty selects the region default.               |
| `providers.kimi.home`                 | string                                                   | `~/.kimi-code`        | Official Kimi CLI home reused read-only for session credentials.           |
| `providers.google.geminiCliVersion`   | string                                                   | unset (resolved)      | Pins the CLI version reported in the identity headers.                     |
| `providers.google.antigravityVersion` | string                                                   | unset (resolved)      | Pins the editor version reported in the identity headers.                  |
| `providers.google.project`            | string                                                   | unset                 | Cloud Code Assist project id, when the account requires an explicit one.   |
| `openrouter.pins`                     | `Record<modelId, providerSlug>`                          | `{}` (no pins)        | Forces a given OpenRouter model onto a specific upstream provider.         |
| `codeIntel.servers`                   | `Record<lang, "cmd --args">`                             | `{}` (built-ins)      | Per-language LSP launch commands; env vars override.                       |
| `debug.jsAdapter`                     | string                                                   | `js-debug-adapter`    | Debug-adapter binary; env `SYPI_JS_DEBUG` overrides.                       |
| `subagents`                           | `Record<role, { model?, effort? }>`                      | `{}` (no overrides)   | Per-role subagent model/effort overrides; roster defs stay in `.md` files. |

There is deliberately no key for the xAI/Grok OAuth client id. That identity is
a fixed registered value held privately by the provider's own auth module: the
authorization host accepts only that client, so an override could do nothing
but break the login.

Releases before this one listed a `providers.xai.clientId` key here. It had no
reader and never took effect. Because profiles accept unknown keys, a profile
that still sets it is not an error — it is simply ignored, and can be deleted.

## Limits and result handling

These limits are all positive integers unless noted otherwise. Invalid values
fall back to the stated default and produce one warning for that setting.

### budget

| Key                   | Type / values                                     | Default   | What it does                                                 |
| --------------------- | ------------------------------------------------- | --------- | ------------------------------------------------------------ |
| `prefixTokens`        | integer >= 0                                      | `32000`   | Maximum token budget for sealed prompt-prefix sources.       |
| `conversationTokens`  | integer >= 0                                      | `120000`  | Maximum token budget for live conversation context.          |
| `reserveOutputTokens` | integer >= 0                                      | `8000`    | Context tokens reserved for the model response.              |
| `announce`            | boolean                                           | `true`    | Show a receipt when a prefix-invalidation event occurs.      |
| `announceCache`       | `never` \| `changes` \| `always`                  | `changes` | Which cache states produce a receipt.                        |
| `values`              | `Record<string, number>`                          | `{}`      | Per-source prefix-ranking value overrides.                   |
| `families`            | `Record<string, "claude" \| "o200k" \| "cl100k">` | `{}`      | Tokenizer family selected by model-id substring.             |
| `cacheBreakpoints`    | integer >= 0                                      | `4`       | Cache breakpoints allowed per request.                       |
| `compactAtPressure`   | number, 0-1                                       | `0.9`     | Context pressure at which compaction is requested.           |
| `autoCompact`         | boolean                                           | `true`    | Open the compaction release valve at the pressure threshold. |

### checkpoint

| Key               | Type / values    | Default | What it does                                            |
| ----------------- | ---------------- | ------- | ------------------------------------------------------- |
| `listLimit`       | positive integer | `20`    | Number of recent checkpoints addressable by list index. |
| `reviewDiffLines` | positive integer | `400`   | Line budget for a model-facing branch-review diff.      |
| `execOutputClamp` | positive integer | `500`   | Characters retained from failed shadow-git output.      |

### toolresult

| Key                  | Type / values    | Default  | What it does                                                   |
| -------------------- | ---------------- | -------- | -------------------------------------------------------------- |
| `condenserMinTokens` | positive integer | `400`    | Leave verbose JSON results verbatim below this token size.     |
| `searchMinTokens`    | positive integer | `400`    | Leave search output verbatim below this token size.            |
| `webMinTokens`       | positive integer | `800`    | Leave web output verbatim below this token size.               |
| `mysqlKeepRows`      | positive integer | `20`     | Rows retained when a large MySQL result is trimmed.            |
| `mcpHeadLines`       | positive integer | `25`     | Leading lines retained when non-JSON MCP output is collapsed.  |
| `mcpTailLines`       | positive integer | `5`      | Trailing lines retained when non-JSON MCP output is collapsed. |
| `hardResultBytes`    | positive integer | `131072` | Hard byte ceiling for one tool result's text.                  |
| `hardDetailsBytes`   | positive integer | `16384`  | Hard byte ceiling for one tool result's structured details.    |

### swagger

| Key            | Type / values    | Default   | What it does                                        |
| -------------- | ---------------- | --------- | --------------------------------------------------- |
| `maxBytes`     | positive integer | `8388608` | Byte cap for a fetched OpenAPI specification.       |
| `defaultLimit` | positive integer | `50`      | Endpoint-list page size when no limit is supplied.  |
| `maxLimit`     | positive integer | `200`     | Largest endpoint-list page size a call may request. |
| `maxDepth`     | positive integer | `8`       | Detail nesting depth rendered before elision.       |

### netpeek

| Key          | Type / values    | Default | What it does                                            |
| ------------ | ---------------- | ------- | ------------------------------------------------------- |
| `maxEntries` | positive integer | `500`   | Captured requests retained in the ring buffer.          |
| `listLimit`  | positive integer | `50`    | Rows shown by `netpeek` list when no limit is supplied. |
| `timeoutMs`  | positive integer | `10000` | Ceiling in milliseconds for one browser CDP command.    |

### slop

| Key                    | Type / values    | Default | What it does                                     |
| ---------------------- | ---------------- | ------- | ------------------------------------------------ |
| `gitTimeoutMs`         | positive integer | `5000`  | Ceiling in milliseconds for one git enumeration. |
| `maxDirExpansionFiles` | positive integer | `2000`  | Files one directory-path entry may expand to.    |

### digest

| Key            | Type / values    | Default | What it does                                         |
| -------------- | ---------------- | ------- | ---------------------------------------------------- |
| `gitTimeoutMs` | positive integer | `2000`  | Ceiling in milliseconds for one git query.           |
| `maxShown`     | positive integer | `10`    | Commits listed before the recap folds the remainder. |
| `subjectMax`   | positive integer | `72`    | Commit-subject characters shown before truncation.   |

### goal

| Key                | Type / values    | Default  | What it does                                                 |
| ------------------ | ---------------- | -------- | ------------------------------------------------------------ |
| `maxContinuations` | positive integer | `50`     | Continuations before a never-cleared goal stops re-engaging. |
| `maxOutputTokens`  | positive integer | `400000` | Output-token budget after which goal re-engagement stops.    |

### Other limits

| Key                   | Type / values    | Default  | What it does                                      |
| --------------------- | ---------------- | -------- | ------------------------------------------------- |
| `astEdit.sgTimeoutMs` | positive integer | `120000` | Ceiling in milliseconds for one ast-grep run.     |
| `view.maxMdFiles`     | positive integer | `500`    | Markdown files the `/md` picker lists at most.    |
| `sessions.nameMax`    | positive integer | `60`     | Longest name automatically assigned to a session. |
