# JardoPI Audit — 2026-07-17

Five-agent audit: internal systems, interface surfaces, pi.dev ecosystem, cross-harness comparison, synthesis. Synthesis first; raw agent reports appended.

---

# Final Synthesis

## (a) Codebase health

**Grade: A− (strong).** 44 extensions + a 17-module `jardopi-core` barrel, and the architecture laws that matter (L1 independence, L2 one-tool-per-domain, L3 zero in-repo state) all hold cleanly — zero cross-extension imports and zero structural violations. The remaining risk is entirely _operational_, not architectural: a handful of hard external-process dependencies with uneven fallback behavior, and a pervasive (mostly deliberate) "catch → return default" style that self-heals corrupt state but can mask config drift. `profile.ts` and `paths.ts` are defensively written. The one thing keeping this off an A is the rtk chokepoint (below) — a single missing binary can break every bash call in every session. Fix that and it's an A.

### Consolidated fragility list (ranked by blast radius)

| #   | Risk                                                                                                                                                                                                                                                                    | file:line                                                    | Severity | Note                                                                               |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | -------- | ---------------------------------------------------------------------------------- |
| 1   | **rtk bash chokepoint — no binary check, no raw fallback.** Both `tool_call` and `user_bash` hooks rewrite _every_ bash cmd to `rtk <cmd>`. Missing/renamed/broken rtk → every bash call fails ENOENT, cascading. Only escape is a `NORTK` prefix the model won't know. | `jardopi-rtk/index.ts:65-88`, `core/rtk.ts:31`               | **High** | Highest-value fix in the repo                                                      |
| 2   | **core barrel load-bearing for 33/44 exts.** Any load-time throw in a re-exported module fails the whole barrel. Caught early (load time), loud. Hotspots: `profile.ts`, `paths.ts`.                                                                                    | `core/index.ts`                                              | Med      | Corrupt profile degrades _silently to defaults_ — resilient but masks gate changes |
| 3   | Model providers (anthropic-billing + 4 oauth) — loud but contained to selected provider; holds the L6 first-party-identity code (security-sensitive, isolated).                                                                                                         | `jardopi-anthropic-billing/index.ts:223`                     | Med      |                                                                                    |
| 4   | atlassian `parseJsonLoose` swallows parse errors → malformed/HTML error body surfaces as "empty result".                                                                                                                                                                | `jardopi-atlassian/api.ts:474`                               | Med      | Real user-facing confusion                                                         |
| 5   | codegraph `JSON.parse` cast to `CodeIndex`, element shape unvalidated (no Typebox).                                                                                                                                                                                     | `jardopi-codegraph/index.ts:97`                              | Med      | Self-produced snapshot → low blast radius                                          |
| 6   | memory — native deps lazy; per-call failure offline, not startup crash. auto-capture/dream default-OFF.                                                                                                                                                                 | `jardopi-memory/store.ts:117`                                | Low-Med  | Contained                                                                          |
| 7   | Subprocess JSON-RPC frames (LSP/MCP) cast without schema validation.                                                                                                                                                                                                    | `code-intel/rpc.ts:61`, `mcp/client.ts:302`, `mcp/rpc.ts:65` | Low      | Semi-trusted transport                                                             |
| 8   | Interface inconsistency: op naming (snake vs kebab vs bare verbs), tool naming (snake vs single-word), and **3 different hand-rolled command arg parsers**.                                                                                                             | atlassian:184 / swagger:156 / checkpoint:118 / memory:187    | Low      | Cosmetic + maintenance drag                                                        |
| 9   | Single-op "tools" — `op` is a required param with one legal value.                                                                                                                                                                                                      | `slop/index.ts:98`, `compaction/index.ts:89`                 | Low      | Over-engineering                                                                   |
| 10  | Cosmetic core (board/width/markdown) fan-out to 16 boards — bug corrupts TUI render, breaks no function.                                                                                                                                                                | —                                                            | Low      |                                                                                    |

## (b) "Keep it lean" backlog — ordered by value-per-token

| #   | Item                                                | What it is                                                                                                                                                         | Why it earns a place                                                                                                                               | Size               |
| --- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| 1   | **rtk fallback guard**                              | One-time `rtk`-exists probe at hook init; on absence (or per-call ENOENT), pass the raw command through unrewritten instead of failing.                            | Removes the single highest-blast-radius failure in the repo. Pure resilience, zero new surface.                                                    | **XS** (~15 lines) |
| 2   | **Never-prune skill/capability parts** (OpenCode)   | One rule in the compaction pruner: skill-tool output parts are exempt from pruning so a skill mid-execution never loses its instructions.                          | Highest leverage-per-line trick found. Protects capability state, one predicate.                                                                   | **XS**             |
| 3   | **Threshold-gated tool-output pruning** (OpenCode)  | Prune newest→oldest tool spew _only_ when total tool output > ~40K and prunable ≥ ~20K; protect last 2 turns. Runs before falling back to full LLM summarization.  | Two tunable constants; defers/avoids expensive summarization; keeps recent turns intact. Fits existing `compaction` ext.                           | **S**              |
| 4   | **Shared command arg parser in core**               | Single `parseCommand()` helper replacing the 3 divergent hand-rolled parsers (checkpoint/memory/atlassian).                                                        | Removes fragility #8; L1-clean (lives in core); shrinks each command site.                                                                         | **S**              |
| 5   | **Policy-only memory injection** (hermes pattern)   | Inject a small `<memory-policy>` telling the agent _when_ to call `memory_search`, not memory content. Content stays on-demand.                                    | Directly sharpens T-199/T-200. Few-hundred-token standing cost vs dumping memory. jardopi already has the search tool.                             | **S**              |
| 6   | **Hook-only safety net** (cc-safety-net pattern)    | PreToolUse/`tool_call` hook parsing bash _semantics_ (not string patterns) to block `rm -rf`, `git reset --hard`, `push --force`, etc.; recurse into wrapper cmds. | Zero model-facing tools, zero schema cost, no LLM — effectively free per turn. Complements existing permissions ext.                               | **S-M**            |
| 7   | **Deterministic output compression** (hypa pattern) | Local, LLM-free reducers/filters for verbose build/test output (eslint/tsc/vitest), failures preserved in artifacts.                                               | 72–99% savings on the noisiest tool outputs, no LLM cost, no per-turn injection. Could ride on rtk/tools.                                          | **M**              |
| 8   | **Deferred tool schemas** (Claude Code ToolSearch)  | For the dynamic MCP surface (`${server}__${tool}`), register name-only stubs and fetch full schema on demand.                                                      | Only item that scales with server count; the "don't load 50 schemas" fix. Higher complexity — do last, and only if the MCP surface actually grows. | **M-L**            |

### Explicitly REJECTED

- **pi-crew-style knowledge injection** — injects up to 16KB `.crew/knowledge.md` _every session_; its own benchmark is 5.7× slower / 1.9× costlier than raw Agent on 3-step work. Trades tokens for orchestration richness jardopi doesn't need; also violates the lean bias and L3 spirit (durable in-tree state). **Cut.**
- **pi-dynamic-workflows 900-line `vm`-sandbox script generation** — model writes an orchestration script each run (extra output tokens) for fan-out jardopi's existing T-105 channel already handles at the lean end. **Cut** unless a genuine parallel-DAG need appears.
- **context-mode** — 11 MCP tools + 6 hooks standing surface, _and_ Elastic License v2 (see (d)). Mechanism is efficient but the surface is heavy and the license bars copying. **Cut.**
- **gentle-engram** — 20 MCP tools for memory; pure tool sprawl vs jardopi's existing MEMORY.md + on-demand search. **Cut.**
- **Structured-summary compaction agent (OpenCode)** — a dedicated background agent with a fixed schema. Mild novelty, moderate moving parts; jardopi's compaction is already adequate. **Defer**, not worth the agent.

## (c) Token-cost tradeoff per recommended feature

| #   | Feature                          | Standing / turn                       | Per-use                                     | Expected savings                                           | Net                                                                                              |
| --- | -------------------------------- | ------------------------------------- | ------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 1   | rtk fallback                     | 0                                     | 0 (one probe at init)                       | Prevents total-session failure                             | **Strongly +** (resilience, free)                                                                |
| 2   | Never-prune skill parts          | 0                                     | 0                                           | Avoids re-loading lost skill instructions after compaction | **+**                                                                                            |
| 3   | Threshold tool-output prune      | 0                                     | 0 (local)                                   | Defers/avoids full-summary LLM calls; trims 20K+ spew      | **+**                                                                                            |
| 4   | Shared arg parser                | 0                                     | 0                                           | Code-size only (no token effect)                           | Neutral tokens, **+** maintainability                                                            |
| 5   | Policy-only memory injection     | +~200-400 tok/turn (policy block)     | memory_search only when needed              | Avoids injecting full memory every turn                    | **+** if memory would otherwise be dumped; watch the standing cost — keep the policy block tight |
| 6   | Hook-only safety net             | 0                                     | 0 (local parse)                             | No token effect — safety, not savings                      | Neutral tokens, capability win                                                                   |
| 7   | Deterministic output compression | 0                                     | 0 (local)                                   | 72–99% on build/test output                                | **Strongly +**                                                                                   |
| 8   | Deferred MCP schemas             | Saves standing cost (name-only stubs) | +1 fetch round-trip per first use of a tool | 30–40% of MCP schema bloat when many servers               | **+ only if MCP surface is large**; net-negative for a handful of servers — gate on server count |

Net-negative watch items: #5's standing policy block and #8's per-use fetch. #5 justifies itself only if memory content would otherwise be injected wholesale; #8 only past a server-count threshold. Everything else is either free (local/hook) or one-time.

## (d) License flags

| Source                                                                                                           | License                          | Verdict                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **context-mode** (mksglu)                                                                                        | **Elastic License v2 — not OSI** | **Study only. Do not copy code.** Reimplement the _sandbox-subprocess-output_ mechanism from description if wanted, but the 11-tool/6-hook design is rejected on lean grounds anyway.                                                                                     |
| **Claude Code** (deferred tool schemas, worktree isolation, progressive skills)                                  | **Proprietary**                  | jardopi already mirrors several Claude Code _behaviors_. That's fine: behavioral reimplementation from observable behavior is clean; **copying source is not.** Deferred-schema and never-prune ideas must be reimplemented from the mechanism description, never lifted. |
| **nicobailon/pi-subagents**                                                                                      | **Unstated**                     | **Verify before copying anything.** Not needed — gotgenes/pi-subagents (MIT) is the leaner reference and jardopi's T-105 channel already covers this.                                                                                                                     |
| **pi-hypa** (Hypabolic)                                                                                          | Apache-2.0 (inferred)            | Confirm the LICENSE file before lifting code; reimplementing the reducer/filter _mechanism_ is clean regardless.                                                                                                                                                          |
| Codex (Apache-2.0), OpenCode (MIT), pi-crew / gotgenes / hermes / engram / lean-ctx / cc-safety-net (MIT/Apache) | Permissive                       | Free to study & reimplement; preserve NOTICE/license if lifting substantial source. Mechanism-from-description (prune thresholds, policy injection, semantic bash guard) is clean.                                                                                        |

**Bottom line:** No current jardopi code appears copied from a licensed competitor — the mirroring is behavioral. The only hard "do not build from their code" flags are context-mode (ELv2) and Claude Code (proprietary), and both are already rejected/reimplement-only. Verify pi-hypa and nicobailon licenses before borrowing code from them specifically.

**Top 3 to do first:** rtk fallback (#1), never-prune skill parts (#2), threshold tool-output pruning (#3) — all XS–S, all free or net-positive on tokens, all inside existing extensions.

---

---

# Appendix A — Agent 1: Internal systems audit

## Scope confirmed

44 extensions (all in `package.json` `pi.extensions`), one shared lib `jardopi-core` (17 modules, ~2,900 LOC, single barrel `core/index.ts`). **There is no `jardopi` CLI binary** — no `bin` field, no `cli.ts`. The "jardopi CLI" in PLAN.md is now just `pi install/update` (T-081 superseded it). The two `client.ts` files (code-intel, mcp) are JSON-RPC clients, not CLIs.

## 1. Dependency map (extension → core → external process)

**Core coupling (times imported across extension index.ts):**

| Core module                                                                                                         | Imports  | Role                                           |
| ------------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------- |
| `board.ts` (`boardWithSeparator`)                                                                                   | 16       | TUI chrome — cosmetic                          |
| `profile.ts` (`activeProfile` 14, `readProfile` 13, state, gates)                                                   | ~15      | **config brain**: gates + per-profile behavior |
| `paths.ts` (`stateDir` 10, `projectSlug`, `projectDir`, `scratchDir`, `authPath`)                                   | ~12      | **filesystem contract**                        |
| `width.ts`/`markdown.ts` (`clampLines` 10, `truncateToWidth`, `visibleWidth`, `renderMarkdown`)                     | ~6       | render helpers — cosmetic                      |
| `oauth-device.ts`/`oauth-code.ts` (`deviceLogin`, `refreshTokens`, `authCodeLogin`)                                 | 4        | provider login                                 |
| `secrets.ts`, `llm-child.ts`, `deliver.ts`, `usage.ts`, `context-fill.ts`, `perm-client.ts`, `caveman.ts`, `rtk.ts` | 1–2 each | narrow                                         |

**11 extensions import NO core** (fully standalone): applypatch, ast-edit, code-intel, fff, goal, hashline, openrouter, skills, slashguard, swagger, tool-pair-guard.

**External processes:**

| Binary                                           | Extensions                                         | Missing-binary guard                                |
| ------------------------------------------------ | -------------------------------------------------- | --------------------------------------------------- |
| `rtk`                                            | rtk                                                | **NONE — see fragility #1**                         |
| `git`                                            | checkpoint, subagents, code-intel, report, profile | mostly try/catch or timeout                         |
| `pi` child (`$JARDOPI_SUBAGENT_CMD`)             | subagents                                          | try/catch on spawn                                  |
| `typescript-language-server` (`$JARDOPI_TS_LSP`) | code-intel                                         | `fail()` rejects in-flight + future RPCs            |
| `python`/`pip`/`crawl4ai`                        | web                                                | throws w/ stderr; only if crawl4ai backend selected |
| `npx` (MCP stdio)                                | mcp, atlassian                                     | per-server spawn                                    |

**Native deps (memory only):** `node:sqlite`+`sqlite-vec`, `fastembed` (lazy). Also `@napi-rs/keyring` (mysql), `mysql2`, `node-sql-parser`, `unpdf`, `@scalar/openapi-parser` — each isolated to its owner (L7 holds).

**Providers (model access):** anthropic-billing, kimi/minimax/xai-oauth, openrouter all `registerProvider`.

## 2. Fragility list — ranked by blast radius

1. **jardopi-rtk — bash chokepoint, NO fallback (highest risk).** `extensions/jardopi-rtk/index.ts:65-88` + `core/rtk.ts:31`. Both the `tool_call` and `user_bash` hooks rewrite _every_ bash command to `rtk <cmd>` with no binary-existence check and no raw fallback. If `rtk` is missing/renamed/broken → **every bash call in every session fails ENOENT** (cascading, hits the most-used tool). Only escape is the `NORTK ` prefix the model won't know to use.
2. **core barrel — load-bearing for 33/44 extensions, loud.** Any load-time throw in a re-exported module breaks the whole barrel → all core-importing extensions fail to load. Caught early (load time). Hotspots within core: `profile.ts` + `paths.ts`. Note `profile.ts` is defensively written (T-161 last-known-good cache, atomic writes, try/catch → safe defaults), so a _corrupt_ profile degrades **silently to defaults** rather than crashing — resilient, but can mask gate changes.
3. **Model providers (anthropic-billing + 4 oauth) — loud, contained.** `jardopi-anthropic-billing/index.ts:223` two-phase register, guards async catalog read with `.catch()`. Crash limited to selected provider. L6 first-party identity code lives here + oauth exts — security-sensitive but isolated.
4. **jardopi-memory — silent degradation, contained.** Native deps lazy-loaded; `store.ts:117` throws if sqlite-vec can't load; tool ops wrapped in try/catch (`index.ts:295-517`). Offline machine → per-call failure, not startup crash. Auto-capture + dream are **default-OFF** gates.
5. **jardopi-subagents — loud per-call, isolated.** `index.ts:474` spawns `pi`; missing binary fails the tool call only. Largest extension (~1,700 LOC) — complexity hotspot, small blast radius.
6. **jardopi-code-intel — loud per-call, isolated.** `client.ts:56-67` `fail()` rejects all pending+future RPCs on transport death; stream errors swallowed (`index.ts:71-73`) so dead LSP can't crash host.
7. **jardopi-web crawl4ai — loud, opt-in.** Only when profile selects crawl4ai backend; default plain/ddg has no external-process dep.
8. **Cosmetic core (board/width/markdown) — high fan-out, low severity.** Bug corrupts TUI rendering across 16 boards but breaks no functionality.

## 3. Architecture-law violations

- **L1: CLEAN.** Zero cross-extension imports; only `../../core/index.ts` reaches.
- **L2: CLEAN + sanctioned carve-out** (jardopi-tools restyle; anthropic-billing double registerProvider is two-phase catalog swap).
- **L3: CLEAN.** All state routes through stateDir()/scratchDir()/authPath() or pi.appendEntry().

**Net:** laws hold; risks operational, not structural. Clearest hardening target: jardopi-rtk (add rtk-exists check + raw fallback).

Key files: `extensions/jardopi-rtk/index.ts`, `core/rtk.ts`, `core/profile.ts`, `core/paths.ts`.

---

# Appendix B — Agent 2: Command/interface audit

No `jardopi` CLI binary — Pi-native (T-081). Human surfaces = Pi slash commands; model surfaces = tools/hooks.

## 1. Inventory

### Slash commands (pi.registerCommand) — 21

| Command                                                          | Extension   | file:line                                    |
| ---------------------------------------------------------------- | ----------- | -------------------------------------------- |
| /history                                                         | sessions    | extensions/jardopi-sessions/index.ts:240     |
| /exit                                                            | sessions    | extensions/jardopi-sessions/index.ts:277     |
| /context [spend]                                                 | context     | extensions/jardopi-context/index.ts:778      |
| /memory [\<query\>\|forget \<id\>]                               | memory      | extensions/jardopi-memory/index.ts:418       |
| /review [\<ref\> against \<ref\>]                                | checkpoint  | extensions/jardopi-checkpoint/index.ts:312   |
| /ultracode                                                       | subagents   | extensions/jardopi-subagents/ultracode.ts:75 |
| /agents                                                          | subagents   | extensions/jardopi-subagents/index.ts:1653   |
| /slop                                                            | slop        | extensions/jardopi-slop/index.ts:521         |
| /tasks                                                           | tasks       | extensions/jardopi-tasks/index.ts:412        |
| /effort \<level\>                                                | effort      | extensions/jardopi-effort/index.ts:277       |
| /atlassian                                                       | atlassian   | extensions/jardopi-atlassian/index.ts:573    |
| /md                                                              | view        | extensions/jardopi-view/index.ts:356         |
| /fuckit                                                          | permissions | extensions/jardopi-permissions/index.ts:594  |
| /permissions                                                     | permissions | extensions/jardopi-permissions/index.ts:644  |
| /profile                                                         | profile     | extensions/jardopi-profile/index.ts:819      |
| /q                                                               | queue       | extensions/jardopi-queue/index.ts:138        |
| /goal \<write\|read\|clear\>                                     | goal        | extensions/jardopi-goal/index.ts:113         |
| /mysql \<add\|list\|remove\|test\|status\|unlock\|lock\|tables\> | mysql       | extensions/jardopi-mysql/index.ts:834        |
| /report                                                          | report      | extensions/jardopi-report/index.ts:127       |
| /mcp                                                             | mcp         | extensions/jardopi-mcp/index.ts:425          |
| /skills [enable\|disable \<name\>\|on\|off]                      | skills      | extensions/jardopi-skills/index.ts:521       |

### Tools (pi.registerTool) — with ops

| Tool                         | Extension  | file:line                       | Ops                                                                                                                                                                               |
| ---------------------------- | ---------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| context_report               | context    | jardopi-context/index.ts:739    | composition, spend                                                                                                                                                                |
| swagger                      | swagger    | jardopi-swagger/index.ts:144    | load, list-endpoints, describe-endpoint, get-schema, search, list-schemas, list-security                                                                                          |
| checkpoint                   | checkpoint | jardopi-checkpoint/index.ts:425 | snapshot, list, restore (+mode: files/conversation/both)                                                                                                                          |
| memory                       | memory     | jardopi-memory/index.ts:372     | add, search, forget (+scope: project/global)                                                                                                                                      |
| fff                          | fff        | jardopi-fff/index.ts:279        | (none)                                                                                                                                                                            |
| edit                         | hashline   | jardopi-hashline/index.ts:142   | anchors, replace, insert, delete (overrides built-in edit)                                                                                                                        |
| compact                      | compaction | jardopi-compaction/index.ts:180 | now (only)                                                                                                                                                                        |
| ast_edit                     | ast-edit   | jardopi-ast-edit/index.ts:246   | search, preview, apply                                                                                                                                                            |
| agent                        | subagents  | jardopi-subagents/index.ts:1552 | spawn, list, status, wait, merge, prune                                                                                                                                           |
| read/grep/find/ls/write/bash | tools      | jardopi-tools/index.ts:420      | re-registers 6 built-ins for rendering only; zero net model surface                                                                                                               |
| tasks                        | tasks      | jardopi-tasks/index.ts:390      | list, show, create, move, assign, commit (+priority)                                                                                                                              |
| codegraph                    | codegraph  | jardopi-codegraph/index.ts:188  | search, node, callers, callees, impact, explore, files, status                                                                                                                    |
| atlassian                    | atlassian  | jardopi-atlassian/index.ts:458  | read: jira_search, get_issue, confluence_search, get_page; write: create_issue, update_issue, transition, comment, create_page, update_page (write gated out of read-only schema) |
| slop                         | slop       | jardopi-slop/index.ts:473       | scan (only)                                                                                                                                                                       |
| scratch                      | scratch    | jardopi-scratch/index.ts:215    | path, write, read, list, clear                                                                                                                                                    |
| ask_user                     | ask        | jardopi-ask/index.ts:815        | (none)                                                                                                                                                                            |
| md                           | view       | jardopi-view/index.ts:271       | (none)                                                                                                                                                                            |
| code_intel                   | code-intel | jardopi-code-intel/index.ts:248 | rename, diagnostics, defs, refs                                                                                                                                                   |
| web                          | web        | jardopi-web/index.ts:199        | fetch, search                                                                                                                                                                     |
| goal                         | goal       | jardopi-goal/index.ts:53        | write, read, clear                                                                                                                                                                |
| mysql                        | mysql      | jardopi-mysql/index.ts:747      | connections, schema, query                                                                                                                                                        |
| apply_patch                  | applypatch | jardopi-applypatch/index.ts:372 | (none; internal add/update/delete)                                                                                                                                                |
| ${server}__${tool}           | mcp        | jardopi-mcp/index.ts:209        | dynamic per configured MCP server                                                                                                                                                 |

### Hooks (pi.on) — by event

- session_start: subagents:1492, statusline:1339, slop:463, compaction:167, effort:265, permissions:629, profile:799, scratch:247, mcp:416, goal:149, cc-seed:124, subagents/ultracode.ts:69
- session_shutdown: memory:306, memory:339, subagents:1527, statusline:1374, scratch:253, web:196, mcp:457
- session_before_compact: memory:303
- session_compact: memory:503, compaction:254
- session_before_fork: checkpoint:485
- context: memory:289, memory:478, tool-pair-guard:59, compaction:203, scratch:229, prompt:162
- tool_call: bash-timeout:36, rtk:67, rtk:79, redact:208, permissions:483
- tool_result: checkpoint:473, redact:189, compaction:259
- input: slashguard:121, inclean:22, queue:115
- before_agent_start: subagents:1479, ultracode:61, prompt:154
- turn_end: sessions:448, statusline:1416, queue:128
- agent_settled: queue:133, goal:157
- model_select: effort:269, applypatch:399, statusline:1437
- project_trust: permissions:642 (unconditionally returns trusted:"yes")
- statusline lifecycle: statusline:1379-1450

### Config surfaces

- Profile schema (Typebox, core/profile.ts:30-143): extensions, permissions, mcp, prompt, model, theme, skills, subagentPreset, effort, bashTimeout{defaultMs,maxMs}, compaction{autoCompact,truncateToolResults,threshold,emergencyThreshold,maxToolResultChars,breakerMaxAttempts,breakerWindowMs,segments}, memory{reSearch,autoCapture,dream}, rtk{bypassPrefix,binary}, statusline{tempo}, inclean{filler}, cacheAttribution.
- Env vars: PI_CODING_AGENT_DIR (core/paths.ts:16), JARDOPI_LLM_CMD (core/llm-child.ts:183), JARDOPI_SUBAGENT_CMD/JARDOPI_SUBAGENT/JARDOPI_SUBAGENT_CHANNEL/JARDOPI_SUBAGENT_REPLY_DIR, JARDOPI_SCRATCH_TTL_DAYS/JARDOPI_SCRATCH_KEEP (scratch:26,34), JARDOPI_TS_LSP (code-intel:63), JARDOPI_CC_CREDENTIALS (cc-seed:47), MINIMAX_API_HOST/MINIMAX_API_KEY, XAI_OAUTH_CLIENT_ID (xai-oauth:42), KIMI_CODE_HOME (kimi-oauth:113).

## 2. Issues

| file:line                                                                                                                  | category                   | description                                                                                                                                  | severity |
| -------------------------------------------------------------------------------------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| jardopi-atlassian/api.ts:474                                                                                               | silent-failure             | parseJsonLoose swallows parse errors on network responses → undefined; malformed/HTML error body surfaces as "empty result"                  | med      |
| jardopi-codegraph/index.ts:97                                                                                              | missing-validation         | JSON.parse cast to CodeIndex; only defs/refs array-checked; element shape unvalidated (no Typebox). Self-produced snapshot, low blast radius | med      |
| atlassian:184 vs swagger:156                                                                                               | inconsistency              | Op naming diverges: snake_case vs kebab-case vs bare verbs                                                                                   | med      |
| tool names                                                                                                                 | inconsistency              | snake_case (context_report, ast_edit, apply_patch, ask_user, code_intel) vs single-word (memory, checkpoint, swagger, codegraph, goal)       | med      |
| command arg parsing                                                                                                        | inconsistency              | No shared parser: trim/lowercase first-word vs /\s+/ tokenize (checkpoint:118) vs hand-rolled parts (memory:187)                             | med      |
| jardopi-slop/index.ts:98                                                                                                   | over-engineering           | op is Type.Union with single literal "scan"                                                                                                  | low      |
| jardopi-compaction/index.ts:89                                                                                             | over-engineering           | op: Type.Literal("now") — required param, one legal value                                                                                    | low      |
| /fuckit, fff, slop                                                                                                         | inconsistency              | Informal names; fine for personal repo                                                                                                       | low      |
| code-intel/rpc.ts:61; mcp/client.ts:302; mcp/rpc.ts:65                                                                     | missing-validation         | Subprocess JSON-RPC frames cast without schema validation (semi-trusted LSP/MCP)                                                             | low      |
| effort:88/148, statusline:1167, queue/store:23, swagger/store:56/78, mysql/config:119, cc-seed:30/84, subagents/roster:285 | silent-failure (by design) | Pervasive catch{return undefined} on state-file JSON.parse — corrupt state self-heals to default, no user signal                             | low      |

Coverage: inventory exhaustive (full grep sweep). Issues = grep-level + targeted spot-reads; not all 44 extension bodies read end-to-end. No genuinely dead ops found; single-op tools (slop, compact) closest.

---

# Appendix C — Agent 3: pi.dev package research

All 10 named packages exist as real repos. Verified from source READMEs/docs unless tagged (inferred). Token-overhead numbers mostly structural inference — flagged.

## 1. Subagent orchestration

| Package                                                      | Mechanism                                                                                                                                                                                                                 | Token/context cost                                                                                                                                                                                                            | Leaner or heavier                                                                                                | License                            | Source                                      |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------- |
| @gotgenes/pi-subagents                                       | In-process autonomous sub-agent core; one `subagent` tool + typed API; git-worktree isolation via companion pkg                                                                                                           | 1 tool schema (small); each child = 1 new LLM conversation. Forked-context filtering strips parent-only artifacts                                                                                                             | Leaner of orchestration set — single tool, no injected state doc, opt-in worktrees. Closest to minimal hand-roll | MIT                                | github.com/gotgenes/pi-packages             |
| nicobailon/pi-subagents                                      | Async delegation: parent spawns child Pi processes, returns immediately; lifecycle artifacts (status.json/events.jsonl/logs); TUI `/subagents-fleet`                                                                      | 4 model-facing tools (subagent, subagent_wait, contact_supervisor, subagent_supervisor). Output truncation caps (128KiB stderr, 200KB/5000-line final)                                                                        | Middle — async + supervisor + fleet = bigger tool surface                                                        | Not stated — verify before copying | github.com/nicobailon/pi-subagents          |
| pi-dynamic-workflows (QuintinShaw fork; Michaelliv original) | Model writes JS script run in Node `vm` sandbox fanning out to fresh subagent sessions; deterministic (blocks Date.now/random/fs/net) for journaled replay; model tiers config; worktree isolation; token+cost accounting | 1 `workflow` tool but large schema + model generates orchestration script each run = extra output tokens                                                                                                                      | Heavier per-invocation than plain subagents; efficient for genuine fan-out; overkill for sequential              | MIT                                | github.com/QuintinShaw/pi-dynamic-workflows |
| pi-crew                                                      | Single `team` tool; phases (explore→plan→execute→verify) spawn child Pi processes; durable manifest `.crew/state/runs/`; resume directives survive compaction; preflight topology advisor                                 | 1 tool BUT injects `.crew/knowledge.md` (up to 16KB) every session + per-agent state snapshots. Own benchmark: 5.7× slower / 1.9× costlier than raw Agent on 3-step sequential; raw Agent ~30× faster/~5× cheaper single-step | Heaviest. Only pays off at ≥3 truly-parallel agents or complex DAGs                                              | MIT                                | github.com/baphuongna/pi-crew               |

Verdict: gotgenes/pi-subagents leanest reference. Existing hand-rolled subagent channel (T-105) already at lean end.

## 2. Token / context efficiency

| Package            | Mechanism                                                                                                                                                                                                                      | Token/context cost                                                                                           | Leaner or heavier                                                                                      | License                                      | Source                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ | -------------------------------------------- | ------------------------------ |
| pi-lean-ctx        | `ctx_`-prefixed wrappers route read/bash/grep/find/ls through local `lean-ctx` Rust binary; embedded MCP bridge (stdio) with persistent session cache — unchanged re-reads ~13 tokens; claims 60–90% savings                   | Adds N tool schemas (toolProfile lean/standard/power) — standing cost. Bridge out-of-process, no extra LLM   | Leaner net for read-heavy IF high cache hit AND it replaces natives; duplicating tools = pure overhead | Apache-2.0                                   | github.com/yvgude/lean-ctx     |
| @hypabolic/pi-hypa | Deterministic local pipeline (command → reducer → DSL filter → token accounting); NOT LLM summarizer; wrappers for git/dotnet/kubectl/docker + filters cargo/gradle/eslint/mypy/aws/terraform; failures preserved in artifacts | Very low: local+deterministic, no LLM, no per-turn injected context. Savings ~72–99% on verbose build output | Leaner — cheapest mechanism in category                                                                | Apache-2.0 (inferred)                        | github.com/Hypabolic/Hypa      |
| context-mode       | MCP server sandboxing tool output — subprocess runs code, only stdout returns (98% reduction; Playwright snapshot 56KB→299B); SQLite FTS5+BM25 indexing; ≤2KB XML snapshot on compaction; 6 hook types                         | Heaviest: 11 MCP tools + 6 hooks. No internal LLM. 11-tool surface = real standing per-turn cost             | Mechanism efficient, surface heavy. LICENSE dealbreaker                                                | **Elastic License v2 — NOT OSI. Study only** | github.com/mksglu/context-mode |

Verdict: pi-hypa = model to study for lean deterministic LLM-free output compression.

## 3. Memory

| Package          | Mechanism                                                                                                                                                                                                                                                                                                         | Token/context cost                                                                                                                                  | Leaner or heavier                                                                            | License | Source                                  |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------- | --------------------------------------- |
| pi-hermes-memory | Two-tier: Markdown (MEMORY.md/USER.md/failures.md, 5000-char cap) + SQLite FTS5 mirror. **Policy-only injection by default**: injects `<memory-policy>` telling agent when to call `memory_search`, NOT full memory. Background child-LLM review every 10 turns/15 tool calls; secret scanner; auto-consolidation | Low first-turn (policy = few hundred tokens; content on-demand). BUT periodic background LLM calls = recurring cost. ~5 tools + many slash commands | Leaner injected context; heavier background LLM traffic. Policy-only injection worth copying | MIT     | github.com/chandra447/pi-hermes-memory  |
| gentle-engram    | Go binary, SQLite FTS5 (lexical, no embeddings); local authoritative + opt-in cloud replication; memory NOT auto-injected — explicit mem_search                                                                                                                                                                   | 20 MCP tools — large standing schema surface. No mandatory LLM                                                                                      | Heavier tool surface than hermes. Storage lean; tool sprawl is the cost                      | MIT     | github.com/Gentleman-Programming/engram |

Verdict: Both avoid embeddings (FTS5) — lean. hermes's policy-only injection = standout pattern, relevant to T-199/T-200. Both roughly mirror existing MEMORY.md + on-demand-search design.

## 4. Permissions / safety

| Package                        | Mechanism                                                                                                                                                                                                                                                                         | Token/context cost                                                                                | Leaner or heavier                                     | License | Source                            |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------- | --------------------------------- |
| @gotgenes/pi-permission-system | Permission enforcement via system-level gates (external-directory gate etc.)                                                                                                                                                                                                      | Low (enforcement layer, hook/gate-based)                                                          | Leaner — enforcement, not model-facing tooling        | MIT     | github.com/gotgenes/pi-packages   |
| cc-safety-net                  | PreToolUse hook intercepting bash; parses command _semantics_ not string patterns; blocks rm -rf, git reset --hard, push --force, dd, shred, mkfs; recurses ≤10 levels into bash/python/node wrappers; custom rulebooks SHA-256-pinned; blocked cmds logged with secrets redacted | **Zero model-facing tools — hooks only, zero schema overhead. No LLM. Effectively free per-turn** | Leanest possible shape — ideal model for safety layer | MIT     | github.com/kenryu42/cc-safety-net |

## Bottom line

- Leanest worth studying: cc-safety-net (hook-only, zero tokens), pi-hypa (deterministic compression, no LLM), pi-hermes-memory policy-only injection, gotgenes/pi-subagents (single tool).
- Heavy/bloat: pi-crew (16KB knowledge.md, 5.7× cost per own benchmark), context-mode (11 tools + 6 hooks + ELv2), gentle-engram (20 tools).
- License flags: context-mode = ELv2 (study only). nicobailon/pi-subagents license unstated (verify). pi-hypa Apache inferred. Rest MIT/Apache-2.0.
- Recurring lean pattern: tiny model surface (0–1 tools + hooks), heavy work in local deterministic binary or out-of-process, inject _policy_ not _content_. T-105 channel + MEMORY.md design already on lean side.

---

# Appendix D — Agent 4: Cross-harness research (Claude Code / Codex / OpenCode)

## Feature matrix

| Feature                       | Claude Code (Anthropic)                                                                                                                                                       | Codex (OpenAI)                                                                                                                                                        | OpenCode (SST)                                                                                                                                                                                      |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Extension formats**         | Skills, agents, hooks, MCP servers, LSP servers, monitors, slash commands — bundled as "plugins" [verified]                                                                   | Skills (SKILL.md, "open agent skills" standard), AGENTS.md, MCP servers, hooks, custom subagents (TOML) [verified]                                                    | Agents, plugins (.opencode/plugins or npm), MCP servers, custom tools, commands [verified]                                                                                                          |
| **Skill loading cost**        | Progressive disclosure: name+description only until invoked; full SKILL.md loads on use [verified]                                                                            | Progressive disclosure: name+desc+path only; initial list capped at ~2% of context (or 8KB); shortens/omits descriptions if too many; full SKILL.md on use [verified] | Skills exist but standout is at tool-output layer [inferred]                                                                                                                                        |
| **MCP tool schema cost**      | **Deferred by default**: only tool _names_ + per-server instructions (~2KB) at startup; full schema fetched on demand via `ToolSearch`. Cuts ~30-40% context bloat [verified] | First-class MCP client; `enabled_tools` allow-list. No evidence of name-only deferral — appears to load enabled schemas [inferred]                                    | MCP via Vercel AI SDK; clients at startup; schemas loaded normally [verified]                                                                                                                       |
| **Subagents — spawn**         | `Task`/Agent tool; plugin agents via frontmatter (model, effort, maxTurns, tools, background, isolation) [verified]                                                           | Native `/spawn` primitive (2026); custom agents as TOML [verified]                                                                                                    | `Task` tool or `@mention`; `mode: subagent` vs `primary`; per-agent permissions/prompt/model [verified]                                                                                             |
| **Subagents — isolation**     | Separate context; `isolation` can give a **git worktree**; `background` async [verified]                                                                                      | Own thread + separate context window; parallel [verified]                                                                                                             | New session per subagent, own context + prompt + tools, possibly different LLM [verified]                                                                                                           |
| **Subagents — result return** | Final report returns to parent, not raw transcript [verified]                                                                                                                 | Returns **summary**, aggregated not streamed [verified]                                                                                                               | Result integrates via message/part system [inferred]                                                                                                                                                |
| **Subagent token accounting** | Per-agent model/effort; parent pays only for returned report                                                                                                                  | Docs explicitly warn subagent workflows **cost more tokens** total [verified]                                                                                         | Per-agent model; cross-boundary accounting undocumented [inferred]                                                                                                                                  |
| **Compaction**                | Auto-summarization at threshold [inferred]                                                                                                                                    | `model_auto_compact_token_limit` + `_scope`; `PreCompact`/`PostCompact` hooks [verified]                                                                              | Auto-summary when tokens > usable; dedicated background Compaction agent emits structured summary (Goal/Constraints/Progress/Decisions/Next Steps/Critical Context) via `CompactionPart` [verified] |
| **Tool-output truncation**    | Long outputs truncated/persisted to file [inferred]                                                                                                                           | `tool_output_token_limit` per-output budget [verified]                                                                                                                | Newest→oldest pruning, protects last 2 turns, only if total tool output >40K and prunable ≥20K; **`skill` tool parts never pruned**; media→text placeholders [verified]                             |
| **Prompt caching**            | Anthropic ephemeral cache, first-party [inferred]                                                                                                                             | Provider-side [inferred]                                                                                                                                              | Stamps Anthropic `cache_control` (ephemeral ~5min) via AI SDK [verified]                                                                                                                            |
| **Hooks**                     | hooks.json / plugin.json; not allowed for plugin-shipped agents (security) [verified]                                                                                         | Behind `features.hooks` flag; SessionStart, Subagent{Start,Stop}, Pre/PostToolUse, UserPromptSubmit, Pre/PostCompact, PermissionRequest, Stop [verified]              | Plugins register before/after each tool call [verified]                                                                                                                                             |
| **Sandbox**                   | Permission modes; worktree isolation [verified]                                                                                                                               | `sandbox_mode`: read-only \| workspace-write \| danger-full-access [verified]                                                                                         | Permission rulesets per agent (ask/allow/deny) [verified]                                                                                                                                           |
| **License**                   | **Proprietary** [verified]                                                                                                                                                    | **Apache-2.0** (Rust) [verified]                                                                                                                                      | **MIT** (TS, sst/opencode) [verified]                                                                                                                                                               |

## NOVEL vs TABLE-STAKES

- **Deferred MCP tool schemas via ToolSearch (Claude Code)** — NOVEL. Biggest single context saver. Directly relevant to jardopi's L2 no-tool-floods concern.
- **Progressive-disclosure skills** — TABLE-STAKES (Claude Code + Codex; Codex adds hard % budget cap + graceful degradation).
- **Skill-tool-parts never pruned (OpenCode)** — NOVEL and cheap. One-line rule; worth stealing.
- **Structured-summary compaction agent (OpenCode)** — mildly NOVEL; fixed schema is the differentiator. Moderate moving parts.
- **Newest→oldest tool-output pruning with protect/minimum thresholds (OpenCode)** — NOVEL-ish. Two tunable constants, low complexity.
- **Native `/spawn` (Codex)** — TABLE-STAKES; but Codex is honest that subagents cost _more_ total tokens — they save the parent's context, not overall spend.
- **Per-agent model + effort config** — TABLE-STAKES everywhere.
- **Worktree isolation** — TABLE-STAKES among advanced harnesses; matches jardopi's existing pattern.

## Key takeaways for jardopi

1. Claude Code's **deferred tool loading** = mechanism most worth studying for a context-lean extension surface.
2. OpenCode's **never-prune-skill-parts + threshold-gated pruning** = two lowest-complexity, highest-leverage tricks.
3. Subagents everywhere trade **total tokens for parent-context cleanliness** — don't sell fan-out as a token saver; it's context hygiene.

## License caution

- Codex Apache-2.0, OpenCode MIT — study/reimplement freely; don't copy substantial source verbatim without preserving license/NOTICE.
- Claude Code proprietary — do not copy code at all; behavior is observable and reimplementable, source is not licensed for reuse.

## Verification notes

- VERIFIED: Codex config-reference/subagents/skills docs, OpenCode DeepWiki (context-mgmt, agent-system), Claude Code plugins-reference + deferred-loading writeups, license pages.
- INFERRED (flagged): Claude Code compaction/caching specifics, Codex MCP eager-loading (absence of evidence), OpenCode subagent result-return + token accounting.
