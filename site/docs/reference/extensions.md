# Extensions Reference

What each extension does, how to configure it, and why it exists. Listed in
load order (alphabetical; `jardopi-sandbox` loads last by design). Every one
imports only `jardopi-core`; most are dependency-free and hold no in-repo
state — runtime state lives in `~/.pi/agent/jardopi/`.

Profile keys are read defensively: an extension whose key isn't set falls
back to a safe default. "None (always-on)" means no user config; "opt-in"
means it does nothing until enabled in the active profile. First-party OAuth
extensions always present as the provider's official client, never as
`jardopi`.

## jardopi-anthropic-billing

**Does:** Replaces Pi's native Claude login with jardopi's own Claude
Pro/Max OAuth flow (browser/paste PKCE), presenting the exact first-party
Claude Code identity so subscription billing works.
**Settings/modes:** `/login` -> "Claude Pro/Max (jardopi)"; profile
`cacheAttribution: true` (off by default, names why the prompt cache broke);
env `JARDOPI_ANTHROPIC_REWRITE_MODE=aggressive|path-safe|technical-safe|off`.
Registers a provider, no tool.
**Why:** Pi's stock Claude login was janky and mis-identified requests; this
drives subscription auth end-to-end and keeps usage on the Claude plan, not
metered API charges.

## jardopi-applypatch

**Does:** Registers an `apply_patch` tool that parses OpenAI/Codex-style
`*** Begin Patch` envelopes (add/update/delete file sections) and applies
them to disk.
**Settings/modes:** Tool `apply_patch`; no config — auto-gated on the active
model (only applies for OpenAI/Codex, else defers to jardopi-hashline
`edit`).
**Why:** OpenAI/Codex models edit more reliably with the freeform patch
envelope than with line-anchored edits.

## jardopi-ask

**Does:** Registers an `ask_user` tool letting the agent ask the user 1-4
structured multiple-choice questions mid-loop, rendered as a themed centered
overlay board in the TUI.
**Settings/modes:** Tool `ask_user` (per-question `multiSelect`, optional
per-option `preview`); no config, no state. Degrades to `ui.select`/
`ui.input` off-TUI, auto-picks the recommended option when headless.
**Why:** Gives Pi a native structured multiple-choice prompt so the agent
surfaces choices instead of guessing.

## jardopi-ast-edit

**Does:** Structural code search-and-rewrite over ast-grep, as one
`ast_edit` tool with a safe preview-then-apply flow.
**Settings/modes:** Tool `ast_edit` with `op: search|preview|apply`;
requires the `sg` binary on `PATH` at runtime (nothing bundled). No profile
config.
**Why:** Enables AST-pattern refactors (not just text edits), with `preview`
always safe and `apply` the explicit second step.

## jardopi-atlassian

**Does:** Exposes Jira + Confluence as one `atlassian` tool over Atlassian's
hosted MCP server, with zero-config OAuth login.
**Settings/modes:** Tool `atlassian` (ops: `jira_search`, `get_issue`,
`create_issue`, `update_issue`, `transition`, `comment`,
`confluence_search`, `get_page`, `create_page`, `update_page`); commands
`/atlassian`, `/atlassian --write` (step-up to write scopes), `/atlassian
logout`; profile `atlassian: { readOnly: true }`; escape-hatch config
`legacy3lo: true`. Read-only by default.
**Why:** Puts Jira/Confluence in the agent's reach without an MCP
subprocess or SDK, minting audience-bound tokens the hosted endpoint
accepts.

## jardopi-authnote

**Does:** At session start, injects a one-line note naming which providers
are actually authed on this machine and warns when an OAuth token is
expired or expiring within 15 min.
**Settings/modes:** None (always-on `session_start` hook); no tool, no
config, no network.
**Why:** Tokens don't sync between machines, so the model would otherwise
dead-route to an unauthed provider or hit a mid-session auth face-plant.

## jardopi-bash-timeout

**Does:** Gives every bash call a default timeout (120s) when none is set
and caps any over-long timeout at a hard max (600s).
**Settings/modes:** None (always-on `tool_call` hook); pure policy, no
tool, no config.
**Why:** Stops a runaway or unbounded command from hanging the session.

## jardopi-cacheaudit

**Does:** Deterministic zero-LLM lint that flags volatile content (dates,
timestamps, UUIDs, emails, non-canonical tool/JSON order) sitting in the
cached prompt prefix.
**Settings/modes:** Command `/cacheaudit` (on-demand full audit); profile
`cacheaudit: { auto: false }` enables a passive once-per-session
HIGH-severity notice. Registers no model-facing tool.
**Why:** A single changed byte in the cached prefix voids every downstream
breakpoint, turning cheap cache-reads into pricier cache-writes and
inflating the bill.

## jardopi-caveman

**Does:** On `message_end`, rewrites the finalized assistant message's
prose into terse "caveman" (drops articles/hedge fillers, tidies
whitespace) before it's persisted, so the shorter text rides in context
next turn.
**Settings/modes:** Profile `caveman.output: true` (off by default); no
command. Removal-only and deterministic — code spans, tool args, thinking,
and identifiers pass through byte-for-byte.
**Why:** Cuts input-token cost on every following turn by shrinking the
model's own output without altering technical content.

## jardopi-cc-seed

**Does:** At session start, offers to seed Pi's `auth.json` anthropic entry
from local Claude Code credentials (`~/.claude/.credentials.json` or macOS
Keychain) so even Pi's one native `/login` can be skipped.
**Settings/modes:** None beyond env `JARDOPI_CC_CREDENTIALS` (test
override); always-on `session_start` hook but asks for UI confirmation,
never seeds silently or overwrites an existing entry.
**Why:** Reuses credentials the user already has locally to remove the
last manual login step.

## jardopi-checkpoint

**Does:** Shadow-repo safety net — commits the working tree into a
separate git repo on every successful write/edit/bash (and turn start), so
the project repo stays clean while you can list and restore snapshots.
**Settings/modes:** Tool `checkpoint` with `op: snapshot|list|restore`
(restore `mode: files|conversation|both`, optional `label` bookmarks);
commands `/undo` (files-only pre-turn revert) and `/review <base> against
<compare>` (read-only PR-view diff fed invisibly to the model).
**Why:** Gives undo/checkpoint/diff-review without ever adding a `.git`,
stash, or history noise to the user's repo.

## jardopi-code-intel

**Does:** LSP intelligence as one `code_intel` tool driving language
servers over JSON-RPC for renames, diagnostics, defs/refs, hover,
code-actions, symbols, and inlay hints.
**Settings/modes:** Tool `code_intel` with `op:
rename|rename-preview|diagnostics|pull-diagnostics|defs|refs|hover|code-actions|symbols|inlay-hints`;
env `JARDOPI_LSP_SERVERS` (JSON registry) plus per-language
`JARDOPI_TS_LSP`/`JARDOPI_PY_LSP`/`JARDOPI_RUST_LSP`/`JARDOPI_GO_LSP`. TS/JS
work out of the box.
**Why:** Brings real language-server semantics (cross-file renames,
quick-fixes) to the agent, degrading to a clear error instead of crashing
when a server is missing.

## jardopi-codegraph

**Does:** Native dependency-free code graph over a heuristic TS/JS index,
as one `codegraph` tool answering structural questions (callers/callees,
impact, dead symbols, repo map).
**Settings/modes:** Tool `codegraph` with `op:
search|node|callers|callees|impact|explore|dead-symbol|repo-map|files|status`;
no profile config (`refresh:true` rebuilds the cached index).
**Why:** Gives structural code navigation and a dead-code signal with no
tree-sitter/ctags binary or runtime parser dependency.

## jardopi-compaction

**Does:** Manages the context window automatically — auto-compacts near
each model's cut point, smart-prunes stale tool output, and lets the model
self-compact at a clean boundary.
**Settings/modes:** `compact` tool (`op: now | request_condensation`);
profile keys `compaction.truncateToolResults`, `compaction.segments`;
per-model cut rules in `~/.pi/agent/jardopi/compaction.json`; ~85%
self-compact nudge.
**Why:** Keeps long sessions alive without clipping in-flight work or
letting stale tool spew crowd out context.

## jardopi-context

**Does:** `/tokens` dashboard showing what's eating context now and what's
saving it over time across five views.
**Settings/modes:** `/tokens` (alias `/context`; fast-paths
`/tokens spend|audit|savings|metered`); `v` cycles views (composition,
spend, audit, savings, metered); `context_report` tool (`op: composition |
spend | audit | savings | metered`).
**Why:** One place to see per-turn/subagent spend, standing MCP token cost,
and per-plugin savings instead of guessing.

## jardopi-debug

**Does:** Agent-driven debugging as one tool over the Debug Adapter
Protocol — set breakpoints, non-stopping logpoints, step, and inspect
variables without editing source.
**Settings/modes:** `debug` tool (`op: launch | attach | break | trace |
step | inspect | eval | terminate`); env `JARDOPI_JS_DEBUG` overrides the
adapter binary (default `js-debug-adapter`).
**Why:** Replaces scattering `console.log` with a real debugger the agent
drives, spawned on demand at zero standing cost.

## jardopi-digest

**Does:** On session start, recaps commits that landed on this box since
your last session here (subject lines, capped) via a one-shot
notification.
**Settings/modes:** None (always-on); state per project/machine in
`~/.pi/agent/jardopi/digest/<slug>/`.
**Why:** In solo multi-machine work HEAD moves while you're away; this
tells you what changed instead of silence.

## jardopi-doctor

**Does:** `/doctor` runs a read-only health check across the failure
classes that otherwise fail silently and prints a severity-ranked report.
**Settings/modes:** `/doctor` command; probes: `auth`, `cheap-query`,
`cheap-failures`, `rtk`, `mcp`, `profiles`, `gate`, `scratch`.
**Why:** Surfaces auth/OAuth expiry, unreachable providers, missing
binaries, and corrupt profiles in one deterministic, zero-token pass.

## jardopi-drift

**Does:** Nudges you back on track — blocks a consequential op to ask a
clarifying question when the agent is about to guess, and warns after too
many reads without an edit.
**Settings/modes:** Hook-only (no tool); profile key `drift`: `classifier`
(false/opt-in), `detour` (true), `detourThreshold` (12), `night`
{start,end}, `rateLimitMs`, `classifierTimeoutMs`.
**Why:** Encodes the ask-never-assume rule as infrastructure without
becoming a token-burning nag.

## jardopi-editor

**Does:** Redraws Pi's prompt input as a rounded box with a prompt prefix
and theme-driven background, subclassing the host's `CustomEditor` so all
real editing/history/wrapping/cursor/autocomplete behavior is reused.
**Settings/modes:** No tool/command; registers automatically at
`session_start` in interactive TUI sessions. Feature-detects both host APIs
it needs and no-ops with one diagnostic if either is missing.
**Why:** Visual chrome only — makes the input box match the rest of the
UI kit's rounded-card look without touching any editing behavior.

## jardopi-effort

**Does:** Manages the active thinking level and re-applies your per-profile
default automatically across restarts, model, and profile changes.
**Settings/modes:** `/effort` (picker) and `/effort <level>` fast-path;
levels `off · minimal · low · medium · high · xhigh · max`; profile
`effort` field as default; state in `~/.pi/agent/jardopi/effort.json`.
**Why:** Keeps your chosen reasoning level sticky per profile instead of
resetting every session.

## jardopi-fff

**Does:** `fff` tool turns a loose fuzzy filename into ranked repo-relative
paths, best match first, walking the tree itself with no external tools.
**Settings/modes:** `fff` tool params `query` (required), `root`
(optional), `limit`; skips `.git`/`node_modules`/`dist`/`build`/`.pi`/dotdirs.
**Why:** Fast native file find without shelling out to `fd`/`fzf`/`rg` or
an MCP server.

## jardopi-goal

**Does:** Pins one persistent goal and re-engages the agent after each turn
until it's cleared — a continuation loop with no todo list.
**Settings/modes:** `goal` tool (`op: write | read | clear`); `/goal`
(show), `/goal <text>` (set + start turn), `/goal clear` or `done` (mark
met); 50-continuation cap.
**Why:** Keeps the agent driving toward one stated objective across
reload/resume without in-repo state.

## jardopi-hashline

**Does:** The one edit tool — content-hash line anchors so edits address
stable 8-hex hashes (or exact text) and stale anchors return nearby
candidates instead of a retry loop.
**Settings/modes:** `edit` tool (`op: replace | insert | delete |
anchors`); `occurrence` disambiguates; stateless, no settings.
**Why:** Kills the blind string-not-found retry loop and returns fresh
anchors so chained edits need no re-read.

## jardopi-inclean

**Does:** Cleans your input before it reaches the model — strips terminal
ANSI escapes and compresses filler words, leaving code blocks verbatim.
**Settings/modes:** No command; profile key `inclean.filler` (on by
default; set `false` to disable); ANSI-strip always on; only interactive
input touched.
**Why:** Removes paste noise and filler cheaply and cache-safely, without
mangling snippets or logs.

## jardopi-jsonheal

**Does:** Repairs malformed tool-argument JSON at the `tool_call` seam so a
weak provider's double-encoded or truncated arguments don't burn a whole
retry turn.
**Settings/modes:** None (always-on hook); schema-guided (only unwraps
slots the tool schema declares structural); fail-open.
**Why:** A truncated structural argument gets healed in place instead of
costing a full retry, while genuine strings stay untouched.

## jardopi-kimi-oauth

**Does:** Adds Kimi subscription OAuth login, re-registering the
`kimi-coding` provider on the OpenAI-compatible endpoint with device-code
auth.
**Settings/modes:** `/login kimi-coding` (RFC-8628 device code); env
`KIMI_API_KEY` (pay-per-token fallback), `KIMI_CODE_HOME`; reuses
`~/.kimi-code/credentials/kimi-code.json` read-only; static 3-model
catalog.
**Why:** Lets you use a Kimi subscription (not just an API key) while
presenting as the official Kimi Code CLI, never `jardopi`.

## jardopi-l6test

**Does:** After a Pi upgrade, silently self-tests that outgoing requests
still present the provider's official first-party client identity and
never leak `jardopi`.
**Settings/modes:** None (always-on) — fires only on a detected
`pi --version` change; no command, no tool.
**Why:** First-party identity is the most security-sensitive design law
and a Pi bump can silently drift the user-agent shaping stale.

## jardopi-loopguard

**Does:** Blocks runaway repeated tool calls and hard-stops the session
when API spend hits a budget cap.
**Settings/modes:** `loopguard.budgetUsd` profile key (off unless set,
read defensively); read/search tools are exempt from the repeat block; no
command, no tool.
**Why:** Catches repetition loops and cost blowouts before they burn the
budget on an unattended run.

## jardopi-mcp

**Does:** Generic MCP client that connects to the active profile's MCP
servers and surfaces their tools into Pi as `<server>__<tool>`.
**Settings/modes:** `/mcp` command (status view); `profile.mcp` in the
profile JSON (per-server `enabled`, `profiles:` allowlist); servers connect
on `session_start`. Oversized results diet to an `unfold` handle; outputs
Typebox-validated (warn-only); tokens audience-bound.
**Why:** Pi has no native MCP support, so this is the one client for
genuinely external MCP servers.

## jardopi-memory

**Does:** Local vector memory — saves, recalls, and auto-injects durable
notes/facts across turns and sessions.
**Settings/modes:** `memory` tool (`op:` add/search/forget/why);
`/memory [query|forget <id>]` command; profile keys `memory.reSearch`,
`memory.autoCapture`, `memory.dream`, `memory.localEmbedder` (all opt-in).
**Why:** Gives the agent a persistent, semantically-searchable memory that
survives compaction and grows/curates itself.

## jardopi-minimax-oauth

**Does:** Adds MiniMax Coding Plan subscription OAuth and re-registers
`minimax` on the OpenAI-compatible endpoint so thinking renders correctly.
**Settings/modes:** `/login minimax`; env `MINIMAX_API_KEY` (fallback),
`MINIMAX_API_HOST` (selects CN region).
**Why:** Pi's native minimax provider is API-key only and leaks
`reasoning_content` into visible output.

## jardopi-mysql

**Does:** Read-only MySQL access for the agent over an explicit,
environment-prefixed connection registry.
**Settings/modes:** `mysql` tool (`op:`
connections/schema/query/explain/explainAnalyze); `/mysql
<add|list|remove|test|status|unlock|lock|tables>`; config
`~/.pi/agent/jardopi/mysql.json` (`costBudgetRows`, `prod.tables`,
`schemas`).
**Why:** Safe agent DB access with a five-layer client-side read-only
gate, since a SELECT-only DB user isn't obtainable.

## jardopi-netpeek

**Does:** Lets the agent read the browser's Network tab directly instead
of pasting cURL commands and response bodies.
**Settings/modes:** `netpeek` tool (`op:` attach/list/get/curl/har);
requires the browser launched with `--remote-debugging-port=9222` (HAR
import is the no-connection fallback); no command.
**Why:** Removes copy-paste of network traffic while scrubbing every
request/response of secrets before it enters model context.

## jardopi-notify

**Does:** Fires a native desktop banner (and optional phone push) when a
long turn finishes.
**Settings/modes:** `notify` profile key — `enabled` (default on),
`minSeconds` (default 30), `ntfy.{enabled,server,topic,token,priority}`
(push default off); no command, no tool.
**Why:** Pings you after you tab away during a build, test sweep, or night
batch.

## jardopi-openrouter

**Does:** Pins a specific upstream provider per OpenRouter model, forcing
routing (e.g. `deepseek/deepseek-v3` -> `deepinfra`).
**Settings/modes:** `/provider` (interactive board) and `/provider <model>
[slug]` (set/clear pin); pins stored in
`~/.pi/agent/jardopi/openrouter/routing.json`; no pins = pure no-op.
**Why:** OpenRouter picks an upstream per request by default; this lets
you force a known-good provider for a given model.

## jardopi-osc

**Does:** Terminal polish via OSC escapes — clickable `file:line` links,
prompt/output marks, and dock/taskbar progress.
**Settings/modes:** `osc` profile key (`hyperlinks`, `marks`, `progress`,
all off by default); `JARDOPI_OSC=off` kill switch; capability-detected
per terminal; no command, no tool.
**Why:** Free terminal-native affordances at near-zero model-token cost,
gated to TUI so headless/subagents are never written to.

## jardopi-permissions

**Does:** Conditional allow/deny/ask gate on every tool call, with
semantic bash-command analysis and a non-negotiable catastrophic-command
floor.
**Settings/modes:** `/permissions` (view/edit rules, `forget` learned
denies), `/fuckit on|off` (session-scoped total bypass), `/permissions
rearm` (clear untrusted-content quarantine); profile keys
`profile.permissions` (ruleset), `approval.posture`
(suggest|copilot|autopilot), `approval.autoApprove` globs.
**Why:** The core safety engine — enforces per-profile rulesets, an
untrusted-content exfil floor, and collapses approval friction without
ever weakening the catastrophic floor.

## jardopi-plan

**Does:** Adds a `/plan` flow — the agent drafts a numbered plan, the
human edits it, and on approval the steps become the task list.
**Settings/modes:** `plan` tool (`op:` draft/approve); `/plan`
(edit/add/delete/approve/clear); profile key `plan.minSteps` (default 3).
**Why:** Pi has no `/plan`; this makes an approved, human-edited plan
literally become the todo list in jardopi-tasks' format.

## jardopi-playbook

**Does:** Injects small static task-specific gotcha snippets into context
when a deterministic path/keyword trigger fires.
**Settings/modes:** `playbook.enabled` profile key (opt-in, default off);
user playbooks in `~/.pi/agent/jardopi/playbooks/`; no command, no tool.
**Why:** Surfaces documented AI-agent failure modes (Docker, git history
rewrite, schema clobbers, secret leaks) right where the model sees the
trigger, zero LLM/embedding.

## jardopi-plumber

**Does:** Ingests a huge JSON/CSV blob (or captured tool response) into an
in-memory SQL table so you query back only the rows you want instead of
dumping 20k lines into context.
**Settings/modes:** `plumber` tool with `op: load` (path/data/format/root
Path/name), `op: schema`, `op: query` (sql). No profile keys.
**Why:** Nested/huge structured data floods context; querying returns just
the result set, saving 60-90% of tokens.

## jardopi-profile

**Does:** Active-context switcher and profile "home base" — one profile
JSON turns on extensions, skills, MCP, subagent preset, model, effort,
permissions, and theme.
**Settings/modes:** `/profile` (bare picker/editor), `/profile <name>`
(fast switch), `/profile preset [lean|full|paranoid]`, `/profile explain
[name]`; editor row `reset to defaults`.
**Why:** Config lives in swappable per-profile files with one lookup for
"why did it do that," instead of a god-extension or scattered flags.

## jardopi-prompt

**Does:** Assembles the system prompt on `before_agent_start` (jardopi base
block, intent gate, forced caveman-ultra, per-model-family preset) and
injects project rules files on `context`.
**Settings/modes:** None (always-on) — no tool, no command; hooks only.
Injects `AGENTS.md`, `CLAUDE.md`, `.cursor/rules`, `.claude/rules`
(nearest-last, deduped).
**Why:** Guarantees every session/subagent starts caveman-ultra with the
intent gate and picks up project rules automatically.

## jardopi-queue

**Does:** A type-while-working queue that captures input mid-stream into
two FIFO lanes — steer/interrupt (lands at next tool boundary) and
follow-up (waits until the run settles).
**Settings/modes:** `/q`, `/q on|off` (default off), `/q clear`, `/q
cancel <n>`; profile key `queue.defaultLane` (`steer`|`followUp`, default
`steer`); inline `>>` forces follow-up, `<<` forces steer.
**Why:** Replaces the host's native queue with fail-closed, two-lane
delivery so typed-ahead input isn't silently dropped or forced to wait.

## jardopi-redact

**Does:** Lets the agent read `.env`/secret files' structure while masking
the actual values before they reach the model, then swaps the real values
back at bash exec time.
**Settings/modes:** None (always-on); optional global allowlist file
`~/.pi/agent/jardopi/redact-allowlist.json` (`{ "values": [...],
"patterns": [...] }`). Hooks `tool_result` + bash exec.
**Why:** Prevents secret leakage to the model (one-way, shape-preserving
fakes) while keeping commands that use the real keys working.

## jardopi-report

**Does:** Files instant bug reports for jardopi (or anything) with
`/report <text>`, capturing session context; bare `/report` opens a board
to view/copy/archive/delete open reports.
**Settings/modes:** `/report <text>` (file), `/report` (board: Enter view,
y/c copy-all+archive, n new, d delete, a archived view). No tool. Stored in
`~/.pi/agent/jardopi/reports/reports.jsonl`.
**Why:** Lets you log complaints without interrupting the session; flush
is a paste into whatever session triages them.

## jardopi-rtk

**Does:** Forces every bash command through the `rtk` token-killer proxy
(rewrites `input.command` to `rtk <command>` for the agent, wraps manual
`!`/`!!` commands too).
**Settings/modes:** None (always-on); `NORTK ` command prefix bypasses
(logged to `~/.pi/agent/jardopi/logs/rtk-bypass.log`); profile override
`rtk.binary`. Hooks only, no tool/command.
**Why:** Enforces token savings on every dev bash op; degrades gracefully
(runs raw + one-time notice) when rtk isn't installed.

## jardopi-sandbox

**Does:** Opt-in macOS seatbelt filesystem sandbox for the bash tool —
observe out-of-boundary writes (`shadow`) or kernel-enforce the cwd
boundary (`enforce`).
**Settings/modes:** No tool/command; profile `sandbox` field: `mode`
(off|shadow|enforce, defaults to shadow when field present), `approval`
(never|on-request|untrusted), `trustedFolders[]`; `YOLO ` command prefix
runs one command unsandboxed (logged). No-op on Windows/Linux and when the
field is absent.
**Why:** Confines the agent's shell writes to the workspace with a sound
kernel boundary, on-ramped safely via report-only shadow mode.

## jardopi-scheduler

**Does:** Schedules a prompt to be injected into the session later, on a
recurring cron/interval or a one-off timer.
**Settings/modes:** One `schedule` tool (`op: add|list|remove|run-now`);
`/schedule` opens a centered board, `/schedule list` prints the text
listing. Global state under `~/.pi/agent/jardopi/scheduler/`.
**Why:** Lets the agent defer work to a specific time without an external
cron dependency; a PID-lock runner self-heals if a session holding it dies.

## jardopi-scope

**Does:** Scope & blast-radius guard — three zero-LLM checks on a
`tool_call` hook: read-before-edit hard-block, blast-radius/diff-size
preview-and-block, and a soft out-of-scope edit flag.
**Settings/modes:** None as commands (no tool); all tunables under a
`scope` profile key: `readBeforeEdit`, `scopeGuard`, `blastRadius`,
`maxFiles`, `maxLines`, `night`, `rateLimitMs`.
**Why:** Enforces the surgical-changes rule mechanically so the agent
can't edit unread files or blow past a diff budget.

## jardopi-scratch

**Does:** Gives the agent a per-session throwaway workspace outside any
repo (`~/.pi/agent/jardopi/scratch/<session>/`) for intermediate files,
with lifecycle cleanup on shutdown/start.
**Settings/modes:** `scratch` tool with `op: path|write|read|list|clear`;
profile key `scratch.ttlDays` (default 7); env
`JARDOPI_SCRATCH_TTL_DAYS` (overrides), `JARDOPI_SCRATCH_KEEP=1` (keep dir
on exit).
**Why:** Pi lacks a throwaway scratchpad workspace; this provides one that
never writes into the user's project.

## jardopi-sessions

**Does:** Owns session lifecycle — `/exit` (alias for `/quit`), `/history`
(board of past project transcripts, resume the one you pick), plus auto
session-naming after the first turn.
**Settings/modes:** `/exit`, `/history`. No tool, no profile keys, no
on-disk state (read-only). Auto-names via cheap OAuth model (Haiku ->
Grok -> OpenRouter).
**Why:** Adds the missing session-list/resume UX and auto-titling Pi's
native `/name` workflow can't do unattended.

## jardopi-skills

**Does:** Pins Pi's native skills machinery to the two jardopi roots and
manages per-skill enable/disable per profile, filtering which `SKILL.md`
paths Pi loads.
**Settings/modes:** `/skills` (bare interactive toggle picker), `/skills
enable|disable <name>` (per-active-profile), `/skills on|off` (global
switch -> Pi's `enableSkillCommands`); persists to profile `skills` field.
Applied via `/reload`.
**Why:** Gives per-skill/per-profile control Pi lacks and isolates skill
discovery to trusted jardopi roots so a cloned repo can't inject a skill.

## jardopi-slashguard

**Does:** Cancels the turn when input is a single-token `/name` that isn't
a known command, so unknown slash-command typos never reach the LLM as
chat text.
**Settings/modes:** None (always-on); no tool, no command, no state.
Subscribes to the `input` event; notifies with a Levenshtein nearest-match
suggestion.
**Why:** Prevents the "/altassain login" class of incident where a
typo'd command silently leaks to the model as prose.

## jardopi-slop

**Does:** Scans a repo/diff/paths list for AI-"slop" tells and reports
`file:line` + rule with fix guidance so the agent can fix them; the board
dispatches fixes but never edits itself.
**Settings/modes:** `slop` tool (`op: scan`); `/slop` board (space select,
`a` all, Enter -> fix here or in background subagent). Rules are seeded
hand-editable JSON under `~/.pi/agent/jardopi/slop/` (+ project
`.pi/jardopi/slop/`).
**Why:** Surfaces recognizable AI-writing tropes (backend smells, commit
tells, ~30 frontend-scoped CSS tropes) so they can be cleaned up before
shipping.

## jardopi-statusline

**Does:** Replaces Pi's footer/header with a live, self-refreshing
two-line themed HUD (model, context %, tokens/sec, cost, cache %, provider
usage bars, git, active agent + subagent pill) and ships the maple theme.
**Settings/modes:** Profile `theme` (default `"maple"`); `statusline.tempo`
(TTFT/gen line, off); enhancement toggles
`statusline.{latency,usageLimit,contextMeter,follow,egress}` (all off);
`statusline.thresholds.{usage,context}.{warn,critical}`. No new commands.
**Why:** Gives an at-a-glance, always-current cockpit (spend,
context-rot, rate limits, what's running) without spending model tokens or
waiting for a turn boundary.

## jardopi-stdin

**Does:** Reads piped stdin on session start and delivers it as the
opening user message, so `cat error.log | pi` / `git diff | pi` work with
no copy-paste.
**Settings/modes:** None (always-on); acts only in interactive `tui` mode,
capped at 128 KB, no-ops on TTY or empty pipes.
**Why:** Makes the Unix-native `cmd | agent` gesture work for zero model
tokens and no tool on the surface.

## jardopi-subagents

**Does:** Background subagents plus a 14-role roster — spawn, monitor, and
merge parallel/isolated agents with cross-vendor routing and a reviewer
gate.
**Settings/modes:** One `agent` tool (`op:
spawn|list|status|wait|merge|prune|ask`); `/agents` picker, `alt+a`
monitor, `/ultracode` toggle; profile `subagentPreset`; env
`JARDOPI_AGENT_MODEL`, `JARDOPI_AGENT_EFFORT`, `JARDOPI_SUBAGENT_CHANNEL`,
`JARDOPI_SUBAGENT_REPLY_DIR`. Roster defs are user-editable `.md` files
under `~/.pi/agent/jardopi/subagents/roster/`.
**Why:** Lets the main session fan work out to specialized, least-privilege
agents (parallel/isolated when needed) and read their results, without a
JS workflow runtime Pi lacks.

## jardopi-swagger

**Does:** Queries an OpenAPI/Swagger spec piece-by-piece instead of
dumping the whole document into context.
**Settings/modes:** One `swagger` tool (`op: load|list-endpoints|
describe-endpoint|get-schema|search|list-schemas|list-security|refresh`);
params `discover`, `allowExternalRefs`; cache under
`~/.pi/agent/jardopi/swagger/`.
**Why:** Answers API questions cheaply and SSRF/LFI-safely, normalizing
Swagger 2.0 / OpenAPI 3.0/3.1 to one shape so every query is
version-agnostic.

## jardopi-tasks

**Does:** In-Pi native markdown task store (ordna-compatible) with a board
and reconciliation against git.
**Settings/modes:** One `tasks` tool (`op: list|show|create|move|assign|
commit|reconcile`); `/tasks` action board and `/board` read-only Kanban;
native store at `~/.pi/agent/jardopi/tasks/<slug>/` when no in-repo
`tasks/`/`.ordna/` exists.
**Why:** Repo-agnostic task/orchestration tracking that works in any repo
without forcing a tool into the working tree.

## jardopi-telemetry

**Does:** Durable, queryable metrics over time (run/turn/tool-call/provider
latency and cost) written to a local SQLite database, complementing the
live-only statusline.
**Settings/modes:** No tool/command, zero model-surface cost; passive hooks
only. Query the database directly with the `sqlite3` CLI at
`~/.pi/agent/jardopi/telemetry/telemetry.db`.
**Why:** Answers "was this slower/pricier than usual" after the fact, which
a live-only display can't; every write fails open so it can never break a turn.

## jardopi-tool-pair-guard

**Does:** Strips orphan tool-result messages whose originating tool call
is missing, preventing provider 400s after compaction or session-tree
edits.
**Settings/modes:** None (always-on); a pure `context` hook, no tool, no
command, no state.
**Why:** Cheap defensive backstop so compaction/tree edits can't leave a
context that providers reject.

## jardopi-toolresult

**Does:** Runs deterministic condensers over every tool result (ANSI
scrub, empty->sentinel, grep counts, oversized head+tail, file-skeleton,
read-cache, MCP/mysql/OpenAPI/web trims) to cut context cost
losslessly-recoverably.
**Settings/modes:** One `unfold` tool (`op:"retrieve"`) to reverse any
lossy condensation; originals stashed under
`~/.pi/agent/jardopi/toolresult/`. None to configure (always-on).
**Why:** Keeps noisy/oversized output from eating context while staying
fully reversible and prompt-cache-safe.

## jardopi-tools

**Does:** Re-renders Pi's seven built-in tools (`read grep find ls write
edit bash`) as compact maple-themed bordered cards with a `ctrl+o` expand.
**Settings/modes:** None (always-on); overrides built-ins by re-registering
them (adds zero tools), skips `edit` (owned by jardopi-hashline). Remove
the ext or `pi --no-builtin-tools` to restore native rendering.
**Why:** A collapsed tool call never exceeds three lines, so large
payloads don't flood or crash the transcript, while the model's tool
surface is unchanged.

## jardopi-verify

**Does:** Deterministic no-LLM guards that make the agent's success claims
true — green-lie tripwire, verification receipt, done-gate,
diagnostics-on-edit, test-on-nonzero, citation check, plus an incident
brief on red.
**Settings/modes:** No tool/command; profile `verify` keys: `greenLie`,
`doneGate`, `receipt`, `testOnNonzero`, `testOnNonzeroMode`
(`every-dirty-turn`), `citations` (on), `diagnosticsOnEdit` (off), `night`
(default `22->7`), `gateTimeoutMs` (120000), `rateLimitMs` (60000).
**Why:** Grounds "done" claims in real outcomes (exit codes, re-run gates,
diagnostics, live file:line) instead of the model's prose.

## jardopi-versiondrift

**Does:** On session start, probes the live `pi.*` surface and version and
surfaces a one-line banner when the host version or capability set has
drifted from what this machine last saw.
**Settings/modes:** None (always-on); no tool, cached probe under
`~/.pi`, silent when unchanged.
**Why:** Under jiti a named import of a missing Pi export silently
resolves to `undefined`, so this makes host-version drift (and the
resulting silent no-ops) visible.

## jardopi-view

**Does:** Renders markdown inline in chat instead of dumping raw `##`
text.
**Settings/modes:** One `md` tool (`file` path or `content`); `/md
<file.md>` command for humans (display-only entry, never re-enters model
context). Needs TUI to paint.
**Why:** Shows the user rendered markdown (headings, code, tables, lists)
via a dependency-free core parser reusable by other extensions.

## jardopi-web

**Does:** Key-free web access — fetch a URL as clean markdown, search,
combined research, and sitemap mapping.
**Settings/modes:** One `web` tool (`op: fetch|search|research|map`);
params `topK`, `limit`, `llmsTxt`; profile `web` section `fetchBackend`,
`searchBackend`, `searxngUrl` (SearXNG/Crawl4AI by name, never
credentials); `web.cookieReuse` is an inactive placeholder. Crawl4AI tier
self-provisions under `~/.pi/agent/jardopi/web/`.
**Why:** Gives Pi zero-config web reach behind mandatory SSRF guards and
an honest User-Agent, with no API keys anywhere.

## jardopi-xai-oauth

**Does:** Adds Grok subscription OAuth (RFC-8628 device code) to Pi's
API-key-only `xai` provider so `/login` can put Grok on the subscription.
**Settings/modes:** Works through `/login` (no new tool/command); env
`XAI_OAUTH_CLIENT_ID` (default `grok-cli`); endpoints host-pinned to
`*.x.ai`.
**Why:** Lets a Grok subscription (not a paid API key) back the `xai`
provider, presenting as `grok-cli/*` and never as `jardopi`.
