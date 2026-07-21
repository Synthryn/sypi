---
title: JardoPI Profile Configuration
tags: [jardopi, reference, config]
---

# JardoPI Profile Configuration

Every option a profile can set, what it does, its allowed values, and its default.
This is the human-readable companion to the generated `profile.schema.json`.

## How config works

- **One surface.** A profile is a single JSON file (`jardopi/profiles/<name>.json`).
  It is the only place these settings live; there are no scattered flags. The
  active profile's name is tracked in `jardopi/state.json`; a project may pin its
  own via `.pi/jardopi/profile`.
- **`name` is the filename.** A profile's name comes from its file name, not a key
  inside the file. Every option below is a top-level key of that JSON object.
- **Defensive reads with a warning.** Each block is read one key at a time. An
  unset key silently takes its default. A _present but mistyped_ value also falls
  back to the default, but warns you once that session -- so a typo never silently
  reverts and leaves you wondering why nothing changed. One bad subkey can never
  invalidate the rest of the profile.
- **Editor autocomplete.** The seeded `$schema` pointer at the top of each profile
  drives autocomplete and value-type hints in your editor. It is permissive:
  unknown keys are allowed and never rejected.
- **Secrets never live here.** API keys, OAuth tokens, database passwords, and the
  ntfy push token live in the OS keyring / `auth.json`, never in the profile. Blocks
  here hold only non-secret config (a client id, a host name, a connection name).
- **State and content are referenced, not inlined.** Rulesets, subagent rosters,
  themes, and playbooks are files on disk; the profile points at them _by name_
  (`permissions`, `subagentPreset`, `theme`) rather than embedding their contents.

Times in `night` windows are local-hour integers (0-23); `end` may wrap past
midnight. Milliseconds are plain numbers.

---

## Identity & routing

Which model, prompt, ruleset, and presets this profile activates.

| Key              | Type / values                                               | Default                     | What it does                                                  |
| ---------------- | ----------------------------------------------------------- | --------------------------- | ------------------------------------------------------------- |
| `model`          | string (e.g. `anthropic/claude-...`)                        | unset (host/provider picks) | Preferred model for the session.                              |
| `prompt`         | string (preset name)                                        | unset (base preset)         | System-prompt preset to assemble.                             |
| `permissions`    | string (ruleset name -> `jardopi/permissions/<name>.jsonl`) | `personal`                  | Which permission ruleset gates tool calls.                    |
| `effort`         | `off` `minimal` `low` `medium` `high` `xhigh` `max`         | unset                       | Default thinking level; a live `/effort` choice wins over it. |
| `subagentPreset` | string (preset name)                                        | unset                       | Subagent roster preset to apply.                              |

## What's enabled

Gates that turn features on or off. A gate with `enabled` acts as a whitelist
(only those named are on); otherwise `disabled` subtracts from "all on".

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

| Key                   | Type    | Default  | What it does                                                      |
| --------------------- | ------- | -------- | ----------------------------------------------------------------- |
| `autoCompact`         | boolean | `true`   | Auto-compact as context nears the model's cut point.              |
| `truncateToolResults` | boolean | `true`   | Smart-prune stale/oversized tool output.                          |
| `threshold`           | number  | `0.8`    | Context-fraction that triggers compaction.                        |
| `emergencyThreshold`  | number  | `0.95`   | Context-fraction that forces an emergency compaction.             |
| `maxToolResultChars`  | number  | `8000`   | Per-tool-result character cap before truncation.                  |
| `breakerMaxAttempts`  | number  | `3`      | Compaction attempts allowed inside the breaker window.            |
| `breakerWindowMs`     | number  | `120000` | Breaker window guarding against a compaction loop.                |
| `segments`            | boolean | `false`  | Segments recovery mode (per-segment markdown + summary pointers). |

### memory

| Key             | Type    | Default                | What it does                                                                                                   |
| --------------- | ------- | ---------------------- | -------------------------------------------------------------------------------------------------------------- |
| `reSearch`      | boolean | `false`                | Re-run memory search after a compaction.                                                                       |
| `autoCapture`   | boolean | `false`                | Boundary fact extractor grows the store from the transcript.                                                   |
| `dream`         | boolean | `false`                | Gated consolidation pass that dedupes/reorganizes the store.                                                   |
| `localEmbedder` | object  | unset (uses fastembed) | Opt into an offline local embedder: `{ module, footprintBytes }`. Absent/oversized -> falls back to fastembed. |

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

Scope and blast-radius guard -- three zero-LLM checks on the tool-call seam.

| Key              | Type                                          | Default                 | What it does                                       |
| ---------------- | --------------------------------------------- | ----------------------- | -------------------------------------------------- |
| `readBeforeEdit` | boolean                                       | `true`                  | Hard-block editing a file that was not read first. |
| `scopeGuard`     | boolean                                       | `true`                  | Soft-flag an edit outside the stated scope.        |
| `blastRadius`    | boolean                                       | `true`                  | Preview-and-block an over-large diff.              |
| `maxFiles`       | number                                        | `4`                     | Files touched before the blast-radius block fires. |
| `maxLines`       | number                                        | `150`                   | Lines changed before the blast-radius block fires. |
| `night`          | `{ start?: number, end?: number }` \| `false` | `{ start: 22, end: 7 }` | Quiet window; `false` disables it.                 |
| `rateLimitMs`    | number                                        | `60000`                 | Minimum gap between guard fires.                   |

### Other behavior keys

| Key                    | Type / values                         | Default     | What it does                                                          |
| ---------------------- | ------------------------------------- | ----------- | --------------------------------------------------------------------- |
| `inclean.filler`       | boolean                               | `true`      | Compress filler words in interactive input (ANSI-strip is always on). |
| `caveman.output`       | boolean                               | `false`     | Rewrite the finalized assistant message into terse "caveman" prose.   |
| `cacheAttribution`     | boolean                               | `false`     | Name why the prompt cache broke on each break.                        |
| `cacheaudit.auto`      | boolean                               | `false`     | Passive once-per-session cache-audit notice.                          |
| `playbook.enabled`     | boolean                               | `false`     | Inject task-specific gotcha snippets on a trigger.                    |
| `plan.minSteps`        | number                                | `3`         | Minimum recommended steps when drafting a plan.                       |
| `loopguard.budgetUsd`  | number                                | unset (off) | Hard-stop the session when API spend hits this USD cap.               |
| `scratch.ttlDays`      | number                                | `7`         | Days before the throwaway scratch workspace is cleaned up.            |
| `queue.defaultLane`    | `steer` \| `followUp`                 | `steer`     | Default lane for type-ahead input.                                    |
| `approval.posture`     | `suggest` \| `copilot` \| `autopilot` | `suggest`   | How aggressively in-cwd edits are auto-approved.                      |
| `approval.autoApprove` | string[] (globs)                      | `[]`        | Path globs whose edits/writes are auto-approved.                      |

### sandbox

macOS seatbelt filesystem sandbox for the bash tool. No-op when the block is
absent, and on non-macOS. When the block is present but `mode` is unset it
defaults to `shadow` (turning the sandbox on never silently starts blocking).

| Key              | Type / values                          | Default                       | What it does                                                             |
| ---------------- | -------------------------------------- | ----------------------------- | ------------------------------------------------------------------------ |
| `mode`           | `off` \| `shadow` \| `enforce`         | `shadow` (when block present) | Observe out-of-boundary writes (`shadow`) or kernel-enforce (`enforce`). |
| `approval`       | `never` \| `on-request` \| `untrusted` | `never`                       | When to prompt for an out-of-boundary write.                             |
| `trustedFolders` | string[]                               | `[]`                          | Extra paths treated as inside the boundary.                              |

### notify

Desktop banner (and optional phone push) when a long turn finishes. The push
token is a secret and lives in the keyring, not here.

| Key             | Type    | Default                | What it does                                    |
| --------------- | ------- | ---------------------- | ----------------------------------------------- |
| `enabled`       | boolean | `true`                 | Fire a desktop banner at turn end.              |
| `minSeconds`    | number  | `30`                   | Only notify for turns at least this long.       |
| `ntfy.enabled`  | boolean | `false`                | Also send a phone push via ntfy.                |
| `ntfy.server`   | string  | `https://ntfy.sh`      | Base URL of the ntfy server.                    |
| `ntfy.topic`    | string  | `""` (empty)           | ntfy topic to post to; empty disables the push. |
| `ntfy.priority` | number  | unset (server default) | ntfy message priority (1-5).                    |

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

Access to the web and to data sources -- selected **by name**, never with
credentials. Keys/passwords stay in the keyring.

### web

| Key             | Type / values                    | Default | What it does                                |
| --------------- | -------------------------------- | ------- | ------------------------------------------- |
| `fetchBackend`  | `plain` \| `crawl4ai`            | `plain` | Backend used to fetch a URL as markdown.    |
| `searchBackend` | `ddg` \| `searxng` \| `crawl4ai` | `ddg`   | Backend used for web search.                |
| `searxngUrl`    | string (URL)                     | unset   | Base URL of a self-hosted SearXNG instance. |
| `cookieReuse`   | boolean                          | `false` | Inactive placeholder (not yet implemented). |

### atlassian

| Key         | Type    | Default | What it does                                            |
| ----------- | ------- | ------- | ------------------------------------------------------- |
| `readOnly`  | boolean | `true`  | Restrict to read-only Jira/Confluence scopes.           |
| `legacy3lo` | boolean | `false` | Deprecated escape hatch onto the classic REST/3LO path. |

### mysql

Passwords stay in the keyring; only non-secret budget and allowlist live here.

| Key              | Type                 | Default     | What it does                                                     |
| ---------------- | -------------------- | ----------- | ---------------------------------------------------------------- |
| `costBudgetRows` | non-negative integer | unset (off) | Block a query whose worst-case row estimate exceeds this budget. |
| `connections`    | string[]             | unset       | Allowlist of connection names permitted under this profile.      |

## Provider & tooling config

Non-secret provider and language-tooling settings. Every credential referenced
here is stored in the credential store, never in the profile.

| Key                      | Type / values                                            | Default               | What it does                                                               |
| ------------------------ | -------------------------------------------------------- | --------------------- | -------------------------------------------------------------------------- |
| `rtk.bypassPrefix`       | string                                                   | `NORTK `              | Command prefix that bypasses the rtk proxy.                                |
| `rtk.binary`             | string                                                   | `rtk`                 | rtk executable name/path.                                                  |
| `anthropic.rewriteMode`  | `aggressive` \| `path-safe` \| `technical-safe` \| `off` | `aggressive`          | URL/identity rewrite aggressiveness for the Claude provider.               |
| `providers.xai.clientId` | string                                                   | `grok-cli`            | OAuth client id presented for the xAI/Grok provider.                       |
| `providers.minimax.host` | string                                                   | `""` (region default) | API host base for MiniMax; empty selects the region default.               |
| `providers.kimi.home`    | string                                                   | `~/.kimi-code`        | Official Kimi CLI home reused read-only for session credentials.           |
| `openrouter.pins`        | `Record<modelId, providerSlug>`                          | `{}` (no pins)        | Forces a given OpenRouter model onto a specific upstream provider.         |
| `codeIntel.servers`      | `Record<lang, "cmd --args">`                             | `{}` (built-ins)      | Per-language LSP launch commands; env vars override.                       |
| `debug.jsAdapter`        | string                                                   | `js-debug-adapter`    | Debug-adapter binary; env `JARDOPI_JS_DEBUG` overrides.                    |
| `subagents`              | `Record<role, { model?, effort? }>`                      | `{}` (no overrides)   | Per-role subagent model/effort overrides; roster defs stay in `.md` files. |
