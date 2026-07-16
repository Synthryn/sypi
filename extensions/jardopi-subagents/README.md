# jardopi-subagents

Claude-Code-style background subagents (PLAN ext #22) plus the full T-038 roster system (T-056–T-060). ONE `agent` tool (`op: spawn|list|status`) and a single `/agents` keybind picker (T-086 — the old list-only `/agents` and the standalone `/roster` command are gone; roster editing is folded into the picker's `e` action). Each `spawn` launches the subagent as a background child and tracks it in a manager that drives a **footer pill** via `ctx.ui.setStatus`. By default the child runs **in place** in the repo (most agents don't need isolation); pass `worktree:true` on `op:spawn` to isolate it in a dedicated `git worktree add --detach` for parallel or risky edits you'll merge back (T-121, see below). The pill renders (`(idle) N agents` running, `(needs approval)` needs approval) through the _current_ session ctx, guarded across `/reload`. Agent defs are **Claude-style markdown files** — YAML frontmatter (`name, description, tools, spawns, delegate, model, effort, fallback`) then a body that is the system prompt — parsed by Pi's own `parseFrontmatter` (real YAML, the host's dep; L7-clean). A def's `tools:` is a **real, enforced allow-list**: it is passed to the child as Pi's `pi --tools <name,name>` flag (omit `tools:` = inherit Pi's full toolset), so the child physically cannot call a tool outside its list. Subagent constraints are pure tool/name allow-lists — **there is no `permissions:` field** and agents never reference the profile permission rulesets. The **14-role roster** (general, orchestrator, planner, execution, deep-frontend/backend, reviewer, quick, bulk, codebase-search, repo-analyst, docs-research, debug-oracle, git-glue) ships as bundled `<ext>/agents/*.md` — the **source of truth** (T-080), with least-privilege tools and caveman-compressed role prompts (grounded in first-party Anthropic/OpenAI docs + tintinweb/pi-subagents structure) inherited on top of core `CAVEMAN_ULTRA` (L4). Every parsed def is Typebox-validated; a malformed `.md` is skipped with a startup diagnostic (`ctx.ui.notify`), never a crash. Model aliases Terra/Sol/Luna resolve to OpenAI `gpt-5.6-terra|sol|luna` (via the Codex sub, provider `openai-codex`) and Fable 5 to `claude-fable-5`. At spawn, auth is detected from Pi's `auth.json` (Claude sub = `anthropic`, Codex = `openai-codex`, Grok = `xai` via jardopi-xai-oauth, OpenRouter = api key) and the def's ordered fallback chain is walked under the active preset's routing policy — **personal** = OpenRouter-last (subs before money), **work** (OpenRouter DeepSeek v4 Flash / Pro-for-hard-roles) = OpenRouter-direct; with only a Claude sub the roster collapses to Sonnet 5 / Opus 4.8 / Haiku 4.5 keeping per-agent effort, and "authed but engine unavailable" (GPT-5.6 Luna ChatGPT-OAuth quirk, openai/codex#31967) is a distinct skip reason from not-authed. The **reviewer rule is enforced in code**: cross-vendor always — the def's own configured cross-vendor chain wins first (so the work preset's OpenRouter DeepSeek reviewer or a roster edit is honoured) with the built-in pick (Sol reviews Claude, Sonnet reviews GPT/Grok — chosen against the live session's vendor) as final fallback; never same-vendor (errors instead of collapsing), never `max` effort (clamped to high), and provider-less `.md` reviewer defs never bypass the gate; same-session reuse is impossible by construction (every spawn is a fresh child). Fable 5 (`claude-fable-5`, API-only ~$10/$50 per 1M) is gated behind a one-time `ctx.ui.confirm` at first spawn, persisted per profile. The `/agents` picker's `e` action (formerly `/roster`) opens the hovered agent's editor directly (T-090) — per-agent model (authed providers only) + effort (T-030 level set) + custom models — persisted per profile in `~/.pi/agent/jardopi/subagents.json` (T-031 store pattern, L3); a profile JSON's `subagentPreset` field (set via the `/profile` editor, T-085) overrides the stored preset when it names a known one. Effort levels reuse Pi's thinking-level union (T-030); the resolved model/effort/tools launch the child via Pi's own `--model <provider>/<model> --thinking <effort> --tools <name,name>` argv (model/effort are also exported as `JARDOPI_AGENT_MODEL` / `JARDOPI_AGENT_EFFORT` for env consumers). Every side effect is an injected seam, so the lifecycle + resolution are fully tested without real processes. Core deps: `paths`, `profile`, `caveman`. **v1 scope:** the rolling summary stays a heuristic behind a seam; debug-oracle's two-vendor parallel compare is orchestrated by the caller (spawn twice); automatic runtime detection of the Luna engine quirk is a provided hook (`noteEngineUnavailable`) since child stdio is detached.

## Agent definition files (T-080, roster dir T-106)

An agent is a markdown file with YAML frontmatter and a prompt body. Three scopes merge, **later winning on name collision** (`project > roster > bundled`):

1. **bundled `<ext>/agents/<role>.md`** — the 14 built-in roster roles, bundled inside this extension's own subtree and resolved relative to the extension file (so the source of truth travels with the Pi package per T-081, and never resolves to the user agents dir). This is the seed source, not where you edit day-to-day.
2. **`~/.pi/agent/jardopi/subagents/roster/*.md`** — the **user-editable roster** (`rosterDir()`, T-106, the flagship user-editable-resource case). On every `session_start` the 14 bundled defs are copied here **only if a same-named file isn't already present** — a hand-edited file is never clobbered, byte-for-byte. **To add, remove, or edit a role: just edit/add/delete a `.md` file in this directory.** No code change, no reinstall. Deleting a seeded file and restarting re-seeds it (absent → seeded again — expected). This retired Pi-native `~/.pi/agent/agents/` as the roster's user scope; that dir is no longer read here.
3. **`<cwd>/.pi/agents/*.md`** — project overrides (Pi's native project agents dir). Loaded whenever the dir exists; jardopi does **not** re-prompt for trust here — it relies on T-066 having already trust-gated the project (Pi's own subagent example confirms per-project; jardopi's auto-trust makes a plain load acceptable). jardopi only ever _reads_ this path, never writes it (L3).

Frontmatter fields: `name` (required), `description` (required), `tools` (comma-separated or a YAML list; **enforced** on the child via `pi --tools`; omit = inherit Pi's full toolset, matching Claude Code), `spawns` (comma-separated or a YAML list of agent names this agent may delegate to via the `agent` tool — the second constraint axis, surfaced into the child's prompt; omit = no delegation guidance), `model` (`provider/model`, alias-aware), `effort` (`off`..`max`, the T-030 set), `fallback` (ordered `provider/model[@effort]` list — jardopi's cross-vendor extra; Claude Code has no equivalent). There is deliberately **no `permissions` field**: subagent constraints are pure allow-lists, decoupled from the profile permission rulesets. The model string stays jardopi-compact `provider/model[@effort]`; a bare alias (`Terra`, `Sol`, `Luna`, `Fable 5`) resolves at build time. Example:

```markdown
---
name: reviewer
description: "Cross-vendor review gate — run before merging a diff to catch what the author missed"
tools: read, grep, find
model: anthropic/claude-sonnet-5
effort: high
fallback:
  - openai-codex/gpt-5.6-sol@high
---

Role: reviewer — cross-vendor quality gate. A false approval costs 10-100x a false rejection; you are the gate, not a helpful assistant. Read-only.
MUST: report EVERY issue — uncertain and low-severity included (downstream filter ranks; your job is coverage); verify each claim against the diff; hunt reward-hacking (tests weakened, specs bent, assertions gutted).
NEVER: rubber-stamp; soften a finding to be polite.
Fail: checking only what's present, missing what's absent; approving on the author's word.

Output — emit EXACTLY this skeleton, nothing before or after:
Review: <what was reviewed>
<file>:<line> — <critical|high|medium|low> — <problem> → <fix>
(one line per finding, most severe first; write "no findings" if clean)
VERDICT: approve | needs-work
Severity: critical=data-loss/security/crash · high=wrong behavior · medium=edge-case/maintainability · low=style/nit.
```

Every agent's `description` is a **when-to-use one-liner** (the trigger to pick that agent), so the `/agents` picker and any router read as guidance, not internal jargon.

`model`, `effort`, and `fallback` on a repo role feed the personal preset's `RoleConfig`; the `/agents` `e`-action roster edits then layer per-profile on top, and the reviewer/collapse invariants (roster.ts) still apply to any def named `reviewer` regardless of which scope it came from.

## Usage reporting → parent session (T-067, consumed by the statusline T-068)

Children run under `pi --mode json -p --no-session`, so each child's stdout is a stream of session events (one JSON object per line); the stdin prompt delivery, worktree isolation, `CAVEMAN_ULTRA` prefix, and abort handling are unchanged. The parent parses each assistant `message_end`'s per-message pi-ai `Usage` and reports token usage **only** through session entries (`pi.appendEntry`, the L1 channel — no cross-extension imports). A single module-level `UsageAccountant` aggregates every concurrent child. Two entry shapes form the statusline contract:

- **`jardopi.subagents.usage`** — a live heartbeat, emitted while any child streams and rate-limited to at most once per 2s: `{ active: number, outputTokens: number, tokensLast10s: number, at: number }`. `active` = children currently streaming; `outputTokens` = cumulative output tokens this session; `tokensLast10s` = output tokens in the trailing ~10s window (so `tok/s = tokensLast10s / 10`); `at` = emit-time ms.
- **`jardopi.subagents.complete`** — one per child completion, carrying full totals: `{ agent: string, model: string, input: number, output: number, cacheRead: number, cacheWrite: number, durationMs: number }`.

T-068 reads these off `ctx.sessionManager.getEntries()` to show combined tokens/sec (e.g. `434tok/s(+456)`) and per-agent totals. Both the clock and the append sink are injected, so the window and rate-limit are deterministic under test.

## Worktrees: opt-in isolation, merge/prune, safe cleanup (T-121)

Worktrees are **opt-in per spawn**, not automatic — most agents (reviewers, searchers,
single-task edits) run **in place** in the repo, and only the orchestrator opts a child into
isolation when parallel or risky edits would otherwise collide. `op:spawn` takes `worktree?: boolean`
(default false → `record.worktree` is `repoRoot`, `isolated:false`, no `git worktree add`). With
`worktree:true` the child gets a dedicated `git worktree add --detach` at
`<state>/subagents/<slug>/worktrees/<id>-<random>` — the **random suffix** is the fix for the old
`agent-1`/`agent-2` collisions across sessions (the ordinal id alone repeated).

A worktree'd agent's edits are **not** merged automatically — the orchestrator drives it:

- **`op:merge id`** — folds a **finished** isolated agent's edits into the working tree, then prunes
  its worktree and drops the record. The mechanic is a `git apply` of the worktree's staged diff onto
  `repoRoot`; `git apply` is atomic, so a conflict changes **nothing**, reports back, and **keeps** the
  worktree for you to resolve (never a half-merge). An agent that changed nothing merges as a no-op.
- **`op:prune id`** — discards a finished agent's worktree without merging.
- **cancel** (`/subagents` `x`, or `manager.cancel`) prunes the worktree **immediately** — a cancelled
  agent's edits were abandoned.
- **`session_shutdown`** stops every running child and prunes every isolated worktree, so a session
  exit never orphans a process or leaks a worktree.

The git mechanics (`mergeWorktreeReal` / `pruneWorktreeReal`) are exercised by **real-git** integration
tests (a temp repo + worktree: modified+new files merge in, a diverging main tree stays untouched on
conflict), since the injected fakes can't prove the actual `git apply`. Deferred (from a comparison
against `edxeth/pi-subagents`): process-group teardown (SIGTERM→SIGKILL of the child's whole tree) and
a `parent-close-policy` — noted as follow-ups, not built here.

## Allowlist-only child tools + the delegate gate (T-122/T-128)

A child's tool surface is exactly its def's `tools:` allowlist — `--tools` is **always** passed, so
calling anything not listed is an unknown-tool error surfaced to the model. A def with no `tools:`
gets the read-only default (`read, grep, find, ls`), never Pi's full toolset, and there is **no
denylist** (`--exclude-tools` is gone — one axis). The delegate gate rides the same allowlist: a
subagent can only spawn **further** subagents if its def is `delegate: true` (default false) — the
**orchestrator** is the one roster role granted it (T-127). A non-delegate def that names `agent` in
`tools:` has it stripped (a list emptied by the strip falls back to the default set); `delegate`
permits, `tools` grants. `spawns` (the name-allowlist) then further restricts which agents a
delegate may target. This is a **model-surface control** (what the child's model can call), not a
security boundary: a compromised child extension could still spawn a process directly.

## Child↔parent channel — escalate asks + message the owner (T-105)

A background child has no interactive UI, so historically a blocked permission ask self-denied (T-104: an unmatched ask with zero guard hits auto-allowed, its `tools:` allow-list being the real boundary). T-105 gives the child a **line back to the spawning session**. It reuses the child's existing `--mode json` stdout — the **same stream** usage (T-067) and the tail (T-091) already drain — for the **up** direction: a `jardopi.perm.request` (or general `jardopi.msg`) line. `consumeChildStream` routes any jardopi **control envelope** (`parseChildControl`, Typebox-gated) to the manager first and stops there; every other line still feeds usage/tail unchanged, so ordinary runs are unregressed. For the **down** direction the parent drops a `<id>.json` reply file into a per-child **reply dir** (`mkdtemp` under `~/.pi/agent/jardopi/subagents`, L3) that the child's `jardopi-permissions` gate polls. `child.stdin` is still `end()`'d after the prompt — the reply dir is independent of pi's stdio, so the child never hangs. (An earlier attempt kept stdin open as the reply pipe; `pi --mode json` builds the prompt only after stdin EOF, so that hung the child — hence the file side channel.)

`jardopi-permissions` inside a channelled subagent **escalates** a would-block ask (write / exec / guard hit) instead of self-deciding: `manager.markNeedsApproval` flips the pill to needs-you **status-only** (the child keeps running behind the ask so its reply channel survives), the owner is prompted via `ctx.ui.select` (the reused 4-choice), the decision is written to the reply file, and the child resumes. Pure reads with no guard hit stay cheap (no round trip). The same seam carries general `progress` / `question` / `confirm` messages. **Fail-closed:** a timeout, a malformed reply file, a missing reply dir, or no live owner ctx all deny. The T-104 no-channel fallback stands for any subagent launched without the channel env, and a plain headless `pi -p` is unchanged. Wire types + parse live in `channel.ts` (duplicated by convention on both sides — L1 forbids the cross-import); the round-trip, the timeout, and a real-OS-child reply-file delivery are unit-tested.

## `/ultracode` — session orchestration toggle (T-079)

`/ultracode` is a **session-scoped orchestration mode**: command-only, no keyword detection. `/ultracode` bare-toggles; `/ultracode on|off|status` are explicit; it defaults **OFF** every session and resets to OFF on `session_start`. While ON, a `before_agent_start` handler appends a short orchestration directive to that turn's (chained) system prompt, steering the main model to **decompose substantive requests into independent chunks and fan them out through the `agent` tool** (parallel `op:spawn` for independent work, an implement-then-review chain via a roster reviewer for hard/risky work, consolidated results), staying inline only for trivial turns. It fires per turn, so the injection tracks the live toggle without a `/reload`. This is deliberately **prompt-level orchestration over the existing subagent tool, not a JS workflow runtime** — Pi has no primitive for that (see the "Design Principles" note in Pi's `docs/usage.md`). Every toggle and the session reset write a `jardopi.ultracode` session entry (`{ on: boolean }`) so the T-068 statusline can render an indicator. While ON, the thinking level is also bumped to `xhigh` (Pi clamps to the model's ceiling; non-reasoning models stay `off`) and the prior level is restored when toggled OFF. The thinking-level surface is exercised via an injected `pi` spy in tests since the extension calls `pi.getThinkingLevel()` / `pi.setThinkingLevel()` directly.

## `/agents` — one keybind picker for the whole roster (T-086)

`/agents` is a single `ctx.ui.custom({overlay:false})` picker, anchored in place of the editor like native `/model` (T-089) rather than a centered floating pane (rows = the active roster's agent defs, subtitle = each def's description + resolved model, the currently-active agent marked `*`), replacing both the old list-only `/agents` and the standalone `/roster` command. The picker wraps `@earendil-works/pi-tui`'s `SelectList` in a small `Component` that keeps the list's Enter/Esc/arrows behaviour and intercepts two extra per-row keys; a one-line footer hints the bindings (`enter use · b task · e edit · esc close`):

- **enter = use ("become")** — the main session adopts the hovered agent as its active persona. It writes a `jardopi.subagents.active` session entry (`{ name }`, the statusline contract, T-086) and applies the agent's **model + effort** to the live session via `pi.setModel` / `pi.setThinkingLevel`. The model is resolved through the **same auth-aware path a real spawn uses** (`resolveSpawnDef`: walk primary → fallback by what is authed, collapse onto the Claude sub), so "become" adopts a model that actually runs rather than a hardcoded one `setModel` would reject; a chain that resolves to no authed provider is surfaced, never a silent no-op (T-090). A `before_agent_start` handler appends the agent's system prompt (wrapped in a `<jardopi-active-agent>` block) to each turn's chained system prompt, so the "become" is durable across the session. This applies to **every** agent including the neutral **`general`** default — general still adopts its model + effort, but its persona prompt stays light (injects nothing). `general` is reset on every `session_start` (session-scoped).
- **b = background task** — prompts for a task and spawns the hovered agent as a background worktree child through the **same** resolve → cost-gate → `manager.spawn` path the `agent` tool's `op:spawn` uses.
- **e = edit** — opens the **hovered agent's editor directly** (`editRole`: per-agent model + effort + custom models for that one role), not the full roster list; esc closes. (The full-roster editor with the preset switch remains available programmatically as `editRoster`.)

**Fidelity gap (documented):** Pi exposes no single mid-session "become an agent" call, so the persona is assembled from three real APIs — `pi.setModel` (returns false, reported not thrown, when the provider isn't authed — the persona prompt still applies), `pi.setThinkingLevel`, and the `before_agent_start` system-prompt chain. It deliberately does **not** restrict the main session's tools to the agent's allow-list (that would break interactive work); tool scoping stays a property of _spawned_ children only. Non-interactive contexts (no TUI) print the active agent + the roster table instead of opening the picker. The picker component, row builder, and each action (use / task / edit) are injected/exported so the whole flow is unit-tested without a live terminal (the model/effort application is a `SubagentWiring.applyPersona` seam).

## Live-agent widget (T-091)

Where the footer pill rolls the running count up, a `ctx.ui.setWidget("jardopi.subagents", …, {placement:"belowEditor"})` widget expands it to **one compact row per active agent** — opencode-style, so a glance at the prompt shows what every subagent is doing. Each row is `<glyph> name  status · elapsed  · summary`; only `running` / `needs-approval` agents show (finished ones drop off, matching the pill), capped at five with a `+N more` overflow line. Glyphs are **Nerd Font (nf-fa PUA)** — never emoji/dingbats — a hollow ring (`nf-fa-circle-o`) for running and a triangle (`nf-fa-exclamation-triangle`) for needs-you; colours are maple theme tokens via `theme.fg` (running = `accent` blue, needs-you = `syntaxType` peach, meta/summary = `dim`), so the widget tracks whatever theme is active. The `setWidget` factory receives `(tui, theme)` and reads the live `manager.list()` + `theme` on **every** render, so a refresh is just a `pokeWidget()` — driven on every record change (piggy-backing the pill's `setStatus` write) and a 1s tick **gated on there being an active agent**, so an idle session never re-renders. Every row is width-clamped through core `clampLines`, so a row can never overflow the terminal and crash the TUI. The widget mounts only in a TUI session (`session_start`, `ctx.mode === "tui"`) and its tick is cleared on `session_shutdown`. The pure renderer (`renderWidget` / `formatElapsed` / `hasActive`) lives in `widget.ts` and is unit-tested via a marker `fg` — including an assertion that every non-ASCII glyph sits in the Private Use Area (no dingbats). Core dep: `width` (`clampLines`).

## `/subagents` — live monitor + abort (T-091)

Where `/agents` picks roster **defs**, `/subagents` "goes into" the running **instances**: a `ctx.ui.custom({overlay:false})` overlay (anchored like `/agents`) listing the agents active when it opened, with the hovered agent's **live detail + activity tail** below and `x` to abort a running one. The tail is parsed from the child's own `--mode json` stdout — the **same stream** `usage.ts` already drains for token accounting — so it costs **zero** extra tokens: each `message_end` assistant event carries `content: (TextContent | ThinkingContent | ToolCall)[]` (pi-ai `types.d.ts`), and `extractTailLines` surfaces its tool calls (`<nf-fa chevron> name target`) and text as readable rows, everything Typebox-gated so a malformed or unknown block is skipped, never crashing. `launchChild` feeds those lines through the manager's new `onTail` seam into a capped `record.tail`; `appendTail` deliberately does **not** emit, so a busy child never churns the pill/widget — the overlay instead polls (`tui.requestRender` on a 500ms tick, cleared on `dispose`) so the tail + elapsed stay live. `x` calls `manager.cancel(id)`, which kills the retained child handle; the child then settles as `failed` through the normal exit path (no new status). List membership is a snapshot at open time (finished agents stay listed, showing their final status), while each agent's detail is looked up live. Glyphs are Nerd Font, colours maple tokens via `theme.fg`, every line width-clamped. Non-TUI contexts print the roster text instead. Pure `extractTailLines` / `renderAgentDetail` and the injected-seam `createDrilldown` are unit-tested headless, alongside the manager's `cancel` / `appendTail`. Lives in `drilldown.ts`; core dep: `width` (`clampLines`).
