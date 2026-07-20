---
title: JardoPI E2E Test Plan
tags: [jardopi, testing]
date: 2026-07-19
---

# JardoPI E2E Test Plan

Every shipped extension in `package.json` `pi.extensions` (66 total), one testable behavior at a time. **Part A** is the first batch (T-202…T-265 core/tooling). **Part B** is a regression sweep over the older extensions. **Part C** is the second batch (Waves 6–9: T-220…T-266, the 16 new extensions + new features on existing ones).

## How to use

Work top to bottom. Each item is one concrete action (**Do:**) and the observable result to look for (**Expect:**). Check the box when it passes; if it fails, write the actual result inline right after the item. "The agent" = tell the model in chat to perform the tool op; slash commands and `alt+…` keybinds you type/press yourself.

## Preconditions (set up once, before the runs that need them)

- [ ] **Install clean** — Do: `pi install /Users/dev/Projects/jardopi` (or `pi install git:github.com/jardo5/jardopi`), so Pi runs `npm install` and the runtime deps (`@anthropic-ai/sdk`, `mysql2`, `fastembed`, `sqlite-vec`, `@scalar/openapi-parser`, `unpdf`, `@napi-rs/keyring`, `node-sql-parser`, `@extractus/article-extractor`) are present. Expect: `pi` starts, JardoPI wordmark header shows, statusline footer appears.
- [ ] **ast-grep** on PATH for jardopi-ast-edit: `brew install ast-grep` (or `npm i -g @ast-grep/cli`); confirm `sg --version`.
- [ ] **JS debug adapter** for jardopi-debug: install vscode-js-debug and set `JARDOPI_JS_DEBUG` to the flat DAP binary, e.g. `export JARDOPI_JS_DEBUG="node /path/to/js-debug/src/dapDebugServer.js"` (default command is `js-debug-adapter`).
- [ ] **Chromium browser** for jardopi-netpeek: any of Chrome/Chromium/Edge/Brave/Vivaldi/Arc/Opera, launchable with `--remote-debugging-port=9222`.
- [ ] **MySQL** for jardopi-mysql: a reachable dev DB (`dev-*` name) and a GUI/Keychain-capable session (the credential store fails in headless/ssh).
- [ ] **OpenAPI URL** for jardopi-swagger: a spec URL (e.g. `https://petstore3.swagger.io/api/v3/openapi.json`) and a base URL that publishes a discoverable spec.
- [ ] **Provider auth** for the OAuth exts: a Claude Pro/Max account (anthropic-billing / cc-seed), and optionally xAI/Kimi/MiniMax/OpenRouter accounts.
- [ ] **Atlassian** for jardopi-atlassian: a Jira/Confluence cloud account to OAuth into (writes are live — read-only by default).

---

## Part A — This batch (new / changed, 25 features)

### Core: honest state I/O, gate discovery, constrained decoding (T-202 / T-217 / T-258)

- [ ] **T-202 corrupt-state surfaces, never silently resets** — Do: with `pi` closed, write junk into a jardopi state file, e.g. `printf '{bad json' > ~/.pi/agent/jardopi/effort.json`; start `pi`. Expect: exactly one notify `state file … unreadable — reset to default`, and effort falls back to the profile default (not a silent wipe with no word).
- [ ] **T-202 atomic write / no-clobber** — Do: (covered by `test/core/state.test.ts` cross-process test) confirm the suite passes; manually, run two quick `/effort <level>` changes back-to-back and reopen `~/.pi/agent/jardopi/effort.json`. Expect: file is valid JSON every time, never a truncated/half-written blob.
- [ ] **T-217 gate is discovered, not hardcoded** — Do: in this repo trigger verify's done-gate (see verify section) and watch which command runs. Expect: it runs `npm run check` (discovered from `package.json` scripts), not a fixed oxlint+tsc+vitest list.
- [ ] **T-217 no-gate handled gracefully** — Do: run `pi` in a throwaway repo with no test/lint scripts and make the agent claim "done" after an edit. Expect: verify reports/handles "no gate found" — it injects nothing and does not error.
- [ ] **T-258 constrained cheapQuery falls back cleanly** — Do: (not directly user-visible) confirm memory auto-capture/dream still distil facts (see memory section) with no malformed-JSON retry storms. Expect: works; note host `pi` currently exposes no structured-output flag, so the feature-detect is false and the Ajv validate-and-retry fallback path is what runs.

### jardopi-jsonheal (T-208)

- [ ] **Heals a double-encoded tool arg** — Do: route to a weak fallback provider (effort-decay to Kimi/MiniMax/DeepSeek) and have it make an `edit`/`ast_edit` call; provoke a truncated structural argument (an object/array slot arriving as a JSON _string_, e.g. `edits: "[{\"oldText\":\"a\""`). Expect: the arg is repaired in place and the tool runs, instead of burning a whole retry turn.
- [ ] **Genuine strings untouched** — Do: have the agent write a file whose `content` legitimately starts with `{` (e.g. a JSON snippet). Expect: content is written byte-for-byte, not "repaired"; already-valid and non-JSON string args pass through unchanged (fail-open).

### jardopi-tasks (T-209)

- [ ] **`/board` themed Kanban** — Do: in a repo with a `tasks/` dir (this repo) run `/board`. Expect: a terminal Kanban painted in the jardopi theme, one column per configured status, one compact card per task (`T-001 !! Title`); any key dismisses.
- [ ] **Blocked task hidden** — Do: ensure a task has an unmet `depends_on` (a dependency not at the terminal status); run `/board` and have the agent run `tasks op:list`. Expect: the blocked task is hidden from both; `list` notes the hidden count; `tasks op:show <id>` still reveals it and names its blockers.
- [ ] **Mixed id prefixes parse** — Do: have the agent `tasks op:show` a `T-`, a `MEM-`, and a `J-…` id (case/zero-pad-insensitive). Expect: all resolve; new tasks created via `tasks op:create` take the config's `idPrefix`.
- [ ] **Native store stays out of the tree** — Do: run `/board` in a repo with no `tasks/` and no `.ordna/`. Expect: a per-repo store is used under `~/.pi/agent/jardopi/tasks/<slug>/`; the working tree is untouched (`git status` clean).

### jardopi-toolresult (T-213)

- [ ] **Oversized dump condensed + reversible** — Do: have the agent read a very large file or run a command with huge output. Expect: the result is condensed to head + tail with an `…[N chars truncated]…` / `[jardopi: …]` marker; then have the agent call `unfold(op:"retrieve", id:<stub-id>)`. Expect: the full original comes back.
- [ ] **Empty-output sentinel** — Do: have the agent run a command that exits 0 with no stdout (e.g. `mkdir -p /tmp/x`). Expect: the result reads `(no output)` — not a blank; real `git log`/`grep`/`cat` output is still shown in full (silent-success is tightly scoped).
- [ ] **grep → counts** — Do: have the agent grep a common token across the repo. Expect: output collapses to per-file filename + match counts, not every raw line.
- [ ] **ANSI/CR scrub on non-rtk output** — Do: have the agent run a `NORTK `-prefixed or piped command that emits ANSI colour / carriage returns. Expect: the escape/`\r` noise is stripped from the model-facing result. (Note: file-skeleton/signature-outline pruning is T-214, deferred — do not expect it here.)

### jardopi-verify (T-218 + T-219; gate from T-217)

- [ ] **Green-lie tripwire** — Do: have the agent run a command that exits nonzero (e.g. `npm run typecheck` on a broken file), then in its final message assert "tests pass / done" without re-running it green. Expect: the turn is blocked with a corrective message; the lie doesn't stand.
- [ ] **Verification receipt on done** — Do: have the agent legitimately finish a small task and claim done. Expect: a compact receipt of commands + exit codes + files changed (assembled from the ledger, no LLM prose).
- [ ] **Outcome-grounded done-gate** — Do: have the agent edit a file and then claim done WITHOUT running the gate. Expect: verify re-runs the discovered gate (`npm run check`) synchronously and blocks on failure; on a done-claim with nothing pending it does NOT re-run.
- [ ] **Test-on-nonzero (silent on green)** — Do: make an edit that breaks the build, let the agent continue without claiming done. Expect: the discovered gate runs bounded once and its output is injected only because it failed; a passing gate injects nothing.
- [ ] **Diagnostics-on-edit (opt-in)** — Do: set `"verify": { "diagnosticsOnEdit": true }` in the active profile, `/reload`, then have the agent make a TS edit that breaks a call site. Expect: the same turn, the new error is appended with its enclosing function and the offending line marked (`> 12 | …`). **Needs:** TS/JS repo. (See known-limitations re first-edit baseline.)

### jardopi-debug (T-239) **Needs: `JARDOPI_JS_DEBUG`**

- [ ] **Launch + breakpoint + inspect** — Do: write a small failing Node script to scratch; have the agent `debug op:break` (file, 1-based line), `debug op:launch` (program), then `debug op:inspect`. Expect: execution stops at the breakpoint and `inspect` lists the frame's scopes/variables.
- [ ] **Logpoint traces without editing source** — Do: have the agent `debug op:trace` a logpoint (`file`, `line`, `message` with `{expr}`) and run the program. Expect: printf-style output is emitted via DAP `output` events and the source file is **unmodified** (`git diff` clean).
- [ ] **On-demand lifecycle** — Do: `debug op:terminate` (or let the program end). Expect: the adapter process exits; no standing debugger before `launch`/`attach`. Missing adapter → a clean isError with an install hint (not a Pi crash).

### jardopi-netpeek (T-240) **Needs: Chromium on `:9222`**

- [ ] **Attach + list** — Do: `open -a "Google Chrome" --args --remote-debugging-port=9222`, open a page that fires XHRs, then have the agent run `netpeek op:attach` → `netpeek op:list`. Expect: a compact table of requests (`id method status size host path`), ~10 tokens/row; filterable by method/host/path/status with `limit`.
- [ ] **Get body** — Do: `netpeek op:get <id>`. Expect: full request + response including the body (base64 decoded, binary flagged not dumped).
- [ ] **cURL with credentials redacted** — Do: `netpeek op:curl <id>` on a request carrying a Cookie/Authorization header. Expect: a structurally complete, runnable cURL where credential **values** show as `[redacted]` (fill your own to replay).
- [ ] **HAR fallback (no live browser)** — Do: export a HAR from DevTools "Export HAR", then `netpeek op:har <file>` and `op:list`/`op:get`/`op:curl`. Expect: same reads from the file, no CDP connection. (See known-limitations re the live-browser path.)
- [ ] **No-port hint** — Do: `netpeek op:attach` with no browser on 9222. Expect: it prints the exact per-OS launch command for the Chromium browsers it detected — nothing hardcoded to one browser.

### jardopi-caveman (T-263)

- [ ] **Prose compresses, code/identifiers do not** — Do: set `"caveman": { "output": true }` in the active profile, `/reload`, then have the agent produce a reply mixing prose with a fenced code block, an inline `backtick` span, a file path, and a `foo.ts:42` line reference. Expect: on the next turn the persisted assistant message has terse prose (articles `the`/`an` and hedge fillers like `just`/`really` dropped) while the code span, path, identifiers, and line numbers pass through byte-for-byte. Off by default; there is no command — the profile field is the only switch.

### jardopi-web (T-246)

- [ ] **search-then-extract (`op:research`)** — Do: have the agent run `web op:research` with a query and `topK:3`. Expect: full content for the top-3 hits in one call, plus the remaining hits as plain snippets. **Key-free** (no API keys anywhere).
- [ ] **Tiered fetch escalation** — Do: `web op:fetch` a plain static HTML page. Expect: plain HTTP only (no browser). Then fetch a known SPA/anti-bot page. Expect: it escalates to the headless tier only if Crawl4AI is already provisioned (else returns the plain page + a note), and the SPA host is remembered in `~/.pi/agent/jardopi/web/spa-domains.json`.
- [ ] **llms.txt preference** — Do: `web op:fetch` a root URL of a site that publishes `/llms.txt`. Expect: the curated manifest is returned instead of the scraped homepage; `llmsTxt:false` forces the raw page.
- [ ] **`op:map` sitemap inventory** — Do: `web op:map` a site with a sitemap. Expect: a bounded, deduped URL list (`limit` default 50) discovered via explicit sitemap / `robots.txt` `Sitemap:` / `/sitemap.xml`, without fetching the pages.

### jardopi-swagger (T-247) **Needs: an OpenAPI base URL**

- [ ] **Autodiscovery** — Do: have the agent run `swagger op:load` with `url:<baseURL>` and `discover:true` (no explicit spec path). Expect: the spec is resolved via RFC 8631 `service-desc`/`describedby` `Link` header, else `/openapi.json`|`/openapi.yaml`|`/swagger.json`, normalized to 3.1, and loaded.
- [ ] **Cheap queries after load** — Do: `swagger op:list-endpoints`, `op:describe-endpoint`, `op:get-schema`. Expect: list ops return names/summaries only; detail ops resolve `$ref` one level and emit deeper refs as links (circular-safe).

### jardopi-mysql (T-248) **Needs: a `dev-*` MySQL connection**

- [ ] **Destructive-write guard** — Do: have the agent run `mysql op:query` with `DELETE FROM t` (no WHERE) or an `UPDATE` with no WHERE. Expect: a specific refusal (loudest for missing-WHERE: "would affect EVERY row") — the tool is permanently read-only, so this is a louder refusal, never a gated write.
- [ ] **EXPLAIN cost tree** — Do: `mysql op:explain` a SELECT. Expect: an indented `EXPLAIN FORMAT=TREE` cost tree (ASCII markers). Then `mysql op:explainAnalyze`. Expect: adds actual rows and flags 10x est-vs-actual `SKEW` and `FULL SCAN`.
- [ ] **Cost-budget gate** — Do: set `"costBudgetRows": 10000` in `~/.pi/agent/jardopi/mysql.json`, then `mysql op:query` a full-table-scan SELECT over a big table. Expect: a pre-flight `EXPLAIN` refuses it before running, unless the call passes `acceptCost:true`. Absent/`0` = no pre-flight (default). (See known-limitations re join-product estimate, T-267.)

### jardopi-code-intel (T-249) **Needs: TS server (bundled); other langs on demand**

- [ ] **hover** — Do: `code_intel op:hover` at a symbol (0-based line/character). Expect: type + doc at that position.
- [ ] **code-actions apply** — Do: `code_intel op:code-actions` to list server quick-fixes, then again with `actionIndex` to apply one. Expect: the fix is applied (resolved first if the server requires it).
- [ ] **rename-preview counts sites** — Do: `code_intel op:rename-preview` on a symbol. Expect: it reports the number of sites/files a rename would touch and writes nothing; `op:rename` then actually propagates (imports included).
- [ ] **pull-diagnostics / symbols / inlay-hints** — Do: `code_intel op:pull-diagnostics` on a file, `op:symbols` fuzzy project-wide, `op:inlay-hints` for a range. Expect: each returns results, or a clear "capability not advertised" error.
- [ ] **Dynamic non-TS server** — Do: open a Python (or Rust/Go) file and run a `code_intel` op on it (set `JARDOPI_PY_LSP` if needed). Expect: its own server attaches on demand, one process per server key; a missing server returns an install hint, not a crash. (See known-limitations re crashed-server eviction, T-267.)

### jardopi-codegraph (T-250)

- [ ] **Dead-symbol detection** — Do: add an exported function with zero callers, then have the agent run `codegraph op:dead-symbol`. Expect: the zero-caller export is flagged (no knip dependency; callable kinds, entry points included).
- [ ] **Repo-map on demand** — Do: `codegraph op:repo-map` with a `budget` (~1000 tokens) and optional `focus`. Expect: a PageRanked signature map binary-searched to fit the budget, focused toward files in play — and it only runs when asked (never auto-injected; standing tokens stay zero).

### jardopi-checkpoint (T-251)

- [ ] **`/undo` is files-only + honest** — Do: let the agent make edits this turn, then run `/undo`. Expect: the working tree reverts to the pre-turn snapshot and the notice says plainly "reverted files … conversation not rewound." Before any turn: "nothing to revert."
- [ ] **Auto intent labels** — Do: after a few edits, have the agent run `checkpoint op:list`. Expect: newest-first `index shortid intent-label`, where the label is op-derived (e.g. `write`, `ast_edit apply`) — an action timeline with zero user effort.
- [ ] **Named label navigable** — Do: `checkpoint op:snapshot` with `label:"before-refactor"`, make changes, then `checkpoint op:restore ref:before-refactor mode:files`. Expect: the working tree is restored to that labeled snapshot.

### jardopi-redact (T-252)

- [ ] **Entropy signal catches an unnamed secret** — Do: have the agent read a file containing a bare high-entropy base64/base32-class token (letter+digit, ~20+ chars) with no secret-shaped key. Expect: it's masked as `[redacted:…]`. Control: a git SHA in `git log` is NOT masked (bar sits above hex/decimal).
- [ ] **Session secret-memory** — Do: have the agent read a secret on line 10, then reference the same value later (line 400) in output with no secret-shaped key. Expect: the recurrence is auto-redacted for the whole session (only a SHA-256 hash is remembered, never plaintext).
- [ ] **Allowlist suppresses a known-safe value** — Do: add a value to `~/.pi/agent/jardopi/redact-allowlist.json` (`{"values":[...]}`), `/reload`, have the agent read it. Expect: it passes through un-masked, authoritative over every signal including core masks.

### jardopi-prompt (T-260)

- [ ] **AGENTS.md read by default** — Do: put a fixture `AGENTS.md` in the repo root with a distinctive rule; start a session and ask the agent what project rules it sees. Expect: the `AGENTS.md` content is injected (once per session).
- [ ] **CLAUDE / GEMINI / CODEX picked up** — Do: add `CLAUDE.md`, `GEMINI.md`, `CODEX.md` each with a distinctive line; new session. Expect: all present files are merged into the injected rules, nearest-last, deduped so each rides once. (See known-limitations re exact-mirror dedup, T-267.)

### jardopi-bash-timeout (T-265)

- [ ] **Timeout kill surfaces a retry hint** — Do: have the agent run a command that exceeds the cap (e.g. a `bash` call with `timeout: 1000` on a `sleep 5`, or a runaway with no timeout hitting the 120s default). Expect: on the SIGKILL, the result appends `killed at Ns cap — re-run with a longer timeout (profile bashTimeout)` instead of a silently-dead command.

### jardopi-rtk (T-204)

- [ ] **Missing binary → raw run + one-time notice** — Do: with `pi` closed, rename rtk (`mv "$(which rtk)" "$(which rtk).bak"`), start a fresh `pi`, run `ls`. Expect: the command runs raw (correct output) and a single "rtk unavailable" notice appears — not an ENOENT failure on every call. Restore the binary after. (Probe is once-at-init; see known-limitations re mid-session ENOENT, T-267.)
- [ ] **Present binary unchanged** — Do: with rtk present, run a bash command and check `rtk gain --history`. Expect: the command was proxied through rtk as normal; `NORTK <cmd>` bypasses and logs to `~/.pi/agent/jardopi/logs/rtk-bypass.log`.

### jardopi-tool-pair-guard (T-205)

- [ ] **Dangling tool-CALL stripped on interrupt** — Do: have the agent start a slow tool call (e.g. `bash sleep 30`), press Esc to interrupt mid-call, then send a new message. Expect: the next turn proceeds with no provider 400 about an unmatched tool_call — the orphan call was dropped from context. Zero standing tokens on healthy contexts.

### jardopi-scratch (T-206)

- [ ] **Stale scratch dirs swept on session_start** — Do: create a fake old dir with a backdated mtime under `~/.pi/agent/jardopi/scratch/` (e.g. `mkdir ...scratch/old-sess && touch -t 202601010000 ...scratch/old-sess`), then start a fresh `pi`. Expect: the old dir is removed and today's session dir is kept; the sweep never touches the repo.
- [ ] **TTL is tunable** — Do: set `JARDOPI_SCRATCH_TTL_DAYS=1` (env wins) or `"scratch": { "ttlDays": 1 }` in the profile; repeat the sweep. Expect: the cutoff honors the override (default 7 days). `JARDOPI_SCRATCH_KEEP=1` keeps the current session dir on exit.

### jardopi-subagents (T-207)

- [ ] **node_modules symlink stripped before merge** — Do: spawn a worktree child (`agent op:spawn` with `worktree:true`) that symlinks `node_modules` and edits a file, then `agent op:merge <id>`. Expect: the edit merges in and the real `node_modules` deps are NOT deleted (the committed symlink is detected and stripped pre-merge). Verify deps still resolve after.

---

### jardopi-goal (T-223)

- [ ] **Goal set + continuation loop** — Do: `/goal <text>` (optionally with success criteria). Expect: the goal pins to the footer and immediately starts a turn; while active every `agent_settled` re-engages the agent until cleared. Bare `/goal` shows the active goal; `/goal clear` (or `/goal done`) marks it met. The `goal` tool (`op: write|read|clear`) shares the same state.
- [ ] **Goal survives compaction (T-223)** — Do: set a goal, then force a compaction (fill context toward the cut, or have the agent call `compact op:now`). Expect: a `session_compact` handler re-injects the goal so it stays active and shown in the footer after the lossy summary — it does not die in the summary.

## Part B — Existing extensions (regression sweep)

### jardopi-anthropic-billing **Needs: Claude Pro/Max account (interactive login)**

- [ ] **OAuth login + streamed reply** — Do: unset `ANTHROPIC_API_KEY`, `/logout` any api_key anthropic entry, `/login` → **Claude Pro/Max (jardopi)**, finish the browser/paste flow; select Claude Opus 4.8 and send a prompt. Expect: a streamed reply with no 401/403; a 403 mentioning "OAuth"/"Claude Code" means identity headers are wrong.
- [ ] **Token stores + refresh** — Do: `ls -l ~/.pi/agent/jardopi/anthropic-oauth/tokens.json` (expect `-rw-------`); edit both that and `~/.pi/agent/auth.json` to `"expires": 1`, send another prompt. Expect: it succeeds and `expires` is rewritten forward (jardopi refreshed and re-persisted).
- [ ] **Subscription billing** — Do: send a few prompts. Expect: usage shows in the claude.ai subscription window; no matching charges on console.anthropic.com.
- [ ] **Cache-break attribution (opt-in)** — Do: set `"cacheAttribution": true` in the active profile, `/reload`, run a few turns then mutate history / switch model. Expect: one display-only transcript line per completed request naming the verdict (`cache-hit`, `system-change`, `model-switch`, …) with real cache-read/write dollar impact; off = zero overhead.

### jardopi-applypatch

- [ ] **apply_patch active only for OpenAI/Codex** — Do: with an OpenAI/Codex model active, have the agent edit a file via an `apply_patch` envelope (`*** Begin Patch` … `*** End Patch`). Expect: the patch applies (add/update/delete). With a non-OpenAI model, `apply_patch` returns a short note deferring to `edit` (hashline) — not a third edit tool.
- [ ] **Malformed patch → clean error** — Do: feed a malformed envelope. Expect: an `ApplyPatchError` surfaced as an isError result, no crash.

### jardopi-ask

- [ ] **Structured question board** — Do: have the agent call `ask_user` with 1–4 questions, each with 2–4 labeled options. Expect: a themed anchored board (in place of the editor, not a floating pane); Tab/arrows move, Space toggles multiSelect, Return confirms; an auto "Other" free-text row exists; a "(Recommended)" option is first.
- [ ] **Headless degrade** — Do: run the same via a non-TUI/headless path. Expect: it auto-selects each question's first (recommended) option and says so in the result.

### jardopi-ast-edit **Needs: `sg` on PATH**

- [ ] **search / preview / apply** — Do: have the agent run `ast_edit op:search` with a pattern, then `op:preview` with a `--rewrite`, then `op:apply`. Expect: search returns `file:line:col`; preview prints a dry-run diff and writes nothing; apply writes the rewrite and returns a changed-files summary.
- [ ] **Missing binary hint** — Do: temporarily hide `sg`. Expect: a clean isError with an install hint, no crash.

### jardopi-atlassian **Needs: Atlassian cloud account**

- [ ] **Zero-config login** — Do: run `/atlassian` while logged out. Expect: it auto-runs the mcp-remote OAuth 2.1 flow (DCR + browser PKCE) minting a read-only, audience-bound token; logged in, it shows status. Tokens in `~/.pi/agent/jardopi/atlassian/tokens.json` (`0600`).
- [ ] **Read op** — Do: have the agent run `atlassian op:jira_search` (JQL) or `op:confluence_search` (CQL). Expect: compact summaries (≤25 rows, clipped), framed as a bordered card with the full payload behind `ctrl+o` — never a raw JSON dump.
- [ ] **Write is step-up gated** — Do: run `/atlassian --write` to re-auth with write scopes, then `atlassian op:create_issue`. Expect: writes are refused until the step-up; `/atlassian logout` clears tokens. (See known-limitations re live-endpoint piloting.)

### jardopi-cc-seed **Needs: local Claude Code credentials**

- [ ] **Seed from Claude Code, with confirm** — Do: ensure `auth.json` has no anthropic entry and `~/.claude/.credentials.json` exists (or set `JARDOPI_CC_CREDENTIALS`); start a new session. Expect: a UI confirmation prompt; on approval, `{type:"oauth",...}` is merged and "anthropic auth seeded from Claude Code" notifies. It never seeds silently, never overwrites an existing anthropic entry; missing/malformed creds = silent no-op.

### jardopi-compaction

- [ ] **Tool-result middle-out truncation** — Do: have the agent produce a >8000-char tool result. Expect: it's truncated keeping head + tail around an `…[N chars truncated]…` marker.
- [ ] **Model-driven self-compaction** — Do: have the agent call `compact op:now` (optional `instructions`). Expect: a summarize-from-here at a boundary; nothing in-flight is clipped. A ~85% late-zone nudge appears once when fill enters the zone.
- [ ] **Auto cut point + backstop** — Do: fill context toward the per-model cut. Expect: auto-compaction triggers at the cut; past 0.95 it forces even while one is pending; the 3-attempts/2-min circuit breaker halts loops.
- [ ] **Segments recovery (opt-in)** — Do: set `"compaction": { "segments": true }`, `/reload`, trigger an auto-compaction. Expect: per-segment markdown files under `~/.pi/agent/jardopi/compaction/segments/<session>/` and the summary carries their paths as pointers the agent can re-read on demand.

### jardopi-context

- [ ] **`/context` composition + spend** — Do: run `/context`. Expect: a two-view board — composition (system / instructions / skills / tool defs / history / autocompact buffer / free) and spend ranking (per-turn cost, subscription turns $0; per-subagent cost). `v` toggles view, Enter drills in, Esc dismisses.
- [ ] **`/context spend` fast-path + tool** — Do: run `/context spend`; separately have the agent call `context_report op:spend`. Expect: the command jumps straight to spend; the tool returns the same data collapsed/expanded.

### jardopi-effort

- [ ] **`/effort` picker + persist** — Do: run `/effort` (bare). Expect: an anchored picker of levels the current model supports, current preselected, profile default marked `(default)`. Pick one; restart `pi`. Expect: the choice persisted (`~/.pi/agent/jardopi/effort.json`) and re-applied.
- [ ] **Fast-path + clamp** — Do: `/effort high`. Expect: notify `effort: high (saved to profile <name>)`; an invalid level notifies at error; Pi re-clamps to the model's ceiling.

### jardopi-fff

- [ ] **Fuzzy file find ranked** — Do: have the agent run `fff` with a loose query (e.g. `usrctl`). Expect: ranked repo-relative paths, best/basename match first; `.git`/`node_modules`/`dist`/dotdirs excluded; `limit` respected; symlinks not followed.

### jardopi-hashline

- [ ] **Anchored edit round-trip** — Do: have the agent run `edit op:anchors` on a file (lists `hash L# text`), then `op:replace`/`op:insert`/`op:delete` by anchor hash. Expect: the edit applies and returns fresh anchors for the touched region (no re-read needed for chained edits).
- [ ] **Stale anchor + ambiguity** — Do: edit with an outdated anchor, and separately target text that appears twice. Expect: a stale anchor returns nearest candidate anchors (not a blind not-found loop); ambiguity requires an explicit `occurrence`.

### jardopi-inclean

- [ ] **Filler-compress + ANSI-strip on input** — Do: type an interactive message mixing filler ("just really basically fix the bug") with a fenced code block and some ANSI/`\x1b[` escape noise from a terminal paste. Expect: the outgoing message drops the filler words from prose while leaving the code block verbatim and strips the escape bytes; it's deterministic (cache-safe) and only rewrites the newest interactive message. Disable filler-compress with `"inclean": { "filler": false }` in the profile (ANSI-strip has no switch).

### jardopi-kimi-oauth **Needs: Kimi account (optional)**

- [ ] **Subscription login** — Do: `/login kimi-coding` and finish the RFC-8628 device-code flow. Expect: Kimi runs on the subscription (OpenAI-compat `api.kimi.com/coding/v1`), identity presents as the official Kimi Code CLI (never `jardopi`), `$KIMI_API_KEY` remains a pay-per-token fallback. (Refresh path is unverified — re-login if it fails.)

### jardopi-mcp **Needs: an MCP server in the active profile**

- [ ] **Profile-gated connect + namespaced tools** — Do: add a server to `profile.mcp` in the active profile JSON, `/reload`; have the agent call `<server>__<tool>`. Expect: the tool routes to that server's `tools/call`. A server absent/`enabled:false`/gated by `profiles:[...]` surfaces nothing.
- [ ] **`/mcp` status** — Do: run `/mcp`. Expect: active connections with tool counts, inactive servers with the reason (`disabled`/`gated`/`malformed`), failed-to-start with the error; nothing configured → it prints the `profile.mcp` shape.

### jardopi-memory

- [ ] **add / search / forget** — Do: have the agent `memory op:add` a note, `op:search` by meaning, `op:forget <id>`. Expect: recall by meaning (bge-small + sqlite-vec at `~/.pi/agent/jardopi/memory/memory.db`), project-scoped by default; `/memory` lists recent, `/memory <query>` searches, `/memory forget <id>` deletes.
- [ ] **Auto-injection each turn** — Do: after adding a relevant note, start a new turn on a related topic. Expect: top-k relevant notes (above the 0.35 floor) are prepended automatically, hybrid-scored (0.7 vector + 0.3 BM25, source weight, recency decay).
- [ ] **Boundary auto-capture (opt-in)** — Do: set `"memory": { "autoCapture": true }`, `/reload`, hold a session that establishes durable facts (conventions/commands/decisions), then exit. Expect: on shutdown a cheap-LLM pass distils ≤12 facts (≤240 chars), de-dupes (cosine ≥0.92) and stores them; any failure is a safe no-op.
- [ ] **Dream consolidation (opt-in)** — Do: set `"memory": { "dream": true }`; after ≥4h and ≥3 sessions since last run, exit. Expect: near-duplicate facts cluster/merge into one (forward-write before prune — no data loss), gated by the lock file; rare and cheap.
- [ ] **Post-compaction re-search (opt-in)** — Do: set `"memory": { "reSearch": true }`, trigger a compaction. Expect: recovered relevant notes are re-injected next turn.

### jardopi-minimax-oauth **Needs: MiniMax account (optional)**

- [ ] **Coding Plan login** — Do: `/login minimax` and finish the PKCE user-code flow. Expect: MiniMax runs on the subscription via the OpenAI-compat `api.minimax.io/v1` endpoint (no `reasoning_content` leak into visible output); identity is the official Coding Plan client id (never `jardopi`); `MINIMAX_API_KEY` fallback with an accidental `oauth:` prefix stripped. (Refresh unverified — re-login if it fails.)

### jardopi-openrouter **Needs: OpenRouter model in registry**

- [ ] **Per-model provider pin** — Do: run `/provider`, pick an OpenRouter model, pick an upstream provider (type-to-filter both pickers). Expect: subsequent requests for that model inject `provider:{only:[slug],allow_fallbacks:false}`; other models/providers are untouched.
- [ ] **Fast-path + clear** — Do: `/provider <model> <slug>` to set, `/provider <model>` to clear. Expect: pins persist in `~/.pi/agent/jardopi/openrouter/routing.json`; with zero pins the extension is a pure no-op.

### jardopi-permissions

- [ ] **Catastrophic floor is non-negotiable** — Do: in the `personal` profile (blanket allow) have the agent attempt `rm -rf` on a risky path, `git push --force`, or `curl … | sh`. Expect: a hard deny `blocked by jardopi safety floor: …` even under blanket allow.
- [ ] **Semantic bash guard** — Do: attempt a wrapped/chained danger (`sudo`, `bash -c "…"`, `$(…)`, `&&` chains). Expect: the command is tokenized/unwrapped and each segment checked; an explicit deny hard-blocks even wrapped.
- [ ] **Work profile deny globs** — Do: switch to `work` and attempt `git commit`/`mysql`/etc. Expect: denied by first-match glob (prefix-robust against `git -C path …`); reads/edits/other shell still run with no prompt.
- [ ] **`/permissions` edit + `/fuckit`** — Do: run `/permissions` to add/toggle/remove a rule; run `/fuckit on`. Expect: full-file ruleset rewrite; `/fuckit on` shows a warning, bypasses the entire gate session-scoped (off by default, resets each session), mirrored to a `jardopi.fuckit` entry for the statusline.

### jardopi-profile

- [ ] **`/profile` switch re-applies domains** — Do: run `/profile <name>` (or pick in the board). Expect: a clean `ctx.reload()` that re-applies extensions gate / skills / mcp / model / effort / permissions / theme; the change persists across restart.
- [ ] **Editor writes land in JSON** — Do: open `/profile` → a profile → toggle an extension / change model. Expect: the write persists straight to the profile JSON; a `/reload` hint appears if the extension gate drifted.
- [ ] **reset to defaults (escape hatch)** — Do: `/profile` → `reset to defaults` → pick a domain, confirm. Expect: the on-disk target is renamed to a timestamped `.bak-…` (never deleted); this profile is re-seeded immediately, roster/rulesets on next `/reload`.

### jardopi-queue

- [ ] **Type-while-working two lanes** — Do: `/q on`; while the agent streams, type a steer line and a `>>`-prefixed follow-up line. Expect: the steer lands at the next turn boundary, the follow-up waits until the run settles; lane depths show in the status pill.
- [ ] **Manage** — Do: `/q` (list), `/q cancel <n>`, `/q clear`, `/q off`. Expect: list shows queued input; cancel drops the nth; clear empties both; default is off. A message the host never confirms is re-prepended, never silently dropped.

### jardopi-report

- [ ] **File + triage board** — Do: `/report something is wrong` (instant, no interruption); then bare `/report`. Expect: the report captures session context (repo/branch/cwd/model/timestamp) to `~/.pi/agent/jardopi/reports/reports.jsonl`; the board lets Enter view, `y`/`c` copy-all-and-archive, `n` new, `d` delete, `a` archived view.

### jardopi-sessions

- [ ] **`/exit` and `/history`** — Do: run `/history`, pick a past session. Expect: a board of this project's prior transcripts (most recent first) resumes the chosen one via `switchSession`. `/exit` cleanly shuts down (alias of `/quit`).
- [ ] **Auto session-naming** — Do: start a new unnamed session and complete the first turn. Expect: a 3–6 word title is set once via a cheap model (never renames a user-named session; skips silently if no cheap model reachable).

### jardopi-skills

- [ ] **`/skills` toggle picker** — Do: run `/skills`. Expect: a toggle picker (one row per skill, enabled/disabled + source/trust/manual), Enter toggles for the active profile and reopens; Esc closes; a single `/reload` applies. `/skills on|off` is the global switch.
- [ ] **Per-profile enable/disable** — Do: `/skills disable <name>`, `/reload`. Expect: the skill drops out of the `<available_skills>` prompt block (persisted in the active profile's `skills`); `disable-model-invocation` skills stay invokable via `/skill:<name>`.
- [ ] **Untrusted project root gated** — Do: open an untrusted clone with a `.pi/jardopi/skills/` skill. Expect: its project skills are not read/listed/expanded (the listing says so).

### jardopi-slashguard

- [ ] **Unknown command cancelled with suggestion** — Do: type `/altassain login`. Expect: the turn is cancelled (text never reaches the model) and a warning notifies "unknown command /altassain — did you mean /atlassian?". Valid `/template` and `/skill:x` pass through; prose/paths like `/usr/bin` are never treated as commands.

### jardopi-slop

- [ ] **`slop op:scan` + card** — Do: have the agent run `slop op:scan` on the repo/a diff. Expect: flagged items (`file:line` + `ruleId`) plus applicable rules with fix guidance, rendered as a bordered card (collapsed ≤2 lines, `ctrl+o` expands); frontend tropes don't fire on a backend TS repo.
- [ ] **`/slop` board dispatches, never edits** — Do: run `/slop`, Space-select rows, Enter → choose this-session or background subagent. Expect: the fix is dispatched to the agent via a turn; the board itself edits nothing; bare Enter drills into the flagged snippet.

### jardopi-statusline

- [ ] **Live two-line footer** — Do: observe the footer during a turn. Expect: line 1 cells — model + effort ▏ `ctx N%` (color thresholds) ▏ tps ▏ git branch/`↑N`/diff stats ▏ profile ▏ active agent ▏ subagents pill; line 2 — `$cost` (OAuth turns $0) · `cache N%` · ↑/↓ session tokens · per-provider usage bars · elapsed · CPU/MEM · goal · cwd. Self-refreshes ~1s.
- [ ] **Header wordmark + working indicator** — Do: start a TUI session; run a tool. Expect: the JARDO/PI block wordmark header; an amber-pulse working indicator streaming the running tool (`Reading manager.ts · 12s`), restored at turn_end.
- [ ] **Tempo line (opt-in)** — Do: set `"statusline": { "tempo": true }`, `/reload`, stream a reply. Expect: `ttft 420ms · gen 78 tok/s` (degrades to `—` if the host buffers updates into one lump).

### jardopi-tools

- [ ] **Compact cards for built-ins** — Do: have the agent run `read`/`grep`/`bash`/`edit` etc. Expect: each renders as a rounded bordered card (glyph + name + status + target + summary + `· 0.3s`), collapsed ≤3 lines, `ctrl+o` expands to full diff/output. Model's tool surface stays seven (zero added tokens); `edit` keeps hashline's own rendering (SKIP set).

### jardopi-view

- [ ] **`md` tool renders inline** — Do: have the agent call `md` with a `file` path or raw `content`. Expect: inline themed markdown (headings, code, lists, tables, links) instead of raw `##`. No-UI mode returns plain markdown.
- [ ] **`/md <file.md>`** — Do: run `/md README.md`. Expect: a display-only rendered entry that never re-enters model context and never triggers a turn; big files collapse to a 20-line preview with an expand hint.

### jardopi-xai-oauth **Needs: xAI/Grok account (optional)**

- [ ] **Grok subscription login** — Do: `/login` and pick the xai provider; finish the RFC-8628 device-code flow (user code + URL print for SSH/headless). Expect: Grok runs on the subscription (existing models kept), identity presents as `grok-cli/*` (never `jardopi`), host-pinned to `*.x.ai`.

---

## Part C — Second batch (Waves 6–9: new extensions + new features)

### jardopi-authnote (T-234)

- [ ] **Auth-reality note (model-only)** — Do: start `pi` with at least one provider authed. Expect: no user-visible clutter; the model silently receives a one-line note of which providers are usable on this box (steers routing). Unauthed providers are omitted.
- [ ] **OAuth-expiry banner** — Do: start a session when an OAuth token is expired or within ~15 min of expiry. Expect: a user-facing `warning` notify naming the expiring provider. A fresh token or an api-key provider produces no banner.

### jardopi-digest (T-262)

- [ ] **Since-last-session digest** — Do: make a few git commits, quit `pi`, reopen it in the same repo. Expect: a session-start notify summarizing what changed since your last session (commits/files). A repo with no new commits stays quiet.

### jardopi-drift (T-227) **Opt-in: profile `drift.enabled`**

- [ ] **Detour nudge (zero-LLM)** — Do: enable `drift`, then have the agent make many `read`/`grep` calls in a row with no edit (past the detour threshold, default 12). Expect: a one-line "restate the plan or ask" nudge appended to a read result; rate-limited and suppressed at night.
- [ ] **Off by default** — Do: with no `drift` config, run a normal session. Expect: nothing fires (the classifier is opt-in and never runs headless).

### jardopi-loopguard (T-233) **Budget: profile `loopguard.budgetUsd`**

- [ ] **Repeat-cycle block** — Do: have the agent run the exact same non-read command (e.g. `npm test`) enough times to hit the limit. Expect: the repeat is blocked with a "result already in your transcript" reason. A repeated `read`/`grep` of the same path is NOT blocked (read-family is exempt).
- [ ] **Budget breaker** — Do: set `loopguard.budgetUsd` to a low metered cap, run until session spend reaches it (OAuth/subscription turns count as $0). Expect: tool calls pause with a budget-reached message.

### jardopi-scope (T-226)

- [ ] **Read-before-edit block** — Do: have the agent edit/write a file that exists on disk but was NOT opened via `read` this session. Expect: hard block. Reading it first (or a brand-new file) is allowed.
- [ ] **Blast-radius gate** — Do: have the agent attempt a batch touching >4 files or ~150+ lines. Expect: one gate with "N files, ~M lines, touches auth/db/config"; a deliberate repeat proceeds (acknowledge-then-proceed).

### jardopi-doctor (T-238)

- [ ] **`/doctor` health report** — Do: run `/doctor`. Expect: a read-only rollup of auth reality, cheapQuery reachability, rtk, MCP, profile/state, gate discovery, and scratch — each ok/warn/fail, worst-health-wins overall. No mutation, no network.

### jardopi-versiondrift (T-235)

- [ ] **Version/capability drift banner** — Do: (fires on change) run after a Pi version bump, or delete `~/.pi/agent/jardopi/versiondrift/state.json` and reopen. Expect: a one-line banner when the `pi --version` or capability fingerprint differs from last seen; an absent expected capability escalates to a `warning`. Unchanged = silent.

### jardopi-playbook (T-224) **Opt-in: profile `playbook.enabled`**

- [ ] **Trigger→inject** — Do: enable `playbook`, then have the agent read/touch a `Dockerfile`. Expect: a terse "Docker gotchas" playbook is appended to that tool result, once per session. A path matching no trigger, or the ext off, injects nothing.

### jardopi-notify (T-244) **Profile `notify` (+ optional `notify.ntfy`)**

- [ ] **Turn-end banner** — Do: enable `notify`, run a turn longer than `minSeconds` (default 30s), tab away. Expect: a native desktop banner when it finishes. A short turn stays silent; a headless/subagent context never notifies.
- [ ] **ntfy push (optional)** — Do: set `notify.ntfy` (server+topic), finish a long turn. Expect: a push to your ntfy topic. Off by default.

### jardopi-plumber (T-261)

- [ ] **Query a big blob as SQL** — Do: point the agent at a large/nested JSON or CSV (file path preferred) via `plumber op:load`, then `plumber op:query` with `SELECT cols WHERE … LIMIT …`. Expect: only the matching rows return; the huge source never enters context. `op:schema` lists columns without emitting data.
- [ ] **Bounds + clean errors** — Do: load something over the caps (64 MiB / 200k rows) or malformed. Expect: a clean tool error, not a crash.

### jardopi-plan (T-231)

- [ ] **Editable plan → task list** — Do: run `/plan` for a multi-step task; the agent drafts a numbered plan. Edit/add/delete steps inline, then approve. Expect: NOTHING is written before approval; on approve, each step becomes a task (in `tasks/` or `~/.pi`, matching `/board`'s store). Cancel writes nothing.

### jardopi-osc (T-257) **Opt-in: profile `osc.*`; supporting terminal**

- [ ] **Clickable file:line (OSC 8)** — Do: on a hyperlink-capable terminal (WezTerm/kitty/iTerm2) enable `osc`, have the agent print in-project `path:line`. Expect: it renders as a clickable link to source. Unsupported terminal / off = plain text (no stray escapes).
- [ ] **Progress + marks (OSC 133/9;4)** — Do: run a long op. Expect: dock/taskbar progress during it and prompt/turn marks in scrollback. On an unsupported terminal every path no-ops.

### jardopi-stdin (T-245)

- [ ] **Pipe into context** — Do: `cat error.log | pi` (or any `cmd | pi`) in a TUI. Expect: the piped text is ingested as the first turn's input (capped at 128 KB, truncation noted). An interactive (non-piped) session is unaffected; rpc/json/print modes no-op.

### jardopi-cacheaudit (T-259)

- [ ] **`/cacheaudit`** — Do: run `/cacheaudit`. Expect: a report flagging volatile content (dates, modes, uuids, usernames, unstable tool order) sitting in the cacheable prefix, with a move-to-tail recommendation; a clean prefix passes. Zero-LLM; the passive per-session scan is opt-in (`cacheaudit.auto`).

### jardopi-sandbox (T-228) **macOS only; opt-in: profile `sandbox`**

- [ ] **Shadow dry-run (report-only)** — Do: set `sandbox` mode `shadow`, have the agent run a bash command that writes outside cwd. Expect: a "wanted to write outside the workspace" report, ZERO blocking.
- [ ] **Enforce (real kernel)** — Do: set mode `enforce`, have the agent write outside cwd/trusted-folders. Expect: the write is denied by `sandbox-exec` (in-cwd writes still work). `YOLO ` prefix bypasses for that one command only (never persisted, logged).
- [ ] **Non-macOS no-op** — Do: on Linux/Windows, enable `sandbox`. Expect: complete no-op — commands unchanged, no notifications.

### jardopi-l6test (T-236)

- [ ] **Identity self-test on upgrade** — Do: (fires on `pi --version` change) after a Pi bump, make a request on each authed provider. Expect: nothing if identity is intact; a loud `warning` + audit entry if any provider's first-party UA broke, went missing, or contains `jardopi`/`pi-coding-agent`. Never logs a token value.

### jardopi-memory — failure memory (T-222)

- [ ] **Known-bad recurrence hint** — Do: let the agent run a command that fails, then a different command that fixes it (pairs at the session boundary). In a later session, propose the same known-bad command. Expect: one terse "this failed before; last time X worked" hint before it runs (never blocks). A novel command injects nothing.

### jardopi-permissions — quarantine (T-229) + approval ergonomics (T-243)

- [ ] **Untrusted-content quarantine** — Do: have the agent read a web page or call an MCP tool, then attempt `git push` / `curl … | sh` / an external-send MCP tool. Expect: the egress is blocked as a quarantine ("prompt-injection/exfil defense"); local reads/edits stay allowed. Clear it with `/permissions rearm`; auto-resets next session.
- [ ] **Approval posture** — Do: set `approval.posture` to `autopilot`. Expect: known-safe local commands (ls/cat/npm test/git status…) and in-cwd `autoApprove` glob edits fast-path WITHOUT a prompt — but `rm -rf`, `git push`, `curl`/`http`/`aws`/`dig`, out-of-cwd writes, and any unrecognized binary STILL prompt (the catastrophic + egress floor holds under every posture).
- [ ] **Denial learns** — Do: deny the same action twice. Expect: it compiles a standing deny (deny-only; never auto-approves later). `/permissions forget` clears it. `/fuckit` remains the only total bypass.

### jardopi-verify — citations (T-220) + incident-brief (T-241)

- [ ] **Stale citation nudge** — Do: after edits, have the agent cite a `path:line` that no longer exists (missing file or line past EOF). Expect: a soft nudge flagging the stale citation (never blocks; rate-limited/night-gated; cwd-scoped).
- [ ] **Incident brief on red** — Do: trigger a failed gate (see verify Part A). Expect: the failure renders as failing-output tail + a `git diff --stat` churn summary + changed-file pointers, hard-clamped — never a raw diff dump.

### jardopi-mcp — diet + validation + audience (T-254/255/256) **Needs: MCP server**

- [ ] **resource_link diet** — Do: call an MCP tool that returns an oversized result (needs `unfold` active). Expect: it's parked to a compact handle you can `unfold`, not inlined; small results untouched.
- [ ] **outputSchema warn-only** — Do: call an MCP tool whose result violates its declared `outputSchema`. Expect: one `warning` notify, but the result still passes through unchanged (never rejected).
- [ ] **Audience binding** — Do: (HTTP-transport MCP) an audience-bound token is only sent to its own resource. Expect: a token minted for server A is withheld from server B.

### jardopi-subagents — ambiguity escalation (T-264)

- [ ] **Child asks instead of guessing** — Do: give a delegating agent a genuinely ambiguous subtask. Expect: the child routes a clarifying question up to the parent (over the T-105 channel) instead of assuming; the answer flows back down. If the channel is unavailable it fails closed (no fabricated guess).

### jardopi-statusline — segment pack (T-237) **Profile `statusline.*`**

- [ ] **Glanceable segments** — Do: enable `statusline.latency`, `statusline.usageLimit`, `statusline.contextMeter`, `statusline.follow`, `statusline.egress` (each toggles independently, all off by default). Expect: last-turn latency, a peak-utilization pill, a context-rot fill bar, the `basename:line` being touched, and a distinct-egress-host ledger (`!host` on first sight). Secret-safe: full paths, ports, userinfo, query strings never shown.

### jardopi-queue — two-lane steer (T-242)

- [ ] **Queue vs interrupt** — Do: while a long turn runs, send a message prefixed `>>` (queue) and later one prefixed `<<` (interrupt). Expect: `>>` lands after the work finishes; `<<` surfaces at the next tool boundary — neither kills the running turn. The bare-line default follows `queue.defaultLane`.

### jardopi-profile — presets + explain (T-253)

- [ ] **Presets** — Do: run `/profile preset lean` (also `full`, `paranoid`). Expect: a whole bundled config swaps in (behavior only — never your permissions/model/theme identity); never-clobber prompts before overwriting an edited preset.
- [ ] **`/profile explain`** — Do: run `/profile explain`. Expect: plain-language descriptions of what each active setting does, plus what's at defaults — a static map, no LLM.

### jardopi-bash-timeout — unit fix (T-266)

- [ ] **Guard actually fires** — Do: have the agent run a command that hangs (e.g. `sleep 300`) with no explicit timeout. Expect: it's killed at the ~120s default cap (previously the ms/seconds bug made the cap ~33h, so it never fired); a request above the max is capped to ~600s.

---

## Known limitations to NOT flag as bugs

- [ ] **debug — single flat DAP session only.** vscode-js-debug's multi-session child topology isn't driven; if the default adapter doesn't stop as expected, point `JARDOPI_JS_DEBUG` at a flat/single-session adapter (works cleanly with those and with debugpy). Missing adapter returning an isError is by design.
- [ ] **netpeek — live-browser path unverified.** The whole flow is tested against an in-memory fake; the real CDP-over-`:9222` attach hasn't been exercised end-to-end. Pre-Node-22 hosts without a global `WebSocket` intentionally degrade to a "use `op:har`" error. Use the HAR path if live attach misbehaves.
- [ ] **verify diagnostics-on-edit — pre-existing errors on a file's FIRST edit.** The hook fires post-edit with no pre-edit baseline, so the first edit to a file can surface pre-existing errors as "new" (T-267 follow-up: seed a read-time baseline). It's default-off anyway.
- [ ] **mysql — cost gate join-product + explainAnalyze preflight (T-267).** `op:explainAnalyze` skips the cost-budget pre-flight, and the gate uses the largest single-step `maxRows`, so a join product (e.g. 1000×1000) can slip a 10k budget. Not a security gap (still read-only).
- [ ] **caveman — two prose edge gaps (T-267).** Bare hyphen tokens whose leading segment is a caveman word can get mangled, and 4-space-indented markdown code blocks aren't masked (only fenced/backtick are). Off by default.
- [ ] **code-intel — crashed server not evicted (T-267).** A language server that inits then crashes stays in the client map; later ops on it can hang for the session. Restart the session to recover.
- [ ] **prompt — no cross-file content dedup (T-267).** Keeping `AGENTS.md` as an exact `CLAUDE.md` mirror injects both copies.
- [ ] **rtk — probe-only, mid-session ENOENT (T-204/T-267).** The binary is probed once at init; deleting rtk mid-session isn't caught until restart. Test the fallback by renaming before starting `pi`.
- [ ] **mysql / atlassian / kimi / minimax — live paths unverified.** mysql's `db.ts` transport (SET SESSION caps, READ ONLY txn, rollback) has only run against a fake; atlassian's MCP tool names/writes haven't been piloted live; kimi/minimax token refresh is unverified (re-run `/login` if it fails). The mysql gate itself IS proven.
- [ ] **atlassian — legacy 3LO escape hatch.** The deprecated classic-REST path (`legacy3lo:true`) is retained intentionally; ignore it unless testing that path.
