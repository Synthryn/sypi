# Extensions Reference

What each extension does, how to configure it, and why it exists. Listed in
load order (alphabetical; `sypi-sandbox` loads last by design). Every one
imports only `sypi-core`; most are dependency-free and hold no in-repo
state — runtime state lives in `~/.pi/agent/sypi/`.

Profile keys are read defensively: an extension whose key isn't set falls
back to a safe default. "None (always-on)" means no user config; "opt-in"
means it does nothing until enabled in the active profile. First-party OAuth
extensions always present as the provider's official client, never as
`sypi`.

## sypi-anthropic-billing

**Does:** Replaces Pi's native Claude login with sypi's own Claude
Pro/Max OAuth flow (browser/paste PKCE), presenting the exact first-party
Claude Code identity so subscription billing works.
**Settings/modes:** `/login` -> "Claude Pro/Max (sypi)"; profile
`cacheAttribution: true` (off by default, names why the prompt cache broke);
env `SYPI_ANTHROPIC_REWRITE_MODE=aggressive|path-safe|technical-safe|off`.
Registers a provider, no tool.
**Why:** Pi's stock Claude login was janky and mis-identified requests; this
drives subscription auth end-to-end and keeps usage on the Claude plan, not
metered API charges.

## sypi-applypatch

**Does:** Registers an `apply_patch` tool that parses OpenAI/Codex-style
`*** Begin Patch` envelopes (add/update/delete file sections) and applies
them to disk.
**Settings/modes:** Tool `apply_patch`; no config — auto-gated on the active
model (only applies for OpenAI/Codex, else defers to sypi-hashline
`edit`).
**Why:** OpenAI/Codex models edit more reliably with the freeform patch
envelope than with line-anchored edits.

## sypi-ask

**Does:** Registers an `ask_user` tool letting the agent ask the user 1-4
structured multiple-choice questions mid-loop, rendered as a themed centered
overlay board in the TUI.
**Settings/modes:** Tool `ask_user` (per-question `multiSelect`, optional
per-option `preview`); no config, no state. Degrades to `ui.select`/
`ui.input` off-TUI, auto-picks the recommended option when headless.
**Why:** Gives Pi a native structured multiple-choice prompt so the agent
surfaces choices instead of guessing.

## sypi-ast-edit

**Does:** Structural code search-and-rewrite over ast-grep, as one
`ast_edit` tool with a safe preview-then-apply flow.
**Settings/modes:** Tool `ast_edit` with `op: search|preview|apply`;
requires the `sg` binary on `PATH` at runtime (nothing bundled). No profile
config.
**Why:** Enables AST-pattern refactors (not just text edits), with `preview`
always safe and `apply` the explicit second step.

## sypi-atlassian

**Does:** Exposes Jira + Confluence as one `atlassian` tool over Atlassian's
hosted MCP server, with zero-config OAuth login.
**Settings/modes:** Tool `atlassian` (ops: `jira_search`, `get_issue`,
`create_issue`, `update_issue`, `transition`, `comment`,
`confluence_search`, `get_page`, `create_page`, `update_page`); commands
`/atlassian`, `/atlassian --write` (step-up to write scopes), `/atlassian
logout`; profile `atlassian: { readOnly: true }`. Read-only by default.
**Why:** Puts Jira/Confluence in the agent's reach without an MCP
subprocess or SDK, minting audience-bound tokens the hosted endpoint
accepts.

## sypi-authnote

**Does:** At session start, injects a one-line note naming which providers
are actually authed on this machine and warns when an OAuth token is
expired or expiring within 15 min.
**Settings/modes:** None (always-on `session_start` hook); no tool, no
config, no network.
**Why:** Tokens don't sync between machines, so the model would otherwise
dead-route to an unauthed provider or hit a mid-session auth face-plant.

## sypi-bash-timeout

**Does:** Gives every bash call a default timeout (120s) when none is set
and caps any over-long timeout at a hard max (600s).
**Settings/modes:** None (always-on `tool_call` hook); pure policy, no
tool, no config.
**Why:** Stops a runaway or unbounded command from hanging the session.

## sypi-cacheaudit

**Does:** Deterministic zero-LLM lint that flags volatile content (dates,
timestamps, UUIDs, emails, non-canonical tool/JSON order) sitting in the
cached prompt prefix.
**Settings/modes:** Command `/cacheaudit` (on-demand full audit); profile
`cacheaudit: { auto: false }` enables a passive once-per-session
HIGH-severity notice. Registers no model-facing tool.
**Why:** A single changed byte in the cached prefix voids every downstream
breakpoint, turning cheap cache-reads into pricier cache-writes and
inflating the bill.

## sypi-cc-seed

**Does:** At session start, offers to seed Pi's `auth.json` anthropic entry
from local Claude Code credentials (`~/.claude/.credentials.json` or macOS
Keychain) so even Pi's one native `/login` can be skipped.
**Settings/modes:** None beyond env `SYPI_CC_CREDENTIALS` (test
override); always-on `session_start` hook but asks for UI confirmation,
never seeds silently or overwrites an existing entry.
**Why:** Reuses credentials the user already has locally to remove the
last manual login step.

## sypi-checkpoint

**Does:** Shadow-repo safety net — commits the working tree into a
separate git repo on every successful write/edit/bash (and turn start), so
the project repo stays clean while you can list and restore snapshots.
**Settings/modes:** Tool `checkpoint` with `op: snapshot|list|restore`
(restore `mode: files|conversation|both`, optional `label` bookmarks);
commands `/undo` (files-only pre-turn revert) and `/review <base> against
<compare>` (read-only PR-view diff fed invisibly to the model).
**Why:** Gives undo/checkpoint/diff-review without ever adding a `.git`,
stash, or history noise to the user's repo.

## sypi-code-intel

**Does:** LSP intelligence as one `code_intel` tool driving language
servers over JSON-RPC for renames, diagnostics, defs/refs, hover,
code-actions, symbols, and inlay hints.
**Settings/modes:** Tool `code_intel` with `op:
rename|rename-preview|diagnostics|pull-diagnostics|defs|refs|hover|code-actions|symbols|inlay-hints`;
env `SYPI_LSP_SERVERS` (JSON registry) plus per-language
`SYPI_TS_LSP`/`SYPI_PY_LSP`/`SYPI_RUST_LSP`/`SYPI_GO_LSP`. TS/JS
work out of the box.
**Why:** Brings real language-server semantics (cross-file renames,
quick-fixes) to the agent, degrading to a clear error instead of crashing
when a server is missing.

## sypi-codegraph

**Does:** Native dependency-free code graph over a heuristic TS/JS index,
as one `codegraph` tool answering structural questions (callers/callees,
impact, dead symbols, repo map).
**Settings/modes:** Tool `codegraph` with `op:
search|node|callers|callees|impact|explore|dead-symbol|repo-map|files|status`;
no profile config (`refresh:true` rebuilds the cached index).
**Why:** Gives structural code navigation and a dead-code signal with no
tree-sitter/ctags binary or runtime parser dependency.

## sypi-compaction

**Does:** States each model's compaction cut point for the built-in
trigger to read, smart-prunes stale tool output, and lets the model
self-compact at a clean boundary.
**Settings/modes:** `compact` tool (`op: now | request_condensation`);
profile keys `compaction.truncateToolResults`, `compaction.segments`;
per-model cut rules in `~/.pi/agent/sypi/compaction.json`; ~85%
self-compact nudge.
**Why:** Keeps long sessions alive without clipping in-flight work or
letting stale tool spew crowd out context.

## sypi-context

**Does:** `/tokens` dashboard showing what's eating context now and what's
saving it over time across five views.
**Settings/modes:** `/tokens` (alias `/context`; fast-paths
`/tokens spend|audit|savings|metered`); `v` cycles views (composition,
spend, audit, savings, metered); `context_report` tool (`op: composition |
spend | audit | savings | metered`).
**Why:** One place to see per-turn/subagent spend, standing MCP token cost,
and per-plugin savings instead of guessing.

## sypi-debug

**Does:** Agent-driven debugging as one tool over the Debug Adapter
Protocol — set breakpoints, non-stopping logpoints, step, and inspect
variables without editing source.
**Settings/modes:** `debug` tool (`op: launch | attach | break | trace |
step | inspect | eval | terminate`); env `SYPI_JS_DEBUG` overrides the
adapter binary (default `js-debug-adapter`).
**Why:** Replaces scattering `console.log` with a real debugger the agent
drives, spawned on demand at zero standing cost.

## sypi-digest

**Does:** On session start, recaps commits that landed on this box since
your last session here (subject lines, capped) via a one-shot
notification.
**Settings/modes:** None (always-on); state per project/machine in
`~/.pi/agent/sypi/digest/<slug>/`.
**Why:** In solo multi-machine work HEAD moves while you're away; this
tells you what changed instead of silence.

## sypi-doctor

**Does:** `/doctor` runs a read-only health check across the failure
classes that otherwise fail silently and prints a severity-ranked report.
**Settings/modes:** `/doctor` command; probes: `auth`, `cheap-query`,
`cheap-failures`, `rtk`, `mcp`, `profiles`, `gate`, `scratch`.
**Why:** Surfaces auth/OAuth expiry, unreachable providers, missing
binaries, and corrupt profiles in one deterministic, zero-token pass.

## sypi-drift

**Does:** Nudges you back on track — blocks a consequential op to ask a
clarifying question when the agent is about to guess, and warns after too
many reads without an edit.
**Settings/modes:** Hook-only (no tool); profile key `drift`: `classifier`
(false/opt-in), `detour` (true), `detourThreshold` (12), `night`
{start,end}, `rateLimitMs`, `classifierTimeoutMs`.
**Why:** Encodes the ask-never-assume rule as infrastructure without
becoming a token-burning nag.

## sypi-editor

**Does:** Redraws Pi's prompt input as a rounded box with a prompt prefix
and theme-driven background, subclassing the host's `CustomEditor` so all
real editing/history/wrapping/cursor/autocomplete behavior is reused.
**Settings/modes:** No tool/command; registers automatically at
`session_start` in interactive TUI sessions. Feature-detects both host APIs
it needs and no-ops with one diagnostic if either is missing.
**Why:** Visual chrome only — makes the input box match the rest of the
UI kit's rounded-card look without touching any editing behavior.

## sypi-effort

**Does:** Manages the active thinking level and re-applies your per-profile
default automatically across restarts, model, and profile changes.
**Settings/modes:** `/effort` (picker) and `/effort <level>` fast-path;
levels `off · minimal · low · medium · high · xhigh · max`; profile
`effort` field as default; state in `~/.pi/agent/sypi/effort.json`.
**Why:** Keeps your chosen reasoning level sticky per profile instead of
resetting every session.

## sypi-fff

**Does:** `fff` tool turns a loose fuzzy filename into ranked repo-relative
paths, best match first, walking the tree itself with no external tools.
**Settings/modes:** `fff` tool params `query` (required), `root`
(optional), `limit`; skips `.git`/`node_modules`/`dist`/`build`/`.pi`/dotdirs.
**Why:** Fast native file find without shelling out to `fd`/`fzf`/`rg` or
an MCP server.

## sypi-goal

**Does:** Pins one persistent goal and re-engages the agent after each turn
until it's cleared — a continuation loop with no todo list.
**Settings/modes:** `goal` tool (`op: write | read | clear`); `/goal`
(show), `/goal <text>` (set + start turn), `/goal clear` or `done` (mark
met); 50-continuation cap.
**Why:** Keeps the agent driving toward one stated objective across
reload/resume without in-repo state.

## sypi-google-oauth

**Does:** Declares the Gemini CLI and Antigravity subscription logins,
signing in with Google's installed-app authorization-code grant and
provisioning the Cloud Code Assist project the account bills against.
**Settings/modes:** `/login google-gemini-cli`, `/login google-antigravity`;
profile `providers.google` (`geminiCliVersion`, `antigravityVersion`,
`project`); env `GEMINI_CLI_VERSION`, `ANTIGRAVITY_VERSION`,
`GEMINI_CLI_SURFACE`, `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_PROJECT_ID`.
Logins only — neither provider registers models yet.
**Why:** Lets you spend a Google subscription you already pay for while
presenting as the official Google client, never `sypi`. Provisional: no
live account was available, so neither flow has been run end to end.

## sypi-hashline

**Does:** The one edit tool — content-hash line anchors so edits address
stable 8-hex hashes (or exact text) and stale anchors return nearby
candidates instead of a retry loop.
**Settings/modes:** `edit` tool (`op: replace | insert | delete |
anchors`); `occurrence` disambiguates; stateless, no settings.
**Why:** Kills the blind string-not-found retry loop and returns fresh
anchors so chained edits need no re-read.

## sypi-inclean

**Does:** Cleans your input before it reaches the model — strips terminal
ANSI escapes and compresses filler words, leaving code blocks verbatim.
**Settings/modes:** No command; profile key `inclean.filler` (on by
default; set `false` to disable); ANSI-strip always on; only interactive
input touched.
**Why:** Removes paste noise and filler cheaply and cache-safely, without
mangling snippets or logs.

## sypi-jsonheal

**Does:** Repairs malformed tool-argument JSON at the `tool_call` seam so a
weak provider's double-encoded or truncated arguments don't burn a whole
retry turn.
**Settings/modes:** None (always-on hook); schema-guided (only unwraps
slots the tool schema declares structural); fail-open.
**Why:** A truncated structural argument gets healed in place instead of
costing a full retry, while genuine strings stay untouched.

## sypi-kimi-oauth

**Does:** Adds Kimi subscription OAuth login, re-registering the
`kimi-coding` provider on the OpenAI-compatible endpoint with device-code
auth.
**Settings/modes:** `/login kimi-coding` (RFC-8628 device code); env
`KIMI_API_KEY` (pay-per-token fallback), `KIMI_CODE_HOME`; reuses
`~/.kimi-code/credentials/kimi-code.json` read-only; static 3-model
catalog.
**Why:** Lets you use a Kimi subscription (not just an API key) while
presenting as the official Kimi Code CLI, never `sypi`.

## sypi-loopguard

**Does:** Blocks runaway repeated tool calls and hard-stops the session
when API spend hits a budget cap.
**Settings/modes:** `loopguard.budgetUsd` profile key (off unless set,
read defensively); read/search tools are exempt from the repeat block; no
command, no tool.
**Why:** Catches repetition loops and cost blowouts before they burn the
budget on an unattended run.

## sypi-mcp

**Does:** Generic MCP client that connects to the active profile's MCP
servers and surfaces them through one `mcp` tool (`op:` list/schema/call);
tool schemas load lazily via `op:schema`, never sitting in the request
prefix, and with no server configured nothing registers (zero prefix cost).
**Settings/modes:** `/mcp` command (status view); `profile.mcp` in the
profile JSON (per-server `enabled`, `profiles:` allowlist); servers connect
on `session_start`. Results inline verbatim; outputs
Typebox-validated (warn-only); tokens audience-bound.
**Why:** Pi has no native MCP support, so this is the one client for
genuinely external MCP servers.

## sypi-memory

**Does:** Local vector memory — saves, recalls, and auto-injects durable
notes/facts across turns and sessions.
**Settings/modes:** `memory` tool (`op:` add/search/forget/why);
`/memory [query|forget <id>]` command; profile keys `memory.reSearch`,
`memory.autoCapture`, `memory.dream`, `memory.localEmbedder` (all opt-in).
**Why:** Gives the agent a persistent, semantically-searchable memory that
survives compaction and grows/curates itself.

## sypi-minimax-oauth

**Does:** Adds MiniMax Coding Plan subscription OAuth and re-registers
`minimax` on the OpenAI-compatible endpoint so thinking renders correctly.
**Settings/modes:** `/login minimax`; env `MINIMAX_API_KEY` (fallback),
`MINIMAX_API_HOST` (selects CN region).
**Why:** Pi's native minimax provider is API-key only and leaks
`reasoning_content` into visible output.

## sypi-mysql

**Does:** Read-only MySQL access for the agent over an explicit,
environment-prefixed connection registry.
**Settings/modes:** `mysql` tool (`op:`
connections/schema/query/explain/explainAnalyze); `/mysql
<add|list|remove|test|status|unlock|lock|tables>`; config
`~/.pi/agent/sypi/mysql.json` (`costBudgetRows`, `prod.tables`,
`schemas`).
**Why:** Safe agent DB access with a five-layer client-side read-only
gate, since a SELECT-only DB user isn't obtainable.

## sypi-netpeek

**Does:** Lets the agent read the browser's Network tab directly instead
of pasting cURL commands and response bodies.
**Settings/modes:** `netpeek` tool (`op:` attach/list/get/curl/har);
requires the browser launched with `--remote-debugging-port=9222` (HAR
import is the no-connection fallback); no command.
**Why:** Removes copy-paste of network traffic while scrubbing every
request/response of secrets before it enters model context.

## sypi-notify

**Does:** Fires a native desktop banner (and optional phone push) when a
long turn finishes.
**Settings/modes:** `notify` profile key — `enabled` (default on),
`minSeconds` (default 30), `ntfy.{enabled,server,topic,token,priority}`
(push default off); no command, no tool.
**Why:** Pings you after you tab away during a build, test sweep, or night
batch.

## sypi-openrouter

**Does:** Pins a specific upstream provider per OpenRouter model, forcing
routing (e.g. `deepseek/deepseek-v3` -> `deepinfra`).
**Settings/modes:** `/provider` (interactive board) and `/provider <model>
[slug]` (set/clear pin); pins stored in
`~/.pi/agent/sypi/openrouter/routing.json`; no pins = pure no-op.
**Why:** OpenRouter picks an upstream per request by default; this lets
you force a known-good provider for a given model.

## sypi-osc

**Does:** Terminal polish via OSC escapes — clickable `file:line` links,
prompt/output marks, and dock/taskbar progress.
**Settings/modes:** `osc` profile key (`hyperlinks`, `marks`, `progress`,
all off by default); `SYPI_OSC=off` kill switch; capability-detected
per terminal; no command, no tool.
**Why:** Free terminal-native affordances at near-zero model-token cost,
gated to TUI so headless/subagents are never written to.

## sypi-outclean

**Does:** On `message_end`, rewrites the finalized assistant message's
prose terser (drops articles/hedge fillers, tidies whitespace) before it's
persisted, so the shorter text rides in context next turn — the mirror of
sypi-inclean, which cleans what you type.
**Settings/modes:** Profile `outclean.prose: true` (off by default); no
command. Removal-only and deterministic — code spans, tool args, thinking,
and identifiers pass through byte-for-byte.
**Why:** Cuts input-token cost on every following turn by shrinking the
model's own output without altering technical content.

## sypi-permissions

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

## sypi-plan

**Does:** Adds a `/plan` flow — the agent drafts a numbered plan, the
human edits it, and on approval the steps become the task list.
**Settings/modes:** `plan` tool (`op:` draft/approve); `/plan`
(edit/add/delete/approve/clear); profile key `plan.minSteps` (default 3).
**Why:** Pi has no `/plan`; this makes an approved, human-edited plan
literally become the todo list in sypi-tasks' format.

## sypi-playbook

**Does:** Injects small static task-specific gotcha snippets into context
when a deterministic path/keyword trigger fires.
**Settings/modes:** `playbook.enabled` profile key (opt-in, default off);
user playbooks in `~/.pi/agent/sypi/playbooks/`; no command, no tool.
**Why:** Surfaces documented AI-agent failure modes (Docker, git history
rewrite, schema clobbers, secret leaks) right where the model sees the
trigger, zero LLM/embedding.

## sypi-plumber

**Does:** Ingests a huge JSON/CSV blob (or captured tool response) into an
in-memory SQL table so you query back only the rows you want instead of
dumping 20k lines into context.
**Settings/modes:** `plumber` tool with `op: load` (path/data/format/root
Path/name), `op: schema`, `op: query` (sql). No profile keys.
**Why:** Nested/huge structured data floods context; querying returns just
the result set, saving 60-90% of tokens.

## sypi-profile

**Does:** Active-context switcher and profile "home base" — one profile
JSON turns on extensions, skills, MCP, subagent preset, model, effort,
permissions, and theme.
**Settings/modes:** `/profile` (bare picker/editor), `/profile <name>`
(fast switch), `/profile preset [lean|full|paranoid]`, `/profile explain
[name]`; editor row `reset to defaults`.
**Why:** Config lives in swappable per-profile files with one lookup for
"why did it do that," instead of a god-extension or scattered flags.

## sypi-prompt

**Does:** Appends the composed system prompt on `before_agent_start` — one
bullet block (intent gate, exploration and verification discipline,
policies, guidelines, and one rule derived from the active model id)
followed by the profile's standing style rules.
**Settings/modes:** Profile `style.terseOutput` and `style.minimalSolution`
(both on; set either to `false` to drop that rule's text from the prompt),
`promptGuidelines` (on), `promptDocs` (off; on adds a four-line pointer to
sypi's bundled docs and examples for sessions about sypi itself). No tool, no
command; one hook.
**Why:** Guarantees every session and subagent starts with the same style
rules and intent gate. Project rules files - `AGENTS.md`, the per-vendor
instruction files beside it, and `.cursor/rules` / `.claude/rules`
directories - are discovered nearest-last and inlined by the harness
itself, so nothing is re-injected as a message.

## sypi-queue

**Does:** A type-while-working queue that captures input mid-stream into
two FIFO lanes — steer/interrupt (lands at next tool boundary) and
follow-up (waits until the run settles).
**Settings/modes:** `/q`, `/q on|off` (default off), `/q clear`, `/q
cancel <n>`; profile key `queue.defaultLane` (`steer`|`followUp`, default
`steer`); inline `>>` forces follow-up, `<<` forces steer.
**Why:** Replaces the host's native queue with fail-closed, two-lane
delivery so typed-ahead input isn't silently dropped or forced to wait.

## sypi-redact

**Does:** Lets the agent read `.env`/secret files' structure while masking
the actual values before they reach the model, then swaps the real values
back at bash exec time.
**Settings/modes:** None (always-on); optional global allowlist file
`~/.pi/agent/sypi/redact-allowlist.json` (`{ "values": [...],
"patterns": [...] }`). Hooks `tool_result` + bash exec.
**Why:** Prevents secret leakage to the model (one-way, shape-preserving
fakes) while keeping commands that use the real keys working.

## sypi-report

**Does:** Files instant bug reports for sypi (or anything) with
`/report <text>`, capturing session context; bare `/report` opens a board
to view/copy/archive/delete open reports.
**Settings/modes:** `/report <text>` (file), `/report` (board: Enter view,
y/c copy-all+archive, n new, d delete, a archived view). No tool. Stored in
`~/.pi/agent/sypi/reports/reports.jsonl`.
**Why:** Lets you log complaints without interrupting the session; flush
is a paste into whatever session triages them.

## sypi-rtk

**Does:** Forces every bash command through the `rtk` token-killer proxy
(rewrites `input.command` to `rtk <command>` for the agent, wraps manual
`!`/`!!` commands too).
**Settings/modes:** None (always-on); `NORTK ` command prefix bypasses
(logged to `~/.pi/agent/sypi/logs/rtk-bypass.log`); profile override
`rtk.binary`. Hooks only, no tool/command.
**Why:** Enforces token savings on every dev bash op; degrades gracefully
(runs raw + one-time notice) when rtk isn't installed.

## sypi-sandbox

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

## sypi-scheduler

**Does:** Schedules a prompt to be injected into the session later, on a
recurring cron/interval or a one-off timer.
**Settings/modes:** One `schedule` tool (`op: add|list|remove|run-now`);
`/schedule` opens a centered board, `/schedule list` prints the text
listing. Global state under `~/.pi/agent/sypi/scheduler/`.
**Why:** Lets the agent defer work to a specific time without an external
cron dependency; a PID-lock runner self-heals if a session holding it dies.

## sypi-scope

**Does:** Scope & blast-radius guard — three zero-LLM checks on a
`tool_call` hook: read-before-edit hard-block, blast-radius/diff-size
preview-and-block, and a soft out-of-scope edit flag.
**Settings/modes:** None as commands (no tool); all tunables under a
`scope` profile key: `readBeforeEdit`, `scopeGuard`, `blastRadius`,
`maxFiles`, `maxLines`, `night`, `rateLimitMs`.
**Why:** Enforces the surgical-changes rule mechanically so the agent
can't edit unread files or blow past a diff budget.

## sypi-scratch

**Does:** Gives the agent a per-session throwaway workspace outside any
repo (`~/.pi/agent/sypi/scratch/<session>/`) for intermediate files,
with lifecycle cleanup on shutdown/start.
**Settings/modes:** `scratch` tool with `op: path|write|read|list|clear`;
profile key `scratch.ttlDays` (default 7); env
`SYPI_SCRATCH_TTL_DAYS` (overrides), `SYPI_SCRATCH_KEEP=1` (keep dir
on exit).
**Why:** Pi lacks a throwaway scratchpad workspace; this provides one that
never writes into the user's project.

## sypi-sessions

**Does:** Owns session lifecycle — `/exit` (alias for `/quit`), `/history`
(board of past project transcripts, resume the one you pick), plus auto
session-naming after the first turn.
**Settings/modes:** `/exit`, `/history`. No tool, no profile keys, no
on-disk state (read-only). Auto-names via cheap OAuth model (Haiku ->
Grok -> OpenRouter).
**Why:** Adds the missing session-list/resume UX and auto-titling Pi's
native `/name` workflow can't do unattended.

## sypi-skills

**Does:** Pins Pi's native skills machinery to the two sypi roots and
manages per-skill enable/disable per profile, filtering which `SKILL.md`
paths Pi loads.
**Settings/modes:** `/skills` (bare interactive toggle picker), `/skills
enable|disable <name>` (per-active-profile), `/skills on|off` (global
switch -> Pi's `enableSkillCommands`); persists to profile `skills` field.
Applied via `/reload`.
**Why:** Gives per-skill/per-profile control Pi lacks and isolates skill
discovery to trusted sypi roots so a cloned repo can't inject a skill.

## sypi-slashguard

**Does:** Cancels the turn when input is a single-token `/name` that isn't
a known command, so unknown slash-command typos never reach the LLM as
chat text.
**Settings/modes:** None (always-on); no tool, no command, no state.
Subscribes to the `input` event; notifies with a Levenshtein nearest-match
suggestion.
**Why:** Prevents the "/altassain login" class of incident where a
typo'd command silently leaks to the model as prose.

## sypi-slop

**Does:** Scans a repo/diff/paths list for AI-"slop" tells and reports
`file:line` + rule with fix guidance so the agent can fix them; the board
dispatches fixes but never edits itself.
**Settings/modes:** `slop` tool (`op: scan`); `/slop` board (space select,
`a` all, Enter -> fix here or in background subagent). Rules are seeded
hand-editable JSON under `~/.pi/agent/sypi/slop/` (+ project
`.pi/sypi/slop/`).
**Why:** Surfaces recognizable AI-writing tropes (backend smells, commit
tells, ~30 frontend-scoped CSS tropes) so they can be cleaned up before
shipping.

## sypi-statusline

**Does:** Replaces Pi's footer/header with a live, self-refreshing
two-line themed HUD (model, context %, tokens/sec, cost, cache %, provider
usage bars, git, active agent + subagent pill). Every colour is a theme role;
the themes themselves belong to sypi-theme.
**Settings/modes:** `statusline.tempo`
(TTFT/gen line, off); enhancement toggles
`statusline.{latency,usageLimit,contextMeter,follow,egress}` (all off);
`statusline.thresholds.{usage,context}.{warn,critical}`. No new commands.
**Why:** Gives an at-a-glance, always-current cockpit (spend,
context-rot, rate limits, what's running) without spending model tokens or
waiting for a turn boundary.

## sypi-stdin

**Does:** Reads piped stdin on session start and delivers it as the
opening user message, so `cat error.log | pi` / `git diff | pi` work with
no copy-paste.
**Settings/modes:** None (always-on); acts only in interactive `tui` mode,
capped at 128 KB, no-ops on TTY or empty pipes.
**Why:** Makes the Unix-native `cmd | agent` gesture work for zero model
tokens and no tool on the surface.

## sypi-subagents

**Does:** Background subagents plus a 14-role roster — spawn, monitor, and
merge parallel/isolated agents with cross-vendor routing and a reviewer
gate.
**Settings/modes:** One `agent` tool (`op:
spawn|list|status|wait|merge|prune|ask`); `/agents` picker, `alt+a`
monitor, `/ultracode` toggle; profile `subagentPreset`; env
`SYPI_AGENT_MODEL`, `SYPI_AGENT_EFFORT`, `SYPI_SUBAGENT_CHANNEL`,
`SYPI_SUBAGENT_REPLY_DIR`. Roster defs are user-editable `.md` files
under `~/.pi/agent/sypi/subagents/roster/`.
**Why:** Lets the main session fan work out to specialized, least-privilege
agents (parallel/isolated when needed) and read their results, without a
JS workflow runtime Pi lacks.

## sypi-swagger

**Does:** Queries an OpenAPI/Swagger spec piece-by-piece instead of
dumping the whole document into context.
**Settings/modes:** One `swagger` tool (`op: load|list-endpoints|
describe-endpoint|get-schema|search|list-schemas|list-security|refresh`);
params `discover`, `allowExternalRefs`; cache under
`~/.pi/agent/sypi/swagger/`.
**Why:** Answers API questions cheaply and SSRF/LFI-safely, normalizing
Swagger 2.0 / OpenAPI 3.0/3.1 to one shape so every query is
version-agnostic.

## sypi-tasks

**Does:** In-Pi native markdown task store (ordna-compatible) with a board
and reconciliation against git.
**Settings/modes:** One `tasks` tool (`op: list|show|create|move|assign|
commit|reconcile`); `/tasks` action board and `/board` read-only Kanban;
native store at `~/.pi/agent/sypi/tasks/<slug>/` when no in-repo
`tasks/`/`.ordna/` exists.
**Why:** Repo-agnostic task/orchestration tracking that works in any repo
without forcing a tool into the working tree.

## sypi-telemetry

**Does:** Durable, queryable metrics over time (run/turn/tool-call/provider
latency and cost) written to a local SQLite database, complementing the
live-only statusline.
**Settings/modes:** No tool/command, zero model-surface cost; passive hooks
only. Query the database directly with the `sqlite3` CLI at
`~/.pi/agent/sypi/telemetry/telemetry.db`.
**Why:** Answers "was this slower/pricier than usual" after the fact, which
a live-only display can't; every write fails open so it can never break a turn.

## sypi-tool-pair-guard

**Does:** Strips orphan tool-result messages whose originating tool call
is missing, preventing provider 400s after compaction or session-tree
edits.
**Settings/modes:** None (always-on); a pure `context` hook, no tool, no
command, no state.
**Why:** Cheap defensive backstop so compaction/tree edits can't leave a
context that providers reject.

## sypi-toolresult

**Does:** Runs deterministic condensers over every tool result (ANSI
scrub, empty->sentinel, grep counts, oversized head+tail, file-skeleton,
read-cache, MCP/mysql/OpenAPI/web trims) to cut context cost
losslessly-recoverably.
**Settings/modes:** One `unfold` tool (`op:"retrieve"`) to reverse any
lossy condensation; originals stashed under
`~/.pi/agent/sypi/toolresult/`. None to configure (always-on).
**Why:** Keeps noisy/oversized output from eating context while staying
fully reversible and prompt-cache-safe.

## sypi-theme

**Does:** Ships the theme library and `/theme`. Twelve themes - the
Synthryn-branded default plus light, high-contrast, 256-colour and 16-colour
siblings, two non-brand palettes, and the warm `maple` pair - each answering
every semantic role the interface names. `/theme` opens a picker that previews
live; `/theme <name>` applies one directly. See [Themes](themes.md) to author
your own.
**Settings/modes:** Profile `theme` pins a choice and skips detection; with
none set, the theme is chosen from the terminal's colour depth (`COLORTERM`,
`TERM`) and background (`COLORFGBG`). Themes load from
`~/.pi/agent/sypi/themes/`, later-wins over the bundled set.
**Why:** A component names a role and a theme answers, so adding a theme is
authoring a data file rather than programming - and contrast, colour-blind
separation, and 256/16-colour degradation are measured in the gate rather than
eyeballed.

## sypi-tools

**Does:** Re-renders Pi's seven built-in tools (`read grep find ls write
edit bash`) as compact role-themed bordered cards with a `ctrl+o` expand.
**Settings/modes:** None (always-on); overrides built-ins by re-registering
them (adds zero tools), skips `edit` (owned by sypi-hashline). Remove
the ext or `sypi --no-builtin-tools` to restore native rendering.
**Why:** A collapsed tool call never exceeds three lines, so large
payloads don't flood or crash the transcript, while the model's tool
surface is unchanged.

## sypi-tracker

**Does:** Exposes a vendor-neutral issue tracker as one `tracker` tool; the
backend is a profile choice, and the first backend drives the user's own
authenticated GitHub CLI (`gh`) with plain argv spawns.
**Settings/modes:** Tool `tracker` (ops: `search`, `get_issue`,
`create_issue`, `update_issue`, `transition`, `comment`); no command;
profile `tracker: { backend, repo, readOnly }`. Read-only by default. The
`github` backend needs `gh` installed and `gh auth login` — no credential
ever passes through sypi.
**Why:** Issue tracking without tying the tool schema to one vendor and
without a user-supplied API key: the CLI route reuses auth the user
already holds, and a new tracker is a backend row, not a new tool.

## sypi-verify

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

## sypi-view

**Does:** Renders markdown inline in chat instead of dumping raw `##`
text.
**Settings/modes:** One `md` tool (`file` path or `content`); `/md
<file.md>` command for humans (display-only entry, never re-enters model
context). Needs TUI to paint.
**Why:** Shows the user rendered markdown (headings, code, tables, lists)
via a dependency-free core parser reusable by other extensions.

## sypi-web

**Does:** Key-free web access — fetch a URL as clean markdown, search,
combined research, and sitemap mapping.
**Settings/modes:** One `web` tool (`op: fetch|search|research|map`);
params `topK`, `limit`, `llmsTxt`; profile `web` section `fetchBackend`,
`searchChain`, `searchBackend`, `searxngUrl` (backends by name, never
credentials); `web.cookieReuse` is an inactive placeholder. Search runs an
ordered chain — the provider's own server-side search first where one
exists, then key-free scraped endpoints — and reports every failed backend
instead of an empty result. Crawl4AI tier self-provisions under
`~/.pi/agent/sypi/web/`.
**Why:** Gives Pi zero-config web reach behind mandatory SSRF guards and
an honest User-Agent, with no API keys anywhere.
