---
title: JardoPI Additions
tags: [jardopi, backlog, audit]
date: 2026-07-19
---

_Consolidated findings & build backlog. Sources: 5-agent audit ([audit.md](./audit.md)) + 3-agent evidence-backed QOL deep pass (user / agent / system) + 3-agent wide-net pass (research papers / other coding agents / standalone tools) + two volume catalog passes (10 crawlers, ~774 ideas). Every feasibility claim cites repo `file:line` verified against the working tree; ecosystem claims cite verified sources or are marked INFERRED._

_External validation for the whole design: mini-swe-agent scores >74% on SWE-bench Verified with bash-and-nothing-else — strong evidence that jardopi's minimal-tool-surface / prefer-ops-and-hooks bias is the right bet._

## How to use

- **Check a box = "I want this ticketed."** I'll turn every ticked item into a task.
- Boxes are ideas, not commitments — tick freely; sizing and evidence live on each line so you can judge value-per-effort on the spot.

## Codebase state

**Grade A−.** 44 extensions + 17-module core barrel. Architecture laws L1 (no cross-extension imports), L2 (one tool per domain), L3 (zero in-repo state) all verified clean. Risk is operational, not structural. Full fragility table in [audit.md](./audit.md); the two that matter:

- **rtk chokepoint** — `wrapBash` unconditionally prepends `rtk ` (`core/rtk.ts:31-38`, applied `extensions/jardopi-rtk/index.ts:74`), no binary probe, no fallback. Missing/broken rtk bricks every bash call in every session.
- **Silent state self-heal** — ~17 sites do `catch { return default }` on state-file reads (effort:96,149 · statusline:634,754,946,987,1173,1186 · queue/store:29 · swagger/store:60,83 · mysql/config:114,120 · cc-seed:31,59,85,117 · subagents/roster:123,289). Corrupt state resets silently; user loses config with no signal. `core/profile.ts:177` (T-161 last-known-good) is the one good model.

## Platform facts

Verified against Pi's type defs and repo source — these gate what's buildable (reference):

- **`tool_call` hooks cannot substitute results** — `ToolCallEventResult = { block?, reason? }` only (`types.d.ts:766`). Block or mutate input, never short-circuit with a cached answer.
- **`tool_result` hooks CAN rewrite output** — `{ content?, details?, isError? }` (`types.d.ts:778`). The seam for read-cache, diagnostics-push, output pruning. Compaction already uses it (`jardopi-compaction/index.ts:259`).
- **No per-message compaction immunity** — compaction is wholesale summarize-from-here (`compaction:203`); no seam to pin individual entries. INFERRED from absence; kills a literal `/pin`.
- **No extension-load seam** — Pi owns extension loading; jardopi cannot time ext startup or auto-disable a crash-looping ext without wrapping every handler itself.
- **Cheap out-of-band LLM exists** — `cheapQuery` (`core/llm-child.ts:261`) + fail-closed turn injection (`core/deliver.ts`); already powers session auto-naming, memory capture, dream.
- **Session cost math already in core** — `sessionTotals` / `sessionCost` (OAuth-zeroed) / `cacheHitPercent` (`core/session-usage.ts:44,74,64`); `/context` already renders per-turn tokens, dollars, cache% (`jardopi-context/index.ts:16-20`).

---

## Build tiers

Deduped across all seven passes, ordered by value-per-effort within tier. Sizes: XS ≲ 30 lines, S ≲ 150, M ≲ 400. Items three independent passes converged on are marked ⚡ — convergence was the strongest quality signal in this exercise.

### Tier 1 — ship first (XS–S, near-zero risk, all ride existing extensions)

- [ ] **rtk fallback guard** — probe rtk once at init, cache result; on missing binary (or per-call ENOENT) run the raw command + notify once (XS · 0 tok)
  - `core/rtk.ts:31-38`, `jardopi-rtk/index.ts:74`; profile `rtk.binary` override exists (`profile.ts:73`) but no fallback
- [ ] **Goal re-injection post-compaction** — goal restores on `session_start` (`goal:149`) and `agent_settled` (`goal:157`) but nothing on `session_compact`; copy the T-201 pattern (XS · one short message at compaction)
  - `jardopi-goal/index.ts:149,157`, `jardopi-memory/index.ts:503`
- [ ] **Orphan-call strip** — tool-pair-guard drops orphan tool _results_ but not a dangling _call_ without a result (interrupt case); providers 400 on those too. Mirror filter, same `context` hook (XS · 0 tok; prevents hard provider rejects)
  - `jardopi-tool-pair-guard/index.ts:49,59`
- [ ] **Memory retrieval scoring: recency · importance** — Generative-Agents score = exp-decay recency + importance (rated once at write) + relevance; two multipliers on the existing hybrid ranker (XS–S · ~0 tok)
  - [arXiv:2304.03442](https://arxiv.org/abs/2304.03442); jardopi hybrid ranker (T-197)
- [ ] **Turn-end notification** — native banner when a long turn finishes (`terminal-notifier`/osascript; optional ntfy.sh push; tmux click-to-focus via `$TMUX`); gate on `notify.minSeconds` (XS–S · 0 tok)
  - `turn_end` hook live; `pi.exec` available; terminal-notifier (MIT), ntfy (Apache-2.0); statusline tracks elapsed (`statusline:1387,1416`)
- [ ] **Profile presets** — ship `lean` / `full` / `paranoid` profile JSONs; `listProfiles`/`writeProfile` already exist (XS · 0 tok)
  - `core/profile.ts:242-271`
- [ ] **Scratch GC** — `scratchDir`/`scratchRoot` create per-session dirs and never clean up; sweep dirs older than N days on session start (S · 0 tok)
  - `core/paths.ts:53-69`

### Tier 2 — high-leverage self-correction & observability (S–M)

- [ ] ⚡ **Diagnostics-on-edit gate** — the single best-evidenced mechanism in the exercise; three passes converged. SWE-agent lint-on-edit drove **+64% relative resolve rate** (7.6%→12.5%); Crush ships it as ambient LSP push. Wire a `tool_result` hook on edit/ast-edit apply → run diagnostics on the touched file → append new errors (show enclosing function with the bad line marked, not bare `file:23:36`). Fail-closed when no LSP; profile-gated for non-TS repos (M · per-use one LSP round-trip; saves whole discover-your-error turns)
  - [arXiv:2405.15793](https://arxiv.org/abs/2405.15793), [swe-agent.com ACI](https://swe-agent.com/latest/background/aci/), [aider linting](https://aider.chat/2024/05/22/linting.html); `jardopi-code-intel/index.ts:167`, 3s cap (`:35`)
- [ ] **`/doctor`** — one command aggregating health that currently fails silent: rtk binary, per-provider auth validity, profile parse, scratch size, MCP reachability, oauth expiry (M · 0 tok, human command)
  - `core/rtk.ts`, `core/llm-child.ts:53`, `core/paths.ts`, `jardopi-mcp/client.ts`
- [ ] **Failure memory** — extend capture with failed-tool→fix pairing (`tool_result.isError`); inject a short hint on repeat of a known-bad command. Reflexion +11% HumanEval; keep lessons terse, inject only on recurrence (M · ~0 standing; boundary cheap-LLM already paid)
  - `jardopi-memory/index.ts:293`; [arXiv:2303.11366](https://arxiv.org/abs/2303.11366)
- [ ] **Repo-map op on codegraph** — Aider's large-repo mechanism: PageRank the def/ref graph, binary-search how many top signatures fit a ~1k token budget, personalize toward files in play. On-demand op + optional once-per-session inject (M · ~1k once/session if injected; 0 op-only)
  - [aider repomap](https://aider.chat/docs/repomap.html) (Apache-2.0, technique); `jardopi-codegraph` (search/callers/callees/impact ops exist)
- [ ] **`readJsonState` core helper** — replace ~17 hand-rolled `catch → default` sites with one helper `readJsonState(path, schema, default, {onCorrupt})` that emits a single "state file X unreadable — reset to default" notify. Not schema versioning; the defect is silence (M · 0 tok)
  - sites listed in Codebase state; model `profile.ts:177-198`
- [ ] **Structured outputs for cheapQuery** — Anthropic constrained decoding (`output_format` / strict tool use, ~99.8% schema compliance): pass the Typebox schema on internal cheapQuery paths (capture, dream) so malformed JSON becomes impossible; keep Ajv retry as the fallback (feature-detect — host version drift is real). L6-safe: an API param, not client identity (S · − kills retry loops)
  - [Anthropic structured outputs](https://platform.claude.com/docs/en/build-with-claude); `core/llm-child.ts:261`
- [ ] **Prompt-cache stable-prefix audit** — one byte changed at position N invalidates every breakpoint ≥ N; interpolated dates/modes/usernames, reordered tool lists, unstable JSON key order are silent cache killers. Deterministic lint over prompt/context assembly; move volatile bits to the tail (S · − raises hit rate every turn)
  - [Anthropic prompt-caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)
- [ ] **Playbook injection (microagents)** — OpenHands: small static task-specific snippets injected only when a deterministic trigger fires (touch a Dockerfile → Docker gotchas). Zero-embedding keyword/path match, fail-closed inject (S · tiny static, only on trigger)
  - [arXiv:2407.16741](https://arxiv.org/abs/2407.16741), [arXiv:2506.03011](https://arxiv.org/abs/2506.03011) (MIT)
- [ ] **`/diff` session changes** — checkpoint auto-snapshots every mutation and `/review` diffs two refs; missing piece is a baseline snapshot at `session_start`, then diff tree vs baseline reusing the review renderer (S · 0 tok)
  - `jardopi-checkpoint/index.ts:230-312,473`
- [ ] **`/undo` (files-only, honest label)** — restore op exists; conversation restore does NOT rewind the session. Ship as "revert files to pre-turn," not "undo turn" (S · 0 tok)
  - `jardopi-checkpoint/index.ts:83,452-464`; [Gemini CLI checkpointing](https://geminicli.com/docs/cli/checkpointing/) (Apache-2.0)
- [ ] **Pin-note-to-context** — the `/pin` users want minus the missing host seam: pin a short note re-injected into footer + `context` hook every turn, reusing goal's persistence (MemGPT is the maximal version — start here) (S · ~50 tok/turn while pinned)
  - `jardopi-goal` pattern (entry `jardopi.goal`); [arXiv:2310.08560](https://arxiv.org/abs/2310.08560)
- [ ] **Usage-window budget alert** — one-shot notify when Anthropic 5h/7d utilization crosses a profile threshold; statusline already fetches the windows (S · 0 tok)
  - `core/usage.ts:12` (`UsageWindow{utilization,resetsAt}`)
- [ ] **llm-child failure ring** — `cheapQuery` is fully fail-closed to `undefined`; capture/dream failures are invisible. Bounded debug ring (provider, exit, timeout) answers "why didn't memory grow?"; surfaces in `/doctor` (S · 0 tok)
  - `core/llm-child.ts:261-282`

### Tier 3 — context-efficiency overhaul (one coherent `tool_result` pass)

These all want the same `tool_result` seam. Don't pile them into compaction (269 lines already) — new `jardopi-toolresult` extension (or compaction submodules): each is a pure deterministic output transform, none adds a model-facing tool, L1/L2 stay honest.

- [ ] ⚡ **File-skeleton rewrite on large reads** — read of a large file → replace body with a tree-sitter outline (imports + fn/class/method signatures + line ranges) plus "read L120–180 for body"; a 600-line file collapses to ~40 signature lines. Gate on a line-count threshold (S · 10–50× on browse-heavy sessions)
  - [aider repomap](https://aider.chat/2023/10/22/repomap.html); grammars in `jardopi-ast-edit`/`jardopi-codegraph`
- [ ] **Smart pruning (replaces blind truncation)** — today compaction middle-out-truncates EVERY text block >8000 chars regardless of recency/importance; evolve to OpenCode's model: prune only when aggregate tool output >40K and prunable ≥20K, protect last 2 turns, never prune skill/goal/memory parts (M · stops over-truncating recent/important while cutting bulk older spew)
  - `jardopi-compaction/index.ts:33,263`; OpenCode ref verified (deepwiki.com/sst/opencode/2.4)
- [ ] **Output-hygiene rules (ACI polish)** — three SWE-agent findings: (a) empty-output commands return an explicit "no output" sentinel; (b) grep/search collapses to filenames + counts; (c) oversized dumps truncate to head + tail + error-lines with "N lines elided, re-run with range" (S · net negative, compounds)
  - [swe-agent.com ACI](https://swe-agent.com/latest/background/aci/) (MIT)
- [ ] **Read cache** — re-read of an unchanged file (path + content-hash match) → ~13-token "unchanged since earlier read" stub instead of full body. Must live in `tool_result` (S · full file body saved per genuine re-read)
  - seam `types.d.ts:778`; pi-lean-ctx precedent (Apache-2.0)
- [ ] **ANSI/progress-noise strip** — inclean scrubs _input_ only; bash _output_ (progress bars, `\r` redraws) hits context raw for NORTK/piped/non-rtk commands. Deterministic regex scrub (S · CR/ANSI bulk on noisy builds, zero LLM)
  - `jardopi-inclean/index.ts:22`; rtk `SHELL_CONTROL` (`core/rtk.ts:14`)
- [ ] **On-demand unfold** — safety net under all the above: stubbed/skeletonized/pruned output gets a stub-id; `retrieve` op fetches the original from `~/.pi/agent/jardopi/` (L3-clean). Segments already persist transcripts (M · per-use only; makes aggressive pruning safe)
  - `jardopi-compaction/segments.ts`

---

## Catalog: round 2

_Five crawlers (GitHub ecosystem / npm registry / social+community / per-tool upgrades / frontier), 389 ideas total (319 source-cited + 70 agent-original), deduped and clustered. Tags: **hot** = clean fit for the hook/op architecture and token-lean; **warm** = plausible; **cold** = heavy or misfit; **orig** = agent-original._

### A. Truth & verification — "the confident green lie"

Loudest pain across HN, practitioner blogs, and the 20,574-session misalignment study ([arXiv:2605.29442](https://arxiv.org/abs/2605.29442) — 67% of overreach is self-initiated; progress-misreporting is a named failure class). All on the `tool_result`/turn-end seam:

- [ ] **Outcome-grounded done-gate** — re-run build/test on the real tree before the agent may claim done [hot]
- [ ] **Green-lie tripwire** — last test/build exited nonzero but agent asserts pass → block turn-end [hot]
- [ ] **Verification receipt** — "done" emits a compact receipt (commands + exit codes + files changed): proof, not prose [orig, hot]
- [ ] **Narration-vs-reality reconciler** — diff stated intent vs actual exit code, inject correction on mismatch [orig, hot]
- [ ] **Silent-failure canary** — flag suspiciously empty/short "successes" [orig, warm]
- [ ] **Silent-success filter** — strip stdout of exit-0 no-diff commands entirely, keep only errors [orig, hot]
- [ ] **Test-on-nonzero** — run test command, inject output ONLY on failure (aider) [hot]

### B. Sandbox & egress (macOS-native)

- [ ] **Seatbelt deny-default bash wrap** — `sandbox-exec` wrap of the bash tool, children inherit the boundary free [hot]
- [ ] **Per-risk-tier profiles** — ai-jail-style tiered sandbox profiles [hot]
- [ ] **Trusted-folders write allowlist** [hot]
- [ ] **Network egress allowlist** [hot]
- [ ] **Two-axis control** — approval-policy × sandbox-mode (Codex) [hot]
- [ ] **YOLO-mode re-typed per invocation, never persisted** [hot]
- [ ] **Seatbelt shadow dry-run** — sandbox as previewer ("this command wanted to write outside cwd") [orig, hot]
- [ ] **Tiered auto-escalation** — strictest first, one-key "+network" re-run [orig, hot]
- [ ] **Egress ledger in statusline** — hosts touched per session, first-seen flagged [orig, hot]
- [ ] **egress.allow manifest** — never-clobber pending-approve semantics [orig, hot]

_Cold / overkill: VM-grade sandboxes (E2B, microsandbox, bubblewrap)._

### C. Cost & loop guardrails

- [ ] **Pre-call budget circuit-breaker** — enforce in the hook, not the prompt (agents ignore prose limits) [hot]
- [ ] **Loop detector** — trips before the budget cap [hot]
- [ ] **Token-free loop shadow** — hash recent tool_call payloads; near-dup cycle gets a synthetic "already tried this, prior output attached" result instead of re-executing [orig, hot]
- [ ] **Burn-rate speedometer** — ETA-to-cap in statusline [orig, hot]
- [ ] **MCP startup-cost audit** — 7 servers ≈ 67k tokens before you type [hot]
- [ ] **MCP result trimmer** — strip verbose JSON to used fields [hot]
- [ ] **Condenser cost meter** — "rtk gain" but for context pruning [orig, hot]

### D. Condenser family (OpenHands)

Extends the Tier-3 toolresult pass.

- [ ] **Per-tool condensers** — each noisy tool (mysql dumps, swagger, web) gets its own prune rule via a condenser registry [orig, hot]
- [ ] **Attention condenser** — cheap-LLM ranks tool results by importance, keeps top-N, no summary text [hot]
- [ ] **`request_condensation`** — the model itself signals "compact now" as an op [hot]

### E. Replay & time-travel

Sources: clay-good/agent-replay, LOOP paper ([arXiv:2605.14237](https://arxiv.org/abs/2605.14237), ~99% token cut on repeated procedures).

- [ ] **Append-only JSONL trace → deterministic replay via stubs** — zero-cost re-runs of every LLM call + tool response [hot]
- [ ] **Fork-at-step** — rewind to entry N, change one input, watch divergence [hot]
- [ ] **Replay-as-regression-test** — freeze a session's tool-call sequence as a golden fixture, re-run after an ext edit, diff the trajectory not the prose [orig, hot]
- [ ] **Trajectory bookmarks** — mark a tool_result known-good, rewind restores context + worktree together [orig, hot]

### F. Scope & drift control

- [ ] **Scope-guard** — flag edits beyond stated task files [hot]
- [ ] **Over-engineering sniffer** — background cheap-LLM flags unrequested abstraction [hot]
- [ ] **Plan-adherence checker** [hot]
- [ ] **Detour counter** — exploration calls since last edit, threshold triggers "restate plan or ask" [orig, hot]
- [ ] **Assumption ledger** — surfaced in statusline, re-checked at completion [orig, hot]
- [ ] **Ask-vs-assume classifier** — cheap LLM proposes the clarifying question instead of letting the agent guess (literally Jarod's rule as a hook) [orig, hot]
- [ ] **Blast-radius preview** — before multi-file batches ("N files, M lines, touches auth/db") [orig, hot]
- [ ] **Diff-size budget** [hot]

### G. Multi-model patterns

- [ ] **Cross-family veto on destructive ops** — one cheapQuery to a DIFFERENT provider: "would you run this?"; block on disagreement [orig, hot]
- [ ] **Confidence-gated wisdom-of-crowds** — fan out + vote only when the cheap model self-reports low confidence [orig, hot]
- [ ] **Model jury diff review** — "2/3 flagged" agreement tags [orig, warm]
- [ ] **Adversarial verifier ≠ author** — kills self-preference bias [hot]
- [ ] **Model fallback chain** — on error/ratelimit mid-request (gemini-cli) [hot]
- [ ] **Tournament eval** — comparative-judgment-over-scores [warm]

### H. Handoff & continuity

- [ ] **Handoff seed** — cheap LLM distills thread state into a seed prompt for a FRESH thread (Amp) [hot]
- [ ] **Handoff-as-compaction** — compaction also emits the seed so you can branch clean instead of compacting dirty [orig, hot]
- [ ] **SESSION_LOG handoff writer/loader** [warm]
- [ ] **`/copy-context` markdown export** [warm]
- [ ] **Return recaps after unattended runs** [warm]

### I. Local-model plumbing

Pairs with existing effort routing.

- [ ] **Qwen3-Embedding + local reranker** — MTEB-top local embedder for memory retrieval [hot]
- [ ] **MLX/Ollama as cheapQuery backend** — free background calls [hot]
- [ ] **Embedding-similarity or classifier-based strong/weak routing** [hot]

### J. Remote & async

- [ ] **Telegram control channel** — Pi-native harness exists [warm]
- [ ] **Voice-memo → transcribed task inbox** — watched dir + cheapQuery [orig, warm]
- [ ] **Cron runs delivering severity-tagged results to one channel** [warm]
- [ ] **Daemon mode** [warm]

### K. Trust & quarantine

- [ ] **Untrusted-content quarantine** — session that read web/MCP content loses high-privilege actions until human re-arms [hot]
- [ ] **Trust-tier per tool with provenance banners** [hot]
- [ ] **Two-key confirmation for prod-shaped commands** [orig, hot]
- [ ] **Guarddog-style typosquat/malware check** — cheapQuery on lockfile diffs BEFORE install commands get authored [orig, hot]
- [ ] **Semgrep gate on the Edit surface** — scan the payload before it lands on disk (Open Interpreter safe_mode ported from exec to authoring) [orig, hot]

### Per-tool upgrades (ops on existing tools, no new tool floods)

- **web**
  - [ ] op:map — sitemap inventory pre-fetch
  - [ ] search-then-extract combo — full content for top-k hits, one op
  - [ ] ensemble extraction fallback — Readability→Trafilatura
  - [ ] op:diff — re-fetch URL, return only changed sections [orig]
  - [ ] llms.txt preference
  - [ ] tiered fetch escalation (wigolo mechanism, reimplemented) — plain HTTP first, headless browser ONLY when SPA/challenge markers detected, remembered per domain [hot]
  - [ ] byte-offset provenance excerpts + explicit failure labeling instead of silently thin results (wigolo mechanism) [warm]
  - [ ] wigolo as allowlisted MCP server — plug github.com/KnockOutEZ/wigolo into jardopi-mcp, allowlist ONLY search+fetch (10-tool schema flood otherwise); 18-engine fusion + bot-protection for tough sites, zero build. AGPL-3.0 = fine to use/self-host, never copy source [warm]
- **swagger**
  - [ ] OpenAPI autodiscovery — RFC 8631 / /openapi.json
  - [ ] op:call try-it-live with env-var auth
  - [ ] auth-probe — fail fast naming the missing env var [orig]
  - [ ] response-schema preview
  - [ ] request chaining
- **mysql**
  - [ ] EXPLAIN cost-tree render + EXPLAIN ANALYZE op
  - [ ] destructive-query guard — UPDATE/DELETE without WHERE
  - [ ] cost-budget gate — EXPLAIN rows > threshold → warn [orig]
  - [ ] rolled-back-shadow default — every query in auto-rollback txn unless op:write [orig]
  - [ ] schema-diff op
- **code_intel**
  - [ ] op:hover
  - [ ] op:code-actions — apply server quick-fixes
  - [ ] op:signature-help
  - [ ] op:call-hierarchy
  - [ ] rename-preview count [orig]
  - [ ] more language servers via capability negotiation
- **codegraph**
  - [ ] dead-symbol detection — zero-caller exports
  - [ ] diff-scoped impact — "what did I break" = one op [orig]
  - [ ] unused-file/dep detection
- **checkpoint**
  - [ ] named labels — jj bookmarks
  - [ ] operation-log restore — restore workspace to any prior op
  - [ ] auto intent-labels — "ast_edit apply" → action timeline [orig]
  - [ ] op:revert-specific
- **memory**
  - [ ] namespaces/scopes — user/session/project
  - [ ] multi-signal retrieval — semantic+BM25+entity
  - [ ] contradiction detector on add [orig]
  - [ ] op:why provenance [orig]
  - [ ] validity windows/supersession
  - [ ] op:export/import
- **agent**
  - [ ] capability-scoped spawn — tool-allowlist per teammate = least-privilege by construction [orig]
  - [ ] merge-preview — compressed diff summary before merge [orig]
  - [ ] shared task list
  - [ ] fire-and-forget handles
  - [ ] hidden internal-only subagents
- **ast_edit**
  - [ ] YAML rule library — versioned codemod recipes
  - [ ] rule-from-example — before/after pair → synthesized rule [orig]
- **atlassian**
  - [ ] issue templates
  - [ ] bulk transition by JQL
  - [ ] board/sprint view op
- **tasks**
  - [ ] dependency edges — blocked hidden until unblocked
  - [ ] staleness sweep [orig]
  - [ ] urgency scoring
- **redact**
  - [ ] entropy secondary signal — gitleaks
  - [ ] session-scoped secret memory — hash once-redacted values, auto-redact recurrences [orig]
  - [ ] allowlists
- **profile**
  - [ ] op:explain — "why did it do that" → which setting controls it + current value [orig]
  - [ ] autonomy field — `review|auto` flips permissions + plan-mode together [orig]
- **statusline**
  - [ ] latency per turn
  - [ ] usage-limit segment
  - [ ] context-rot meter
  - [ ] tunable warn/critical thresholds
- **compaction**
  - [ ] PostCompact rule re-injection
  - [ ] focus-hints — "keep auth, drop test-debug"
  - [ ] half-clone — keep-latter-half instead of summarize
- **sessions/queue**
  - [ ] `/btw` side query without derailing the run
  - [ ] stdin piping — `cmd | agent`
  - [ ] /paste clipboard image+text op

### npm-driven features

- [ ] **Commit co-pilot** — parse-diff + conventional-commits + commitlint gate
- [ ] **Weak-model commit messages** — aider-validated
- [ ] **Dead-code sentinel** — knip scoped to exports YOUR change orphaned (enforces the surgical-changes law)
- [ ] **Copy-paste guard** — jscpd the just-written block ("you recreated an existing function")
- [ ] **Token-budget preflight on tool_result** — tokenizer + auto-collapse
- [ ] **Tool-arg JSON healer** — at the tool_call seam, fail-open
- [ ] **Session-start upstream digest** — commits since last session
- [ ] **Edit style-lock** — never flip indent/EOL
- [ ] **Atomic state layer** — write-file-atomic + proper-lockfile (fixes the known worktree/seed clobber hazards)
- [ ] **Secret tripwire on tool_result** — secretlint before context
- [ ] **Syntax-highlighted reads** — via the L2 render carve-out

_npm building blocks (reference — zero-dep inline vs owner-ext rule):_

- Inline-friendly zero-dep [hot]: microdiff, fast-diff, parse-diff, fuzzysort/ufuzzy, fastest-levenshtein, jsonrepair, best-effort-json-parser, croner, ignore, tinyglobby, write-file-atomic, proper-lockfile, xxhash-wasm, detect-indent/newline, pretty-ms/bytes, terminal-link, asciichart, cli-highlight, jsonc-parser, @anthropic-ai/tokenizer, gpt-tokenizer.
- Owner-ext or CLI-shellout only: turndown+@mozilla/readability (web tool upgrade), shiki, ts-morph/@ast-grep, knip, jscpd, secretlint, graphology, web-tree-sitter.
- CLI shellouts worth having dep-free: gitleaks, ripgrep, ast-grep, scc.

### Also noted (grab bag)

- [ ] Focus-chain cadence goal-reinjection (Cline)
- [ ] Plan/act profile flip
- [ ] Per-tool-call checkpoints
- [ ] Conversation-tree branching (gptme)
- [ ] tmux long-run attach tool (gptme, for interactive/persistent commands)
- [ ] Pre-commit-before-yield
- [ ] Memory-Bank-style decisionLog as a distinct memory type + decision auto-capture [orig]
- [ ] Path-glob memory recall on file open [orig]
- [ ] Weak-model narration — cheap LLM writes status lines [orig]
- [ ] Cache keepalive pings (aider)
- [ ] Request cache for byte-identical prompts
- [ ] Harness emulation per provider
- [ ] AGENTS.md interop (3,020-upvote issue)
- [ ] GHA failure-triage + git-bisect harness skills
- [ ] Digest checkpoints for human pacing
- [ ] README-driven scaffold + enforced red-green TDD nudges
- [ ] a11y-tree-first browsing — token-lean vs vision
- [ ] LLM-as-judge online eval + promptfoo trajectory assertions + eval-as-CI-gate
- [ ] Annotation queue → golden dataset
- [ ] Screenshot→local-VLM-OCR→pending-context hotkey [orig]
- [ ] Contextual dictation
- [ ] Diff-altitude per-glob review granularity [orig]
- [ ] Cost-aware model up/downshift [orig]
- [ ] Profiles-as-code per task class (Open Interpreter)
- [ ] %tokens-style live meters
- [ ] Magic session controls
- [ ] MCP marketplace browse

_Cold / not pursuing: multi-account rotation (L6-sensitive, don't) · ACP/editor surface · SOP role workflows · burn-rate gateway caps (external infra)._

### Top picks

My cut, value-per-token, beyond the build tiers.

- [ ] **Green-lie tripwire + verification receipt** (A) — XS–S, zero standing tokens, attacks the #1 community-documented failure mode; pure tool_result/turn-end hook
- [ ] **Silent-success filter + test-on-nonzero** (A) — S, immediate token savings on every green command
- [ ] **Loop shadow + pre-call budget breaker** (C) — S, kills the runaway-loop failure class in the hook layer where prose can't be ignored
- [ ] **Seatbelt deny-default bash wrap + trusted folders** (B) — M, macOS-native, converts permissions from advisory to enforced; biggest real safety upgrade
- [ ] **Handoff seed on compaction** (H) — S, cheapQuery at boundary; turns compaction from lossy into a clean-branch opportunity
- [ ] **Per-tool condenser registry** (D) — S–M, generalizes the Tier-3 pass into a scalable pattern
- [ ] **mysql destructive-guard + EXPLAIN gate** — S, the highest-stakes tool gets the guardrails first
- [ ] **code_intel hover/code-actions ops** — S, pure additive verbs on an already-running LSP client
- [ ] **Checkpoint named labels + intent-labels** — XS–S, makes the shadow-checkpoint list legible as an action timeline
- [ ] **Ask-vs-assume classifier** (F) — S, encodes the house rule as infrastructure instead of prompt hope
- [ ] **Cross-family veto on destructive ops** (G) — XS, one cheapQuery at exactly the moments that matter
- [ ] **Atomic state layer** — S, retires two known real-world hazards (worktree clobber, seed reconcile) with two boring libraries
- [ ] **Local embeddings + reranker for memory** (I) — M, removes fastembed's network dependency and upgrades recall quality, free at query time
- [ ] **Dead-code sentinel + copy-paste guard** — S each, enforce the surgical-changes law mechanically
- [ ] **Detour counter + scope-guard** (F) — S, the anti-bloat bias as a runtime check rather than a hope

---

## Catalog: round 3

_Five more crawlers on fresh grounds: human-agent UX (Warp/Zed/Cursor/nvim), adjacent-domain agent products (Devin/Factory/Manus/SRE/XBOW/Harvey), classic devtools (atuin/mise/lazygit/osquery/mitmproxy), protocol frontiers (MCP RC/DAP/LSP 3.18/SARIF/OSC), and one agent that read this repo's own docs/memory/task-log and invented Jarod-specific features. 385 ideas (312 found + 73 original). Catalog running total ≈ 774._

### A. Human steering & review

- [ ] **Two-lane steer semantics** — queue follow-up vs interrupt-inject at next tool boundary, as a profile toggle on the input-transform seam (Cursor)
- [ ] **Approval-posture presets + autoApprove globs** — approval-fatigue research (~93% of prompts approved → per-prompt confirm is theater): VS-Code-style file-globs + approval-memory scopes + `{suggest|copilot|autopilot}` presets in one profile field
- [ ] **Turn-end hunk-gate** — review-first diff TUI as a Stop hook, per-hunk y/n/comment
- [ ] **Denial-learns-rule** — two identical denials → auto deny-rule, agent told to stop asking
- [ ] **Follow-in-statusline** — file:line the agent is touching, token-free (Zed follow mode)
- [ ] **Statusline next-action hint** — Warp message-bar pattern
- [ ] **Idle-narrator + progress-ETA** — from todo ratio
- [ ] **Attach-last-error hotkey**
- [ ] **Reasoning tripwire** — user-defined stop-phrases pause before next tool
- [ ] **`/rewind`** — 4 restore modes + ESC-ESC picker
- [ ] **Persistent draft buffer**
- [ ] **Cautious-burst posture flip** — N calls then auto-revert

### B. Agent-driven debugging — the untapped frontier

- [ ] **`jardopi-debug` over DAP** — one tool, ops break/step/inspect/eval/trace, spawns vscode-js-debug the way code-intel spawns tsserver (L2-clean; prior art mcp-debugger, 6 langs)
- [ ] **DAP logpoints = zero-edit tracing** — instrument a running program with printf-style logpoints WITHOUT touching source (L3-perfect); the killer variant
- [ ] **jardopi-netpeek — Chromium/Vivaldi network-tab reader** (S–M · list ~10 tok/row, bodies on demand) — kills the copy-paste-cURL-into-agents workflow. CDP over `ws://localhost:9222` (browser launched with `--remote-debugging-port=9222`; Vivaldi: `open -a "Vivaldi" --args --remote-debugging-port=9222`). One tool, ops:
  - `attach` — connect, buffer Network-domain events to ext state
  - `list` — compact filterable table (method/host/path/status/size)
  - `get <id>` — full request+response incl. body (`Network.getResponseBody`) for one request
  - `curl <id>` — emit reproducible cURL
  - `har <file>` — parse a DevTools "Export HAR" export (fallback for locked-down work browsers where the debug flag isn't allowed)
  - Zero deps (raw WebSocket+JSON, same pattern as mcp/code-intel clients); MUST route through redact ext — captures cookies/auth headers. Quick-win alternative that already exists: chrome-devtools MCP plugin (`list_network_requests`/`get_network_request`).
- [ ] **Incident-brief-on-red** — failing output + diffs since green + blame owner auto-assembled
- [ ] **Machine-doctor** — osquery/procs/duf curated queries per failure class (EADDRINUSE→port owner)
- [ ] **CDP op:inspect on the web ext** — real network+console from the user's own running app

### C. Protocol exploits

MCP 2026-07-28 RC warning: roots/sampling/logging DEPRECATED — build on nothing there.

- [ ] **Elicitation↔ask-user bridge** — third-party servers ask structured questions through jardopi's one UI (the ask-never-assume law extended to MCP)
- [ ] **resource_link diet** — oversized results parked as URI pointers in ~/.pi, context holds a handle not a blob
- [ ] **Tasks extension** — durable long-running server work
- [ ] **outputSchema→Typebox validation**
- [ ] **resource-subscribe live context**
- [ ] **RFC 8707 audience binding** — confused-deputy protection (L6-compatible)
- [ ] **SARIF unifier** — oxlint+tsc+vitest normalized into ONE result schema with fingerprint-based new-vs-existing triage
- [ ] **LSP pull-diagnostics gate + workspace/symbol + inlay hints**
- [ ] **SCIP static index** — zero-latency nav
- [ ] **W3C traceparent through the T-105 subagent channel** — whole tree = one trace
- [ ] **Terminal escapes** — OSC 8 clickable file:line, OSC 133 turn marks, OSC 9;4 dock/tab progress (all profile toggles, zero TUI code)

### D. Ground-truth & self-verify

Extends round 2's green-lie cluster.

- [ ] **Baseline-diff self-verify** — snapshot each touched file at task start, every Edit auto-returns the diff vs BASELINE (not previous edit) so cumulative drift is visible (Harvey)
- [ ] **Repro-before-done gate** — no "fixed" until a repro test flips fail→pass (XBOW)
- [ ] **Variant sweep** — on fix, grep the same anti-pattern repo-wide → sibling punch-list (XBOW)
- [ ] **Grounding supervisor** — pre-delivery cheap check: every claim vs files actually read
- [ ] **Citation-validity check** — file:line cites verified to still exist
- [ ] **Perf receipts** — hyperfine auto-run on any "faster" claim, mean±σ injected
- [ ] **Computed-numbers rule** — model-estimated figures flagged; prefer write-script-and-run

### E. Environment & invocation truth

- [ ] **Invocation memory** — atuin's SQLite queried at the tool_call seam to rewrite the agent's guessed command into YOUR canonical invocation for this cwd
- [ ] **Env-drift guard** — mise/brew-bundle resolution BLOCKS "node 18 required, 22 active" before the cryptic failure
- [ ] **Your-gate-not-mine** — discover the repo's real gate (pre-commit/just/npm scripts) and run that
- [ ] **Task-discovery menu** — just/task/mise/npm unioned, ranked, doc-commented
- [ ] **Shellcheck-in-the-loop** — every agent-authored bash linted pre-exec (pure hook)
- [ ] **Surgical commit composer** — lazygit hunk-staging + non-interactive rebase-todo ("make this 3 logical commits")
- [ ] **Ground-truth flow store** — mitmproxy captures real API shapes while you exercise the app; agent reads typed summaries instead of hallucinating from docs
- [ ] **Data plumber** — sqlite-utils: any JSON/CSV output → in-memory SQL
- [ ] **Universal read** — pandoc/rga: PDF/docx/ipynb/sqlite as first-class context
- [ ] **Config surgeon** — dasel/yq comment-safe one-selector edits
- [ ] **Watch-loop runner** — watchexec TDD loop streaming only newly-failing tests

### F. Context management

Adjacent-domain steals, distinct from round-2 condensers.

- [ ] **Todo-recitation** — restamp the live checklist at context TAIL every N calls so the goal sits in the freshest tokens, crash-proof across compaction (Manus)
- [ ] **Context-offload handles** — oversize outputs auto-parked to scratch, in-context {summary+handle}, rehydrate on demand
- [ ] **Execution ledger** — rolling capture of build/test outputs the agent references instead of re-running (Factory)
- [ ] **Read-ledger dedup**
- [ ] **Trigger-recall memory** — each memory carries a "when to recall" trigger matched against current context, injected only when it fires (Devin KB)
- [ ] **Env-snapshot & drift-guard** — fingerprint tool versions/deps/services at session start, diff and auto-warm (Devin)

### G. Guardrail layering

Decagon/XBOW shapes.

- [ ] **Blast-radius fence** — task declares allowed paths, block seam denies outside, explicit widen required
- [ ] **Layered pre/mid/post guardrails + Watchtower audit** — scores EVERY session against the repo's own laws (check ran? banned §1 paths? AI cruft?) with a violations log
- [ ] **Approval-first for irreversible ops** — draft-then-approve for push/publish/delete
- [ ] **Risk-classified autonomy levels per tool call**
- [ ] **Plan-gate with editable preview** — >N steps → numbered plan, user edits inline, approved plan becomes the todo

### H. Jarod-specific (grounded in this repo's memory, task-log, routing docs)

**Known-hazard fixes first**

- [ ] **node_modules symlink strip before op:merge** — the exact clobber in the worktree memory
- [ ] **ordna truth-reconciler** — task .md status: field as truth, flag divergence from ordna's lagging view

**Quota-window living**

- [ ] **Provider weather report at session start** — which of 5 windows sunny/storming + posture
- [ ] **Quota arbitrage advisor** — cheapest capable provider up NOW for this role/effort
- [ ] **Task-scoped forecast** — "this effort exhausts Claude Pro in ~40min"
- [ ] **Wait-for-reset nudge**
- [ ] **Metered-spend sub-ledger** — real $ on DeepSeek/OpenRouter fallback vs $0 sub turns
- [ ] **Decay/collapse receipts on subagent cards**
- [ ] **Quota-aware ultracode fan-out sizing**
- [ ] **OAuth-expiry banner**
- [ ] **Cross-vendor-reviewer preflight**

**Batch orchestration**

- [ ] **Cross-agent collision preview before firing a batch** — serialize overlapping tickets
- [ ] **Ticket↔worktree binding with auto-close on clean merge**
- [ ] **Batch settle digest** — "6 agents: 4 merged, 1 conflict on auth.ts"
- [ ] **Batch conductor** — collision graph → wave plan
- [ ] **Task-staleness sweep** — git log T-NNN vs open tickets
- [ ] **Recurring-bug-class radar** — the repo's own EPIPE/fail-closed/clobber history as an immunizer

**Night shift**

- [ ] **Morning recap card** — first session of a new day digests last night's commits/tasks/agents
- [ ] **Night-shift autopilot profile** — one toggle: quiet notifies, tighter scope guard, lower compact threshold, recap armed
- [ ] **Fatigue-aware confirmation escalation**

**Token culture**

- [ ] **Unified session savings receipt** — rtk+inclean+compaction+slop in one tally
- [ ] **Caveman-everywhere output toggle**
- [ ] **rtk-bypass weekly review**
- [ ] **Compression A/B harness**
- [ ] **/fuckit bypass accountability recap** — "while bypassed you: force-pushed Y"

**Multi-machine**

- [ ] **Pi-version drift banner + capability-probe cache** — per (machine, Pi-version)
- [ ] **L6 identity self-test after Pi upgrades** — T-151 precedent
- [ ] **Auth-reality note** — which providers authed on THIS box
- [ ] **Machine handoff breadcrumb** — "last: T-203 on desktop, mid-review"
- [ ] **Wrong-profile detector**

**Subagents**

- [ ] **Ambiguity escalation up the T-105 channel** — child hits ambiguity → routes the clarifying question to parent instead of guessing (ask-never-assume for agents)
- [ ] **Session archaeologist** — cross-machine "how did I solve X last month" over transcripts+commits+memory

### Top picks

Value-per-token, my cut.

- [ ] **node_modules strip + ordna truth-reconciler** — XS–S each, retire two documented recurring hazards; highest personal ROI in the whole catalog
- [ ] **jardopi-debug over DAP with logpoints** — M–L, the biggest capability jump available; nothing else in the scan has real agent debugging, and logpoint tracing is uniquely L3-clean
- [ ] **Baseline-diff self-verify + repro-before-done + variant sweep** — S–M, completes the truth cluster from "catch lies" to "prove work"
- [ ] **Todo-recitation + context-offload handles** — S each, the two Manus mechanisms that made long autonomous runs survivable; both pure tool_result transforms
- [ ] **Invocation memory + env-drift guard + your-gate-not-mine** — S each, kill the "agent guesses wrong command/version/gate" turn-waste class using data already on disk
- [ ] **Approval-posture presets + autoApprove globs + denial-learns** — S, the approval-fatigue fix; one profile field, fewer prompts, no lost safety
- [ ] **Provider weather report + quota arbitrage advisor** — S, turns the 5-provider juggle from routing internals into a one-glance human ritual
- [ ] **Elicitation↔ask-user bridge + resource_link diet** — S–M, the two MCP primitives with immediate payoff; future-proofs the client toward the 2026 RC
- [ ] **SARIF unifier for the check gate** — M, one result schema forever + fingerprint triage of new-vs-known findings
- [ ] **OSC 8/133/9;4 terminal exploits** — XS each, clickable file:lines and dock-level progress for free
- [ ] **Morning recap + night-shift profile** — S, shaped to the actual schedule this repo gets built on
- [ ] **Steer-semantics toggle + turn-end hunk-gate** — S–M, the two highest-leverage human-steering upgrades

---

## Maybes

Real but not now.

**From QOL pass**

- [ ] `/retry [harder]` escalation ladder (S–M)
- [ ] Test-loop op scoped to touched files (S)
- [ ] `/history` type-to-filter (S)
- [ ] Exit recap via cheapQuery (S)
- [ ] Stale-read→edit guard (S)
- [ ] Bash-timeout retry hint (XS)
- [ ] fff walk cache (XS, latency only)
- [ ] Rules-inject caching (XS)
- [ ] rtk-bypass.log rotation (XS)
- [ ] Checkpoint retention/GC (S)
- [ ] OAuth provider dedup (M)
- [ ] Crash-loop breaker descoped to per-hook strike counter (M)
- [ ] `/doctor` auto-run on session_start (S)

**From wide-net pass**

- [ ] **Memory graph pair — A-MEM link-at-capture + HippoRAG PPR retrieval** (M) — typed links between facts at capture, then Personalized-PageRank retrieval (+20% multi-hop QA); biggest capability jump but build only if multi-hop recall becomes felt pain · [arXiv:2502.12110](https://arxiv.org/abs/2502.12110), [arXiv:2405.14831](https://arxiv.org/abs/2405.14831)
- [ ] **Voyager procedural skill library** — verified-working command sequences saved as named indexed recipes; start manual (`skill save` op) if at all; staleness + success-detection are hazards; overlaps Anthropic Skills · [arXiv:2305.16291](https://arxiv.org/abs/2305.16291)
- [ ] **Architect/editor two-pass split** (M–L) — best-quantified quality win in the field (~85% on aider's board) but partly covered by routing + ast-edit · [aider](https://aider.chat/2024/09/26/architect.html)
- [ ] **Oracle/consult op** — read-only escalation to a stronger model in isolated context, returns verdict only; routing + worktrees already do ~90%; profile-gated (Amp pattern — port pattern only)
- [ ] **AI-comment watch mode** — `AI!` comments in the editor trigger turns via `pi.sendUserMessage`; persistent watcher = moving parts · [aider watch](https://aider.chat/docs/usage/watch.html) (Apache-2.0)
- [ ] **OpenHands condenser schema** — SWE-tuned compaction summary fields (goals/progress/what's-left/critical-files/failing-tests); verify against what segments recovery already writes (MIT)
- [ ] **scc repo-stats inject** — [boyter/scc](https://github.com/boyter/scc) (MIT)
- [ ] **git-absorb commit-hygiene op** — [tummychow/git-absorb](https://github.com/tummychow/git-absorb) (BSD-3)
- [ ] **OTel GenAI attribute naming for usage logs** — names only, no SDK dep
- [ ] **whisper.cpp dictation** — MIT, outside ext surface
- [ ] **jujutsu op-log undo** — Apache-2.0, watch-only; concept worth stealing if VCS workflow ever shifts

---

## Killed — with receipts

Not checkboxes — dead, with reasons.

- **Semantic bash guard** (was audit backlog #6) — **Already shipped.** `permissions/guard.ts:5-11,257,561` unwraps sudo/env/xargs/timeout/nice/eval/`bash -c`, extracts `$()`/backticks, blocks rm-rf/reset --hard/force-push; catastrophic floor on every allow (`permissions:511`). Only possible gap: recursion into `python -c`/`node -e` interpreter bodies (unconfirmed; ~XS if missing).
- **Auto session titles** — Already shipped: `registerAutoName` (`jardopi-sessions/index.ts:448`) fires on `turn_end` via cheapQuery.
- **Literal `/pin` (compaction-immune messages)** — No host seam; compaction is wholesale summarize-from-here. Redirected to pin-note-to-context (Tier 2).
- **Per-extension token attribution** — Injected entries carry no extension identity; needs injection provenance Pi doesn't provide.
- **Extension load-time budget report** — Pi owns the loader; no seam to time extension startup.
- **JSON-RPC frame validation** — Already robust: `code-intel/rpc.ts:60-64`, `mcp/rpc.ts:63-73`, `mcp/client.ts:299-305`. Optional XS: body-length cap on LSP decoder.
- **Standalone `/cost`** — Subsumed; `/context` already renders tokens + dollars + cache% (`jardopi-context/index.ts:16-20`). At most a statusline element.
- **pi-crew-style knowledge injection** — 16KB injected per session; its own benchmark: 5.7× slower, 1.9× costlier than raw agent calls.
- **context-mode adoption** — 11 MCP tools + 6 hooks standing surface, and Elastic License v2 (not OSI). Study only.
- **gentle-engram adoption** — 20 MCP tools for memory; MEMORY.md + on-demand search already covers it leaner.
- **LLMLingua prompt compression (all variants)** — Killed by two passes: lossy token-dropping mangles the exact strings/line numbers/identifiers a coding agent needs verbatim, and LLMLingua-2 needs a BERT-class runtime (runtime deps confined to jardopi-memory by L7). [arXiv:2310.05736](https://arxiv.org/abs/2310.05736)
- **difftastic/delta as model-facing diff** — Human-review output: side-by-side, ANSI, verbose; not a valid patch; token-HEAVIER than `git diff -U1`. Human viewer only.
- **GPTCache-style semantic response cache** — Correctness hazard: near-duplicate prompt + different repo state → confidently stale answer.
- **SCIP/scip-typescript index** — Sourcegraph-scale precomputed cross-repo intel; live LSP + codegraph already cover a personal repo.
- **semgrep as core surface** — A whole SAST product bolted onto a minimal harness; engine LGPL-2.1, cross-file dataflow commercial-only since Dec 2024.
- **StreamingLLM/attention-sink tricks** — Model-internal, no harness seam; the "keep head+tail" idea is already how compaction truncates.
- **ToolLLM-style neural tool retrieval** — Real at 16k-API scale; jardopi's ≤1-tool-per-extension design already prevents the sprawl.
- **ExpeL / Self-Debugging / CRITIC** — All three collapse into the diagnostics-on-edit gate + failure memory; the portable part is "run the tool, feed the error back."
- **Goose recipes** — Shareable in-repo session templates fight L3 (zero in-repo state) and the no-new-commands preference. At most a profile template.
- **Roo/Cline non-destructive condense** — Tag-don't-delete ≈ what segments recovery (T-201) already does. Confirm parity, move on.

## Licenses

- **Claude Code**: proprietary. Behaviors (deferred schemas, worktree isolation) may be reimplemented from observation; source may not be copied. Current jardopi mirroring is behavioral — clean.
- **Amp (Sourcegraph)**: proprietary — port the oracle _pattern_ only, no code.
- **context-mode**: Elastic License v2 — study only, never copy.
- **semgrep**: engine LGPL-2.1; cross-file analysis commercial. Not adopted anyway.
- **Aider, Cline/Roo, Goose, Gemini CLI, ntfy, lean-ctx, Codex (Apache-2.0) · OpenCode, SWE-agent/mini-swe-agent, OpenHands, cc-safety-net, pi-hermes-memory, gotgenes pi-subagents, pi-crew, terminal-notifier, scc, whisper.cpp (MIT) · git-absorb (BSD-3)**: free to study and reimplement; preserve NOTICE if lifting substantial source.
- **nicobailon/pi-subagents**: license unstated — verify before borrowing anything. **pi-hypa**: Apache-2.0 inferred, confirm LICENSE file first.
- **wigolo**: AGPL-3.0-only — using/self-hosting (incl. as an MCP server) is fine; copying source into jardopi is not. Reimplementing the escalation-ladder mechanism from its description is clean. **ripgrep-all**: AGPL-3.0 — same rule, shell-out only.

## Open gaps

INFERRED — verify before building on them.

- Per-message compaction immunity truly absent from Pi host API (kills literal `/pin`; verify against current Pi version — host version drift is a known hazard).
- Whether `turn_end` exposes turn-error state (gates undo-on-failed-turn).
- `permissions/guard.ts` interpreter-body recursion (`python -c` / `node -e`) — present or the one real gap vs cc-safety-net.
- Host support for Anthropic structured outputs on cheapQuery paths (feature-detect; Ajv retry loop is the fallback either way).
- Segments-recovery parity with OpenHands condenser schema and Roo tag-don't-delete — verify before spending on either maybe.
