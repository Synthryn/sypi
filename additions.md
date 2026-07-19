
---
title: JardoPI Additions
tags: [jardopi, backlog, audit]
date: 2026-07-19
---

_Consolidated findings & build backlog — all rounds merged into one theme-sorted document with a Fable verdict under every item. Sources: 5-agent audit ([audit.md](./audit.md)) + 3-agent evidence-backed QOL deep pass + 3-agent wide-net pass (research / other harnesses / standalone tools) + two volume catalog passes (10 crawlers, ~774 ideas). Feasibility claims cite repo `file:line` verified against the working tree; ecosystem claims cite verified sources or are marked INFERRED._

_External validation for the whole design: mini-swe-agent scores >74% on SWE-bench Verified with bash-and-nothing-else — evidence that jardopi's minimal-tool-surface / prefer-ops-and-hooks bias is the right bet._

## How to use

- **Check a box = "I want this ticketed."** I'll turn every ticked item into an ordna task.
- Under each item is a **`< Fable: … >`** line — my recommendation, grounded in your actual setup (token frugality, no-new-commands, multi-machine + Pi drift, 5-provider quota juggle, ordna/worktree batches, night sessions, ask-never-assume, the L1–L7 laws, and the two live fragilities).
- Verdict legend: **Build now** (high-conviction, do first) · **Build soon** (strong, queue it) · **Later** (real but sequence behind something) · **Maybe** (needs a trigger/condition) · **Skip** (not worth it for this setup) · **Overlaps-existing** (already covered; fold in, don't rebuild).
- Duplicate ideas across rounds are merged in place; the verdict notes the merge.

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

## 1. Foundation & reliability

- [x] **rtk fallback guard** — probe rtk once at init, cache result; on missing binary (or per-call ENOENT) run the raw command + notify once (XS · 0 tok)
  - `core/rtk.ts:31-38`, `jardopi-rtk/index.ts:74`; profile `rtk.binary` override exists (`profile.ts:73`) but no fallback
    - < Fable: Build now — Closes one of the two named live fragilities: `wrapBash` prepends `rtk ` with no probe, so a missing binary on any synced-but-unprovisioned machine bricks every bash call. XS, zero standing tokens, and multi-machine life (rtk installed per box, not synced) makes the ENOENT case real, not hypothetical. Highest-conviction item in the catalog. >
    - Absolutely
- [x] **Orphan-call strip** — tool-pair-guard drops orphan tool _results_ but not a dangling _call_ without a result (interrupt case); providers 400 on those too. Mirror filter, same `context` hook (XS · 0 tok; prevents hard provider rejects)
  - `jardopi-tool-pair-guard/index.ts:49,59`
    - < Fable: Build now — Symmetric XS fix on an already-shipped hook: the guard drops orphan results but a dangling call still 400s the provider, and interrupt-mid-turn is routine in long solo night sessions. Zero tokens, closes a hard-reject class the existing filter half-handles. >
- [x] **Scratch GC** — `scratchDir`/`scratchRoot` create per-session dirs and never clean up; sweep dirs older than N days on session start (S · 0 tok) — MERGE with "Scratch GC per machine"
  - `core/paths.ts:53-69`
    - < Fable: Build soon — Per-session dirs pile up unbounded across long nightly sessions on every machine (the per-machine angle is just that each box accumulates its own cruft); a session-start sweep is boring hygiene at zero token cost. Lower stakes than the fragility fixes, so soon. >
    - Jarod: I was undet the impression this was already built, look around but if not add it.
- [x] **`readJsonState` core helper** — replace ~17 hand-rolled `catch → default` sites with one helper `readJsonState(path, schema, default, {onCorrupt})` that emits a single "state file X unreadable — reset to default" notify. Not schema versioning; the defect is silence (M · 0 tok)
  - sites listed in Codebase state; model `profile.ts:177-198`
    - < Fable: Build now — Retires the second named fragility wholesale: ~17 `catch → default` sites silently reset config on a corrupt read, and `profile.ts:177-198` already proves the last-known-good pattern to copy. One core helper, zero tokens, makes every future state read honest by construction — and it's the seam the Atomic state layer should write through. >
- [ ] **Profile presets** — ship `lean` / `full` / `paranoid` profile JSONs; `listProfiles`/`writeProfile` already exist (XS · 0 tok) — MERGE with "Profiles-as-code per task class"
  - `core/profile.ts:242-271`
    - < Fable: Build soon — Dead-on for the "expose behavior as a profile, not a command" rule; `listProfiles`/`writeProfile` already exist, so this is just shipping three JSONs. It's the substrate the night-shift and paranoid toggles snap into, and "profiles-as-code per task class" is just naming conventions on top — but scaffolding, not a fragility fix, so soon. >
    - While I like this idea I think we should look into it more as its confusing me to what it does for the end user
- [x] **llm-child failure ring** — `cheapQuery` is fully fail-closed to `undefined`; capture/dream failures are invisible. Bounded debug ring (provider, exit, timeout) answers "why didn't memory grow?"; surfaces in `/doctor` (S · 0 tok)
  - `core/llm-child.ts:261-282`
    - < Fable: Build soon — `cheapQuery` fail-closing to `undefined` means a quota-exhausted or timed-out capture/dream vanishes silently — invisible exactly when the 5-provider juggle makes background-call failure most likely. A bounded ring is zero standing tokens and finally answers "why didn't memory grow?" Pairs with the `/doctor` aggregator. >
- [x] **Atomic state layer** — write-file-atomic + proper-lockfile (fixes the known worktree/seed clobber hazards)
  - < Fable: Build soon — Retires two documented recurring hazards (worktree clobber, seed-reconcile) with atomic rename + lockfile. But L7 confines runtime deps, and atomic-write-via-rename plus a mkdir-lock are ~20 dep-free lines in core — prefer that over pulling write-file-atomic/proper-lockfile. High value once it lands as the write side of the `readJsonState` seam. >
- [ ] **Edit style-lock** — never flip indent/EOL
  - < Fable: Maybe — Mechanically enforces the surgical-changes law, but oxfmt already normalizes indent/EOL on the `check` gate, so a mid-edit flip gets fixed before it ships. Value is narrow (pre-format diffs, the Markdown/non-TS files oxfmt handles differently); park it unless style churn becomes felt. >
- [x] **Tool-arg JSON healer** — at the tool_call seam, fail-open
  - < Fable: Build soon — Feasible at the tool_call seam (hooks can mutate input, `types.d.ts:766`) and fail-open makes it safe. The effort-decay routing means weak fallback providers (Kimi/MiniMax and friends) author malformed tool-call JSON more than a frontier model would, so healing before exec saves whole retry turns. jsonrepair is inline-friendly zero-dep. >
- [x] **node_modules symlink strip before op:merge** — the exact clobber in the worktree memory
  - < Fable: Build now — This is the exact clobber recorded in worktree memory: agents symlink `node_modules`, `git add -A` commits the symlink, merge deletes the real deps. Stripping before `op:merge` is XS and retires a hazard that has actually bitten batch runs — top personal ROI in the whole catalog. >
- [x] **ordna truth-reconciler** — task .md status: field as truth, flag divergence from ordna's lagging view
  - < Fable: Build now — Encodes the documented rule that the task `.md` `status:` field is truth while `ordna move`/`list` lags. In ~200-ticket batch runs a stale ordna view causes phantom collisions; flagging divergence is cheap and removes a recurring orchestration confusion. Second-highest personal ROI after the node_modules strip. >
- [x] **Pi-version drift banner + capability-probe cache** — per (machine, Pi-version)
  - < Fable: Build soon — Directly serves the documented host-drift pain: named imports of exports missing on an older Pi silently become `undefined` under jiti. A per-(machine, Pi-version) capability probe cached in `~/.pi` (L3-clean) plus a one-line session-start banner turns a silent breakage into a visible one. Standing cost is one banner line — earned. >
- [x] **L6 identity self-test after Pi upgrades** — T-151 precedent
  - < Fable: Build soon — L6 (first-party client identity on OAuth requests) is the most security-sensitive law, and a Pi upgrade is exactly what could silently break the header shaping — T-151 is the precedent. A post-upgrade self-test is cheap insurance against ever presenting as `jardopi` to a subscription provider, the one identity mistake that actually matters. >
- [x] **Auth-reality note** — which providers authed on THIS box
  - < Fable: Build soon — OAuth tokens live in `~/.pi` and don't sync, so the authed subset genuinely differs per machine — routing to a provider that isn't logged in here wastes a turn. A session-start note of which of the 5 are live on THIS box is near-zero cost and prevents dead-route surprises; folds naturally into the provider weather report. >
- [ ] **Machine handoff breadcrumb** — "last: T-203 on desktop, mid-review"
  - < Fable: Maybe — Cross-machine continuity is a real solo-multi-box scenario, but the breadcrumb has to travel between machines and `~/.pi` state isn't synced (only chezmoi-managed configs are), so it needs a deliberate sync channel — moving parts for a convenience. Nice ritual, not a fragility fix; revisit after the higher-conviction multi-machine items land. >
- [ ] **Wrong-profile detector**
  - < Fable: Later — The intent (catch a paranoid-on-laptop or lean-on-prod mismatch) fits the multi-machine + preset theme, but "wrong" needs a concrete signal to key off and none is specified. Build the profile presets and drift banner first; a detector only has something to compare against once those exist. >

## 2. Truth & verification

- [x] ⚡ **Diagnostics-on-edit gate** — `tool_result` hook on edit/ast-edit apply → run the LSP diagnostics on the touched file → append new errors (show the enclosing function with the bad line marked, not bare `file:23:36`). Fail-closed when no LSP; profile-gated for non-TS repos (M · per-use one LSP round-trip)
  - [arXiv:2405.15793](https://arxiv.org/abs/2405.15793), [swe-agent.com ACI](https://swe-agent.com/latest/background/aci/), [aider linting](https://aider.chat/2024/05/22/linting.html); `jardopi-code-intel/index.ts:167`, 3s cap (`:35`)
    - < Fable: Build now — the single best-evidenced mechanism in the entire exercise (+64% relative resolve on SWE-agent; three independent passes converged on it), and it rides infrastructure that already exists: code-intel runs the LSP, `tool_result` is the append seam. For a solo dev with no reviewer, "your edit just broke these three call sites" the same turn is the highest-leverage feedback loop available. Build the diagnostics-push + Test-on-nonzero + Pre-commit-before-yield trio as one turn/edit verification hook. >

- [x] **Outcome-grounded done-gate** — re-run build/test on the real tree before the agent may claim done [hot]
  - < Fable: Build soon — the strongest truth mechanism, but a full build/test re-run on every "done" is real time Jarod pays; gate it to fire only when a done-claim follows unverified tree changes, and lean on the cheaper Green-lie tripwire for the common case. >
- [x] **Green-lie tripwire** — last test/build exited nonzero but agent asserts pass → block turn-end [hot]
  - < Fable: Build now — cheapest, sharpest attack on the #1 documented failure (67%-self-initiated overreach study): needs only the last exit code plus a turn-end hook, zero standing tokens, pure deterministic. This is the flagship of the theme. >
- [x] **Verification receipt** — "done" emits a compact receipt (commands + exit codes + files changed): proof, not prose [orig, hot]
  - < Fable: Build now — ships as the tripwire's other half: proof assembled from data already in the session (exit codes, checkpoint's file list), no LLM, fits Jarod's receipt culture (rtk gain, unified savings receipt). >
- [ ] **Narration-vs-reality reconciler** — diff stated intent vs actual exit code, inject correction on mismatch [orig, hot]
  - < Fable: Overlaps-existing — same claim-vs-exit-code comparison as Green-lie tripwire, just softer (inject vs block). Fold it in as the tripwire's warn-mode rather than a second build. >
- [ ] **Silent-failure canary** — flag suspiciously empty/short "successes" [orig, warm]
  - < Fable: Maybe — NOT a dupe of Silent-success filter below (near-opposite: canary treats empty output as _suspicious_, filter treats it as _noise_). Heuristic and false-positive-prone since many legit commands are silent; ship only if the empty-success lie actually bites. >
- [x] **Silent-success filter** — strip stdout of exit-0 no-diff commands entirely, keep only errors [orig, hot]
  - < Fable: Build soon — token-negative and clean, but scope it tightly to genuinely no-output-needed idempotent commands; blanket-stripping exit-0 stdout would blind the agent to git log/grep/cat it needs. Overlaps the Tier-3 output-hygiene sentinel — build them as one pass. >
- [x] **Test-on-nonzero** — run test command, inject output ONLY on failure (aider) [hot]
  - < Fable: Build soon — aider-proven, only injects on failure so it stays token-lean, and it's the test-side sibling of the Tier-2 diagnostics-on-edit gate (the best-evidenced item in the whole exercise). Ship alongside it. >
  - This could be weird for the agent if he doesn't know. He'll end up looking at processes to see if its still running etc etc, how would we do this reliably?
- [ ] **Baseline-diff self-verify** — snapshot each touched file at task start, every Edit auto-returns the diff vs BASELINE (not previous edit) so cumulative drift is visible (Harvey)
  - < Fable: Later — checkpoint already auto-snapshots and the Tier-2 `/diff` gives the same drift-vs-baseline on demand; the per-Edit auto-return adds standing tokens on every edit for value the on-demand op already delivers. >
- [ ] **Repro-before-done gate** — no "fixed" until a repro test flips fail→pass (XBOW)
  - < Fable: Later — this is literally Jarod's CLAUDE.md rule ("write a test that reproduces it, then make it pass"), but mechanically detecting a genuine fail→pass flip generically is real work; strong intent, deferred until the tripwire/receipt base proves out. >
- [ ] **Variant sweep** — on fix, grep the same anti-pattern repo-wide → sibling punch-list (XBOW)
  - < Fable: Maybe — cheap and high-value as pure grep, but the auto-"on fix" trigger is fuzzy; ship as a manual op on codegraph/ast-grep the agent invokes after a fix, not an automatic hook. >
- [ ] **Grounding supervisor** — pre-delivery cheap check: every claim vs files actually read
  - < Fable: Later — a cheapQuery per turn-end scanning claims against read-files is standing spend with high false-positive risk; the Green-lie tripwire already captures the highest-value slice deterministically for free. Revisit only if hallucinated claims persist past the tripwire. >
- [x] **Citation-validity check** — file:line cites verified to still exist
  - < Fable: Build soon — deterministic and cheap (does the path exist, is the line in range), and grounded in exactly how Jarod works: this whole backlog is file:line cites, and stale cites after edits are a real drift. No LLM needed. >
  - Not sure what this means but if theres something stale we should definetly fix it
- [ ] **Perf receipts** — hyperfine auto-run on any "faster" claim, mean±σ injected
  - < Fable: Skip — niche (fires only on perf claims Jarod rarely makes), needs a hyperfine dep, and auto-detecting "faster" prose is fuzzy. Cost outweighs the rare payoff. >
- [ ] **Computed-numbers rule** — model-estimated figures flagged; prefer write-script-and-run
  - < Fable: Skip — the principle is right (Jarod's caveman-stats already refuses to let the model compute its own token numbers), but detecting "model-estimated figures" at runtime is unreliable; this belongs in CLAUDE.md as a prompt rule, not a hook. >

## 3. Context efficiency

_All the deterministic transforms below are one coherent `jardopi-toolresult` extension — one `tool_result` hook, N transforms plugging into the condenser registry, none adding a model-facing tool (L1/L2 stay honest). Build On-demand unfold + Output-hygiene + ANSI-strip first (zero-LLM foundation), then the lossy transforms gated behind unfold._

- [x] ⚡ **File-skeleton rewrite on large reads** — read of a large file → replace body with a tree-sitter outline (imports + fn/class/method signatures + line ranges) plus "read L120–180 for body"; a 600-line file collapses to ~40 signature lines. Gate on a line-count threshold (S · 10–50× on browse-heavy sessions)
  - [aider repomap](https://aider.chat/2023/10/22/repomap.html); grammars in `jardopi-ast-edit`/`jardopi-codegraph`
    - < Fable: Build soon — the ⚡ flagship of the tool_result pass and the biggest raw-token win in a long browse-heavy night session, riding grammars jardopi already ships. Don't ship it before On-demand unfold lands, or a hidden body becomes a re-read the agent can't recover; these two are one unit. >
- [x] **Smart pruning (replaces blind truncation)** — today compaction middle-out-truncates EVERY text block >8000 chars regardless of recency/importance; evolve to OpenCode's model: prune only when aggregate tool output >40K and prunable ≥20K, protect last 2 turns, never prune skill/goal/memory parts (M · stops over-truncating recent/important while cutting bulk older spew)
  - `jardopi-compaction/index.ts:33,263`; OpenCode ref verified (deepwiki.com/sst/opencode/2.4)
    - < Fable: Build soon — a genuine delta over the shipped blind truncator, not a new system: it fixes the real defect that a fresh 8K tool_result gets mangled the same as stale spew. Protecting goal/memory/skill parts also keeps the shipped memory stack from being eaten by its own compactor. >
- [x] **Output-hygiene rules (ACI polish)** — three SWE-agent findings: (a) empty-output commands return an explicit "no output" sentinel; (b) grep/search collapses to filenames + counts; (c) oversized dumps truncate to head + tail + error-lines with "N lines elided, re-run with range" (S · net negative, compounds)
  - [swe-agent.com ACI](https://swe-agent.com/latest/background/aci/) (MIT)
    - < Fable: Build now — pure deterministic, zero-LLM, net-negative tokens that compound every turn: exactly the token-culture bet rtk/inclean already make. Lowest-risk brick in the whole tool_result ext and a natural first commit for it. >
- [x] **Read cache** — re-read of an unchanged file (path + content-hash match) → ~13-token "unchanged since earlier read" stub instead of full body. Must live in `tool_result` (S · full file body saved per genuine re-read)
  - seam `types.d.ts:778`; pi-lean-ctx precedent (Apache-2.0)
    - < Fable: Build soon — MERGE with round-3 "Read-ledger dedup" (§F), same mechanism. The line already names the right seam: this cannot be a tool_call substitution (platform fact: tool_call hooks only block/mutate-input), so tool_result is the only home — build it there and dedup on content-hash so a stale-then-changed file re-expands correctly. >
- [x] **ANSI/progress-noise strip** — inclean scrubs _input_ only; bash _output_ (progress bars, `\r` redraws) hits context raw for NORTK/piped/non-rtk commands. Deterministic regex scrub (S · CR/ANSI bulk on noisy builds, zero LLM)
  - `jardopi-inclean/index.ts:22`; rtk `SHELL_CONTROL` (`core/rtk.ts:14`)
    - < Fable: Build now — closes a real asymmetry: rtk's SHELL_CONTROL only cleans the rtk path, so every piped/NORTK build dumps raw `\r` spew into context. Deterministic regex, zero LLM, and the rtk-fallback guard (Tier 1) makes non-rtk output more common, so this pairs with it. >
- [x] **On-demand unfold** — safety net under all the above: stubbed/skeletonized/pruned output gets a stub-id; `retrieve` op fetches the original from `~/.pi/agent/jardopi/` (L3-clean). Segments already persist transcripts (M · per-use only; makes aggressive pruning safe)
  - `jardopi-compaction/segments.ts`
    - < Fable: Build now — this is the keystone, not an add-on: it's what makes File-skeleton, Read cache and Smart pruning safe to be aggressive, and it stores to ~/.pi so L3 stays clean. Build it first so the lossy transforms above are reversible from day one. >
- [x] **Repo-map op on codegraph** — Aider's large-repo mechanism: PageRank the def/ref graph, binary-search how many top signatures fit a ~1k token budget, personalize toward files in play. On-demand op + optional once-per-session inject (M · ~1k once/session if injected; 0 op-only)
  - [aider repomap](https://aider.chat/docs/repomap.html) (Apache-2.0, technique); `jardopi-codegraph` (search/callers/callees/impact ops exist)
    - < Fable: Build soon — but op-only, skip the session auto-inject. The graph already exists in codegraph, so this is one more verb, and pull-when-needed keeps standing tokens at zero; a 1k once-per-session inject is a cost that has to earn itself and shouldn't be the default for a token-frugal solo dev. >
- [x] **MCP result trimmer** — strip verbose JSON to used fields
  - < Fable: Build soon — this is not its own feature, it's the first per-tool condenser instance; ship it inside the tool_result ext under the condenser registry below. Real payoff given the 7-server ≈ 67k MCP surface already flagged in the cost cluster. >
- [x] **Per-tool condensers** — each noisy tool (mysql dumps, swagger, web) gets its own prune rule via a condenser registry [orig, hot]
  - < Fable: Build soon — this IS the architecture of jardopi-toolresult, not a separate feature: make it the registry that Output-hygiene, ANSI-strip, Read-cache, File-skeleton and the MCP trimmer all register into. One ext, one tool_result hook, N deterministic transforms — L1/L2 stay honest and new noisy tools plug in without a new hook each time. >
- [ ] **Attention condenser** — cheap-LLM ranks tool results by importance, keeps top-N, no summary text [hot]
  - < Fable: Later — the deterministic transforms above capture most of the value at zero LLM cost, whereas this spends a cheapQuery per condensation for a fuzzier result. Hold it until deterministic pruning is shipped and demonstrably not enough; standing LLM cost has to earn its place here. >
- [x] **`request_condensation`** — the model itself signals "compact now" as an op [hot]
  - < Fable: Maybe — cheap to add as an op on compaction (not a new tool), but low urgency since compaction already fires on thresholds. Worth it only if the model reliably knows "compact now" better than the size trigger does, which is speculative. >
  - I think this would be good if done right, if we tell the model something like "Hey its recommended to compact at X%, while you dont have to you should consider based on your task and what you're doing"

_All eleven above are one coherent `jardopi-toolresult` extension: On-demand unfold + Output-hygiene + ANSI-strip are the zero-LLM foundation (build now), File-skeleton + Read-cache + Smart-pruning are the higher-value lossy transforms gated behind unfold (build soon), Per-tool condensers is the registry they all plug into, and the two LLM condensers are Later. Don't scatter them across compaction (269 lines already) or into separate exts._

## 4. Memory & recall

- [x] **Memory retrieval scoring: recency · importance** — Generative-Agents score = exp-decay recency + importance (rated once at write) + relevance; two multipliers on the existing hybrid ranker (XS–S · ~0 tok)
  - [arXiv:2304.03442](https://arxiv.org/abs/2304.03442); jardopi hybrid ranker (T-197)
    - < Fable: Build now — genuine DELTA: T-197 ranks semantic+BM25 relevance but the line implies no recency-decay or write-time importance yet, and these are two cheap multipliers on the existing ranker. Rate importance inside auto-capture (T-199), which already runs a boundary cheapQuery, so there's no new LLM call. >
- [x] **Failure memory** — extend capture with failed-tool→fix pairing (`tool_result.isError`); inject a short hint on repeat of a known-bad command. Reflexion +11% HumanEval; keep lessons terse, inject only on recurrence (M · ~0 standing; boundary cheap-LLM already paid)
  - `jardopi-memory/index.ts:293`; [arXiv:2303.11366](https://arxiv.org/abs/2303.11366)
    - < Fable: Build soon — DELTA over generic auto-capture: pairing isError→fix and injecting only on a deterministic command-hash recurrence is a distinct mechanism the current fact extractor doesn't do. High personal ROI for a solo dev who re-hits the same errors across long sessions; the boundary cheapQuery is already paid, so standing cost stays ~0. >
- [x] **Goal re-injection post-compaction** — goal restores on `session_start` (`goal:149`) and `agent_settled` (`goal:157`) but nothing on `session_compact`; copy the T-201 pattern (XS · one short message at compaction)
  - `jardopi-goal/index.ts:149,157`, `jardopi-memory/index.ts:503`
    - < Fable: Build now — MERGE with grab-bag "Focus-chain cadence goal-reinjection" (Cline). It's a one-line gap-fill on a hook that already exists, riding the exact T-201 post-compaction pattern, and losing the goal after every compact is a real long-session failure. Ship the compaction restore first; a per-N-calls cadence re-stamp is the broader version and is the same idea as Todo-recitation in the context theme. >
- [x] **Playbook injection (microagents)** — OpenHands: small static task-specific snippets injected only when a deterministic trigger fires (touch a Dockerfile → Docker gotchas). Zero-embedding keyword/path match, fail-closed inject (S · tiny static, only on trigger)
  - [arXiv:2407.16741](https://arxiv.org/abs/2407.16741), [arXiv:2506.03011](https://arxiv.org/abs/2506.03011) (MIT)
    - < Fable: Build soon — DELTA (static curated snippets, not learned sqlite memory), and on-brand: zero standing tokens, fires only on a deterministic trigger. Build it as ONE trigger→inject mechanism that also serves Trigger-recall memory and Path-glob recall below, rather than three near-identical features. Caveat: it needs Jarod to author playbooks, so value is opt-in. >
    - This sounds like a good idea if we can research the pitfalls AI agents normally have
- [ ] **Trigger-recall memory** — each memory carries a "when to recall" trigger matched against current context, injected only when it fires (Devin KB)
  - < Fable: Maybe — partial overlap with the shipped T-201 post-compaction re-search, which already surfaces relevant memory reactively; the only delta is proactive per-turn trigger-firing, which adds a standing match cost. Fold into the unified trigger→inject mechanism from Playbook injection rather than building separately. >
- [ ] **Pin-note-to-context** — the `/pin` users want minus the missing host seam: pin a short note re-injected into footer + `context` hook every turn, reusing goal's persistence (MemGPT is the maximal version — start here) (S · ~50 tok/turn while pinned)
  - `jardopi-goal` pattern (entry `jardopi.goal`); [arXiv:2310.08560](https://arxiv.org/abs/2310.08560)
    - < Fable: Maybe — it mostly overlaps the goal ext (a sticky note vs the task objective is a thin distinction) and carries ~50 standing tok/turn while active. If built, make it an op that reuses goal's persistence, not a new slash command (house rule), and require explicit clear so it can't silently accrue tokens. >
- [ ] Memory-Bank-style decisionLog as a distinct memory type + decision auto-capture [orig]
  - < Fable: Later — likely overlaps auto-capture (T-199), which already extracts decisions as facts; a distinct typed category buys little unless decision-recall becomes felt pain. Not worth the schema churn now. >
- [ ] Path-glob memory recall on file open [orig]
  - < Fable: Maybe — genuinely useful ("notes about this file" on open) but it's the same trigger→inject mechanism as Playbook/Trigger-recall, so ship it as one glob-triggered case of that, not standalone. Requires per-path tagging discipline to pay off. >

**Per-tool `memory` ops** — delta-vs-overlap against the shipped sqlite-vec + auto-capture (T-199) + dream (T-200) + hybrid-rank (T-197) stack:

- [ ] namespaces/scopes — user/session/project
  - < Fable: Later — a real delta (the shipped store is effectively single-scope) but organizational, not a capability gain; scoping earns its complexity only if project-vs-global memory bleed becomes actual pain for this solo, multi-project setup. >
- [ ] multi-signal retrieval — semantic+BM25+entity
  - < Fable: Overlaps-existing — semantic+BM25 is exactly what the T-197 hybrid ranker already is; only the entity signal is new. Fold entity into the existing ranker if wanted; don't build as a feature. >
- [ ] contradiction detector on add [orig]
  - < Fable: Maybe — dream consolidation (T-200) already reconciles/dedupes offline, so an add-time contradiction check is mostly a latency-vs-batch tradeoff on work dream already does. Later unless stale contradictions are surviving between dream runs. >
- [x] op:why provenance [orig]
  - < Fable: Build soon — the standout small win here: a cheap op returning where a memory came from directly serves the ask-never-assume culture (trust what's recalled before acting on it). Stamp the source at write-time in auto-capture; it also feeds `/doctor`-style introspection. >
- [ ] validity windows/supersession
  - < Fable: Later — overlaps dream's reorganize/supersede behavior; explicit time-boxed validity is a nicety on top of what T-200 already does to stale facts. Revisit only if dream proves too coarse. >
- [ ] op:export/import
  - < Fable: Maybe — the multi-machine angle is real (Pi drift, per-box state), but the sqlite file under ~/.pi can be synced directly or via chezmoi, so a dedicated export/import op is redundant unless selective/partial transfer is needed. Low priority. >

## 5. Scope & drift control

- [x] **Ask-vs-assume classifier** — cheap LLM proposes the clarifying question instead of letting the agent guess (literally Jarod's rule as a hook) [orig, hot]
  - < Fable: Build soon — the flagship of this theme: it encodes Jarod's #1 house rule (ask-never-assume) as infrastructure instead of prompt hope, and he answers fast so the friction is tolerable. Gate it (edits / destructive ops / low-confidence only) so the standing cheapQuery doesn't over-trigger into approval-fatigue theater — the tuning is the whole risk. >
  - Yes this is great but too many questions blows it out of proportion and uses up a lot of tokens.
- [x] **Detour counter** — exploration calls since last edit, threshold triggers "restate plan or ask" [orig, hot]
  - < Fable: Build soon — deterministic and zero-LLM (just count read/search calls between edits), and it targets the exact long-night-session rabbit-hole where drift happens. The "restate plan or ask" nudge lands squarely on the ask-never-assume rule. >
  - Research would have to be done when this is best suited, but its a good idea for as long as it doesnt waste obsessive tokens. On a /goal maybe.
- [x] **Scope-guard** — flag edits beyond stated task files [hot]
  - < Fable: Build soon — directly enforces the surgical-changes law (CLAUDE.md §6). Its one dependency is "stated task files": derive allowed paths from the goal ext or the active ticket, and it shares that declared-paths mechanism with §G's Blast-radius fence, so build the declaration once and let both read it. >
  - Absolutely, an agent should NOT be allowed to edit something without reading it first.
- [x] **Blast-radius preview** — before multi-file batches ("N files, M lines, touches auth/db") [orig, hot]
  - < Fable: Build soon — MERGE with Diff-size budget below; they're the same deterministic count-and-gate. Zero-LLM, and flagging sensitive paths before a big edit is high value given Jarod's parallel-worktree batches where blast radius compounds. >
- [x] **Diff-size budget** [hot]
  - < Fable: Build soon — merged into Blast-radius preview: line-count is the metric, sensitive-path flag + threshold is the gate, one deterministic check. Enforces surgical-changes mechanically rather than by prose. >
- [ ] **Assumption ledger** — surfaced in statusline, re-checked at completion [orig, hot]
  - < Fable: Maybe — the ask-never-assume instinct is right, but detecting "assumptions" is fuzzy (needs cheap-LLM or self-report) and the Ask-vs-assume classifier is the sharper, act-at-the-moment version of the same idea. Prefer that; revisit the ledger only if a post-hoc audit view is wanted. >
- [ ] **Over-engineering sniffer** — background cheap-LLM flags unrequested abstraction [hot]
  - < Fable: Later — it's literally the Simplicity-First global rule, but a background cheapQuery per edit is standing cost for a subjective, noisy signal. The deterministic Dead-code sentinel + copy-paste guard (npm section) catch concrete over-engineering cheaper; do those first, keep the LLM sniffer as a later maybe. >
- [ ] **Plan-adherence checker** [hot]
  - < Fable: Skip as standalone — it has no artifact of its own and dissolves into Scope-guard (are edits in scope?) + Detour counter (still on plan?) + §G Plan-gate. Building it separately duplicates all three. >
- [ ] **Plan-gate with editable preview** — >N steps → numbered plan, user edits inline, approved plan becomes the todo
  - < Fable: Later — heavier UX than the cheap deterministic guards above, overlaps Pi's own plan mode, and the editable-preview→todo flow is real build. Worth it eventually as the front-end that feeds Scope-guard its allowed paths, but the count-and-gate items deliver drift control sooner and cheaper. >

## 6. Safety, sandbox & guardrails

- [x] **Seatbelt deny-default bash wrap** — `sandbox-exec` wrap of the bash tool, children inherit the boundary free [hot]
  - < Fable: Build soon — macOS-native real enforcement (seatbelt), children inherit for free, and the biggest genuine safety upgrade in the catalog. Weigh the friction: for a solo dev who trusts his own box, ship it profile-gated and opt-in, deny-write-outside-cwd, with the shadow dry-run below as the on-ramp. >
  - I feel it should be opt-in, this highly depends on memory usage, also because this is run on all different kinds of machines we would need to ensure to not mess up windows or linux. I feel Permissions covers this but maybe not, let me know.
- [ ] **Per-risk-tier profiles** — ai-jail-style tiered sandbox profiles [hot]
  - < Fable: Later — refinement on top of the base wrap; build the single deny-default profile first, add tiers only once the base earns its friction. >
- [x] **Trusted-folders write allowlist** [hot]
  - < Fable: Build soon — this is part of the base seatbelt design (where writes are permitted), not a separate feature; ship it with the wrap. >
- [ ] **Network egress allowlist** [hot]
  - < Fable: Later — egress control's real payoff is blocking prompt-injection exfil, so it pairs with the untrusted-content quarantine; second wave after write-sandboxing lands. Seatbelt can enforce it natively. >
- [x] **Two-axis control** — approval-policy × sandbox-mode (Codex) [hot]
  - < Fable: Build soon — this is the profile _shape_ for the sandbox work (one field composing approval-policy × sandbox-mode), not a standalone build. Design the seatbelt feature to this model from the start. >
  - 
- [x] **YOLO-mode re-typed per invocation, never persisted** [hot]
  - < Fable: Build soon — small, principled, and directly extends Jarod's `/fuckit` accountability instinct: a bypass must be re-consented each time, never sticky. Cheap safety hygiene. >
  - Session scoped, so I believe this is already implemented but do research
- [x] **Seatbelt shadow dry-run** — sandbox as previewer ("this command wanted to write outside cwd") [orig, hot]
  - < Fable: Build soon — arguably the best _first_ move: run under seatbelt in report-only so Jarod sees "this wanted to write outside cwd" with zero blocking. Observe-before-enforce is the low-friction path to trusting the wrap on a machine he already trusts. >
  - Yes but if I do long running things overnight I dont want to be bogged down by 100 different questions and things, it would kill productivity. 
- [ ] **Tiered auto-escalation** — strictest first, one-key "+network" re-run [orig, hot]
  - < Fable: Later — a UX polish on the sandbox (fail strict, one-key widen); depends on the base wrap and tiers existing first. >
- [x] **Egress ledger in statusline** — hosts touched per session, first-seen flagged [orig, hot]
  - < Fable: Build soon — pure observability, token-free, no enforcement friction, and it surfaces exfil attempts (first-seen host flagged) even before the allowlist ships. Strong standalone value; statusline already exists to host it. >
- [ ] **egress.allow manifest** — never-clobber pending-approve semantics [orig, hot]
  - < Fable: Later — the config file for the egress allowlist; the never-clobber/pending-approve semantics are exactly Jarod's proven seed-reconcile pattern, but this only matters once egress enforcement exists. >
- [x] **Untrusted-content quarantine** — session that read web/MCP content loses high-privilege actions until human re-arms [hot]
  - < Fable: Build soon — the real prompt-injection defense (lethal-trifecta), and genuinely important given the many MCP servers loaded. Keep the touch light: taint-track then gate the _specific_ high-risk actions (push, external send), not a full session lockdown on every web read, or the friction kills adoption. >
- [ ] **Trust-tier per tool with provenance banners** [hot]
  - < Fable: Later — the UI layer (this content came from untrusted web/MCP) atop the taint tracking the quarantine already needs; build the two together, quarantine first. >
- [ ] **Two-key confirmation for prod-shaped commands** [orig, hot]
  - < Fable: Maybe — "prod-shaped" detection is fuzzy and Jarod is solo working mostly on a personal repo with no prod infra, so the highest-stakes case is thin. More relevant scoped to the mysql tool's destructive-guard than as a general layer. >
- [ ] **Guarddog-style typosquat/malware check** — cheapQuery on lockfile diffs BEFORE install commands get authored [orig, hot]
  - < Fable: Build soon — targeted cheapQuery at exactly the right seam (lockfile diff before `npm install` is authored), and Jarod's L7 dep-minimalism means it fires rarely so it's near-free. Real supply-chain payoff for the token cost. >
- [ ] **Semgrep gate on the Edit surface** — scan the payload before it lands on disk (Open Interpreter safe_mode ported from exec to authoring) [orig, hot]
  - < Fable: Skip — semgrep is already killed-with-receipts (LGPL engine, cross-file commercial since Dec 2024, a whole SAST product on a minimal harness). The Tier-2 diagnostics-on-edit gate already scans-before-it-lands via the LSP jardopi already runs. >
- [ ] **Blast-radius fence** — task declares allowed paths, block seam denies outside, explicit widen required
  - < Fable: Later — mechanizes the surgical-changes law, but requires declaring allowed paths upfront (friction) and overlaps the scope-guard/detour-counter cluster; valuable, but sequence it after the sandbox work that shares the block seam. >
- [ ] **Layered pre/mid/post guardrails + Watchtower audit** — scores EVERY session against the repo's own laws (check ran? banned §1 paths? AI cruft?) with a violations log
  - < Fable: Maybe — the full layered-guardrails framing is heavy, but carve out the one narrow, deeply-grounded check: a post-session tripwire for banned §1 paths (CLAUDE.md's absolute zero-AI-files-in-repo law). That slice alone is cheap and worth it; skip the rest. >
- [ ] **Approval-first for irreversible ops** — draft-then-approve for push/publish/delete
  - < Fable: Overlaps-existing — the shipped semantic bash guard already blocks the sharpest irreversible ops (force-push, rm-rf, reset --hard) with a catastrophic floor. The incremental delta (draft-then-approve for npm publish / plain push) is marginal on a solo personal repo. >
- [ ] **Risk-classified autonomy levels per tool call**
  - < Fable: Overlaps-existing — subsumed by Two-axis control plus the profile `autonomy` field already proposed in the grab-bag; per-call risk classification adds standing overhead for little beyond what the composed profile posture gives. >
- [x] **Plan-gate with editable preview** — >N steps → numbered plan, user edits inline, approved plan becomes the todo
  - < Fable: Maybe — aligns with ask-never-assume and Pi likely has a plan mode to build on, but it's a bigger UX build and leans toward the friction/new-surface Jarod avoids. Ship as a profile toggle if at all. (Dup with Scope theme — same item.) >
  - Pi does NOT have a /plan feature, we def should consider adding one witht his in mind.
- [ ] **Cross-family veto on destructive ops** — one cheapQuery to a DIFFERENT provider: "would you run this?"; block on disagreement [orig, hot]
  - < Fable: Maybe — the shipped deterministic guard already blocks the known-catastrophic set for free, so the veto's marginal value is only gray-area destructive commands the regex misses, at the cost of a cross-provider call. Layer it above the guard, fire only on gray-area ops, and mind L6 (present as that provider's first-party client). >
- [ ] **Confidence-gated wisdom-of-crowds** — fan out + vote only when the cheap model self-reports low confidence [orig, hot]
  - < Fable: Skip — multi-model voting is a team-scale pattern that rarely earns its cost for a solo shop, and self-reported confidence is an unreliable gate. Token-frugal culture says no. >
- [ ] **Model jury diff review** — "2/3 flagged" agreement tags [orig, warm]
  - < Fable: Skip — N models per diff is standing spend for a one-person shop; the single deterministic diagnostics/tripwire path catches real defects without the jury. >
- [ ] **Adversarial verifier ≠ author** — kills self-preference bias [hot]
  - < Fable: Maybe — the principle is sound and Jarod already routes across providers, but its cheapest embodiment is the deterministic Green-lie tripwire (a verifier that isn't the author). Reserve the LLM version for a targeted, on-demand verify op, not a standing second reviewer. >
- [x] **Model fallback chain** — on error/ratelimit mid-request (gemini-cli) [hot]
  - < Fable: Build soon — directly serves the 5-provider quota juggle: when one provider ratelimits mid-request, fall to the next. The one caveat that makes-or-breaks it: order the chain by the $0-sub-vs-metered economy so failover doesn't silently drop onto paid DeepSeek/OpenRouter. >
  - Pretty sure this is already created but let me know.
- [ ] **Tournament eval** — comparative-judgment-over-scores [warm]
  - < Fable: Skip — research/eval-scale methodology with no solo-dev payoff; nothing here Jarod's routing doesn't already settle. >

## 7. Cost, quota & loop control

- [ ] **Pre-call budget circuit-breaker** — enforce in the hook, not the prompt (agents ignore prose limits) [hot]
  - < Fable: Build soon — the correct insight (agents ignore prose budgets; only a hook cap is real) and dead-center of Jarod's token culture. Session cost math already lives in core (session-usage.ts), so the breaker has its input for free. >
- [x] **Loop detector** — trips before the budget cap [hot]
  - < Fable: Build soon — deterministic (hash recent tool_call payloads) and the natural partner to the budget breaker: catch the runaway repetition before it burns the cap. >
- [x] **Token-free loop shadow** — hash recent tool_call payloads; near-dup cycle gets a synthetic "already tried this, prior output attached" result instead of re-executing [orig, hot]
  - < Fable: Build soon, with a platform caveat — `tool_call` hooks can only `{block, reason}`, not substitute a result (types.d.ts:766), so you can block the near-dup cycle at that seam but the "prior output attached" half must ride the block reason or a separate context injection. Block-the-dup is the safe, buildable core; the synthetic-result part is the constrained bonus. >
- [x] **Burn-rate speedometer** — ETA-to-cap in statusline [orig, hot]
  - < Fable: Build soon — token-free statusline element and the math already exists (sessionCost, usage windows in core). Cheap glanceable value for long night sessions. >
  - Implement ONLY if it can be reliable.
- [x] **MCP startup-cost audit** — 7 servers ≈ 67k tokens before you type [hot]
  - < Fable: Build soon — the most grounded item here: this very environment loads serena, claude-mem, chrome-devtools, filesystem, context7, headroom, Gmail/Calendar/Drive — real standing bloat. A token-free per-server cost report tells Jarod exactly what to prune. >
  - I think this should just be implemented directly into "/ context" Maybe we re-invent context as a different name but to show audit of everything and whats using context etc etc etc.
- [x] **MCP result trimmer** — strip verbose JSON to used fields [hot]
  - < Fable: Build soon — deterministic output trim on the `tool_result` seam, but build it as one instance of the per-tool condenser registry (Context efficiency), not a bespoke MCP-only path. Same seam, one mechanism. >
- [x] **Condenser cost meter** — "rtk gain" but for context pruning [orig, hot]
  - < Fable: Later — measures the condenser/pruning pass, so it needs that pass to exist first; then fold it into the Unified session savings receipt (rtk+inclean+compaction+slop) rather than a standalone meter. >
  - Yes absolutely! We should have a command that can show us which of our plugins is doing the absolute best at saving tokens. Just like rtk gain I like this a lot. All of the savings in 1 (maybe fold it into the new context command (or whatever its renamed as)
- [ ] **Provider weather report at session start** — which of 5 windows sunny/storming + posture
  - < Fable: Build soon — highest personal ROI in the quota cluster: a one-shot session-start read of the 5 windows (core/usage.ts:12 already fetches them), token-cheap, turns the quota juggle from internal routing state into a one-glance ritual. >
  - Not entirely sure what this means, I think statusline kinda already does this no?
- [ ] **Quota arbitrage advisor** — cheapest capable provider up NOW for this role/effort
  - < Fable: Build soon — the actionable half of the weather report (recommend, don't just display); serves the effort-decay routing and the $0-sub-vs-metered economy. Ship the two as one feature. >
- [ ] **Task-scoped forecast** — "this effort exhausts Claude Pro in ~40min"
  - < Fable: Later — appealing but the estimate is shaky (burn depends heavily on task shape), and a wrong forecast erodes trust fast. Land the weather report + burn-rate speedometer first; forecast is the harder third step. >
- [ ] **Wait-for-reset nudge**
  - < Fable: Build soon — small, principled, saves real dollars: when a free window resets in minutes, nudge to wait rather than fall to metered. Rides the same usage-window data as the weather report. >
- [x] **Metered-spend sub-ledger** — real $ on DeepSeek/OpenRouter fallback vs $0 sub turns
  - < Fable: Build soon — the core cost math is OAuth-zeroed (sub turns show $0); this is the exact inverse Jarod needs — surface the *non-zeroed* metered spend so paid fallback is visible, not silent. Directly serves the sub-$0-vs-metered reality. >
  - Not entirely sure what this one means.
- [ ] **Decay/collapse receipts on subagent cards**
  - < Fable: Later — nice visibility into the effort-decay routing internals, but niche and tied to the subagent-card surface; lower priority than the session-level quota tools above. >
- [ ] **Quota-aware ultracode fan-out sizing**
  - < Fable: Later — genuinely shaped to the ~200-ticket ordna batch reality, but sizing a fan-out against live quota is a meatier build with the flaky-ordna and node_modules-clobber hazards in the way. High value, defer until the batch tooling is steadier. >
- [x] **OAuth-expiry banner**
  - < Fable: Build soon — token-free, grounded in the multi-machine per-box `~/.pi` OAuth reality, and prevents a mid-session auth face-plant. Pairs with the Tier-2 `/doctor` oauth-expiry check — same probe, one surfaced as a banner. >
  - Yes /doctor is a great idea
- [ ] **Cross-vendor-reviewer preflight**
  - < Fable: Overlaps-existing — "is the reviewing provider up and authed before I dispatch" is just the weather report plus the OAuth-expiry banner applied at dispatch time; no separate build once those two land. >

**Local-model plumbing** — pairs with the effort routing and the shipped memory stack.

- [x] **Qwen3-Embedding + local reranker** — MTEB-top local embedder for memory retrieval [hot]
  - < Fable: Build soon — the memory ext currently uses fastembed (a network-dependent embedder); a top-MTEB local embedder + reranker removes that dependency and upgrades recall quality, free at query time on Apple Silicon. Runtime deps stay confined to the memory owner-ext (L7-clean). The one real capability upgrade to the shipped sqlite-vec stack. >
  - Depends on memory usage, the goal isnt to blow up machines, it must reliably run on an 8GB Ram Mac Mini. This is NOT a Local LLM forward harness, users can connect local LLM to Pi if they wanted but we don't build around them because the average user doesn't have a $6k computer to run good agents. 
- [ ] **MLX/Ollama as cheapQuery backend** — free background calls [hot]
  - < Fable: Build soon — cheapQuery powers auto-capture, dream, naming, and every future boundary-LLM feature in this backlog; a local MLX/Ollama backend makes all of them $0 and quota-free — enormous given the 5-provider juggle and that background calls fail silently when quota's exhausted (the llm-child failure-ring problem). Feature-detect and fall back to the provider chain. Highest-leverage infra bet for the whole background-LLM surface. >
- [ ] **Embedding-similarity or classifier-based strong/weak routing** [hot]
  - < Fable: Later — the effort-decay routing + manual model selection already handle the strong/weak decision, and an embedding-classifier router is standing complexity for a call he mostly makes deliberately. Trigger: auto-routing by task shape proves it beats the hand-tuned routing. >

## 8. Environment & invocation truth

- [ ] **Invocation memory** — atuin's SQLite queried at the tool_call seam to rewrite the agent's guessed command into YOUR canonical invocation for this cwd
  - < Fable: Maybe — Clever use of the tool_call mutate-input seam, but it presumes atuin is installed and couples to its SQLite schema, and silently rewriting the agent's command cuts against ask-never-assume unless it surfaces the swap. Overlaps "Your-gate-not-mine," which gets the same win from repo scripts with no external DB dependency — prefer that. >
- [ ] **Env-drift guard** — mise/brew-bundle resolution BLOCKS "node 18 required, 22 active" before the cryptic failure
  - < Fable: Build soon — Wrong runtime version is a classic cryptic-failure turn-waste, and blocking on a `.mise.toml`/`.nvmrc` mismatch before exec is a pure hook. Feature-detect the version manager (don't hard-require mise), and it catches the failure at the seam where prose limits can't. Multi-machine makes version drift more likely, not less. >
- [ ] **Your-gate-not-mine** — discover the repo's real gate (pre-commit/just/npm scripts) and run that
  - < Fable: Build soon — Encodes this repo's own law generically (CLAUDE.md §4: `npm run check` is THE gate): read `package.json` scripts / pre-commit config and run the real gate instead of a guessed `npm test`. S, no new dependency, and it kills the "ran the wrong verification" turn — a direct fit for the evidence culture. >
- [ ] **Task-discovery menu** — just/task/mise/npm unioned, ranked, doc-commented
  - < Fable: Maybe — Useful when dropping into an unfamiliar repo, but Jarod mostly works his own known projects where the gate is already `npm run check`. Lower stakes than "Your-gate-not-mine" (the actionable subset); build that first and this becomes a thin listing op if still wanted. >
- [ ] **Shellcheck-in-the-loop** — every agent-authored bash linted pre-exec (pure hook)
  - < Fable: Maybe — Catches quoting/glob bugs, but linting every bash call adds a shellcheck round-trip on the same hot path the rtk chokepoint already sits on, and most agent bash is one-liners where shellcheck is noise. Worth it only gated to multiline/heredoc scripts; as an always-on pre-exec hook the latency tax isn't earned in a token/latency-frugal setup. >
- [ ] **Surgical commit composer** — lazygit hunk-staging + non-interactive rebase-todo ("make this 3 logical commits")
  - < Fable: Later — Splitting a working tree into N logical commits is genuinely useful, but it's the heaviest item in the cluster (hunk-staging + rebase-todo scripting; note interactive rebase is unavailable in this environment), commits happen only-when-asked here, and it overlaps the lighter Commit co-pilot. Polish, not recurring pain — after the commit helpers prove out. >
- [ ] **Ground-truth flow store** — mitmproxy captures real API shapes while you exercise the app; agent reads typed summaries instead of hallucinating from docs
  - < Fable: Maybe — Real captured API shapes beating doc-hallucination is a strong idea, but mitmproxy is a standing proxy (moving parts) and the setup tax is real for solo use. The netpeek/CDP network-reader in Debugging and the swagger ext already cover much of "see the real request" more cheaply — prefer those; revisit only if API-shape hallucination stays a felt pain. >
- [x] **Data plumber** — sqlite-utils: any JSON/CSV output → in-memory SQL
  - < Fable: Later — Querying JSON/CSV output as SQL is handy for data-analysis tasks but off the main path of a coding-agent setup, and it leans on sqlite-utils being installed. Genuinely useful when it's useful, but not a recurring need in this repo's work — park it. >
  - MAYBE! This is up for debate as its not uncommon for API responses I work with to be 20k lines long and heavily nested, would this save heavy tokens?
- [ ] **Universal read** — pandoc/rga: PDF/docx/ipynb/sqlite as first-class context
  - < Fable: Later — Extends read to PDF/docx/ipynb via pandoc/rga (rga is AGPL — shell-out only, never vendor, per the licenses note). Real capability, but a code repo rarely needs binary docs as context; the value is occasional. A shell-out shim if/when a task actually needs it, not proactively. >
- [ ] **Config surgeon** — dasel/yq comment-safe one-selector edits
  - < Fable: Maybe — Comment-safe surgical edits to YAML/TOML beat blind Edit on config files, but it's a narrow need in a repo whose configs are mostly JSON (`.oxlintrc.json`, `package.json`) where Edit is fine. dasel/yq shell-out shim if config churn becomes felt; low priority now. >
- [ ] **Watch-loop runner** — watchexec TDD loop streaming only newly-failing tests
  - < Fable: Later — A watch-loop is a persistent process (the daemon-shape flagged as a moving-parts smell), and vitest already ships watch mode. The only novel bit — streaming just newly-failing tests — is a thin filter that doesn't justify a standing watcher. Skip the watcher; fold the newly-failing filter into the existing test op if anything. >
- [ ] **Commit co-pilot** — parse-diff + conventional-commits + commitlint gate
  - < Fable: Overlaps-existing — The caveman-commit skill already generates Conventional-Commits messages token-lean, and commits happen only-when-asked. The one non-overlapping piece is a commitlint gate, but that's a check-time lint, not a co-pilot. Fold any wanted bit into the existing commit skill rather than build a parallel path. >
- [ ] **Weak-model commit messages** — aider-validated
  - < Fable: Overlaps-existing — Routing commit-message drafting to a $0 weak provider fits the effort-decay economics, but caveman-commit already owns message generation and cheapQuery already exists to run it weak. This is a routing tweak to the existing skill (point it at cheapQuery), not a new feature — do that, don't build parallel. >
- [x] **Session-start upstream digest** — commits since last session
  - < Fable: Build soon — For solo multi-machine work, "commits since last session" is genuinely load-bearing: it surfaces what the other box or last night's batch merged, which you didn't watch happen. S, session-start one-shot, and it overlaps the round-3 Morning recap card — build them as one digest that grounds the session in real git state instead of stale memory. >
- [ ] **Pre-commit-before-yield**
  - < Fable: Build soon — Running the repo's gate (`npm run check` here) before yielding enforces CLAUDE.md §4 mechanically and stops the "handed back red" turn. Overlaps the outcome-grounded done-gate and Your-gate-not-mine — build the three as one turn-end verification hook rather than separately, but the capability is high-conviction. >
- [ ] **GHA failure-triage + git-bisect harness skills**
  - < Fable: Later — git-bisect-as-a-skill is a solid regression-isolation tool, but the GHA-triage half assumes GitHub Actions CI, and this repo's gate is local `npm run check` with distribution via `pi install`, not a GHA pipeline. Build the bisect harness if regression-hunting becomes frequent; the GHA half is low-relevance to a locally-gated personal repo. >

## 9. Protocol frontier

- [ ] **Elicitation↔ask-user bridge** — third-party servers ask structured questions through jardopi's one UI (the ask-never-assume law extended to MCP)
  - < Fable: Build soon — Literally the ask-never-assume house rule extended to MCP: route third-party servers' structured questions through jardopi's single ask UI instead of letting them guess. Strong fit with the rule and the one-UI ethos. Feature-detect host support (MCP RC churn + Pi drift is real), but the alignment is exact — build it. >
- [x] **resource_link diet** — oversized results parked as URI pointers in ~/.pi, context holds a handle not a blob
  - < Fable: Build soon — Token-frugality applied to the MCP surface: park oversized results as `~/.pi` handles (L3-clean), keep a pointer in context, rehydrate on demand. Net-negative tokens, which the culture favors, and it shares the stub-id/unfold machinery the Tier-3 pass already needs — build them together. >
- [ ] **Tasks extension** — durable long-running server work
  - < Fable: Later — MCP's durable-task primitive pays off when driving long-running server-side work, which isn't the solo-coding shape, and it depends on third-party servers implementing it. jardopi already has ordna for durable task state locally. An interesting protocol frontier with no felt pain pulling for it — park until an MCP server Jarod actually uses ships Tasks. >
- [x] **outputSchema→Typebox validation**
  - < Fable: Build soon — Extends this repo's law that external/tool I/O is Typebox-validated (CLAUDE.md §2) to MCP tool outputs, catching servers that violate their own declared `outputSchema`. Defensive, cheap, and it's the same validation seam the structured-outputs work wants. Fits the don't-trust-unknown-blindly rule exactly. >
  - Not entirely sure how this benefits the user though. Say they add and MCP that is configured slightly wrong but still works, would we just reject that and tell them too bad?
- [ ] **resource-subscribe live context**
  - < Fable: Later — A live resource subscription means updates continuously flow into context — standing token cost plus a subscription to manage, both smells for a token-frugal solo harness. The use cases (dashboards, live docs) aren't the coding-agent shape. On-demand re-fetch covers most of it; skip unless a specific resource genuinely must stay live. >
- [x] **RFC 8707 audience binding** — confused-deputy protection (L6-compatible)
  - < Fable: Build soon — Real confused-deputy hardening for a setup juggling 5 OAuth providers, and explicitly L6-compatible (security is the one area to get exactly right). Verify first whether the token audience is jardopi-controlled or Pi-owned — if it's in reach, this is the kind of security correctness worth prioritizing over convenience features. >
  - Not entirely sure what this means
- [x] **SARIF unifier** — oxlint+tsc+vitest normalized into ONE result schema with fingerprint-based new-vs-existing triage
  - < Fable: Build soon — Normalizes the three `check` tools (oxlint/tsc/vitest) into one schema with fingerprint-based new-vs-existing triage — directly serving the gate that gates every ship and the evidence culture (stable finding identity, not re-parsed prose). M, but it's the substrate the diagnostics-on-edit gate and done-gate both build on. High leverage on the workflow's chokepoint. >
  - I like this but the issue I have is other projects, other repos use different tools so hard coding oxlint+tsc+vitest would completely defeat the purpose. Some repos dont even test! 
- [x] **LSP pull-diagnostics gate + workspace/symbol + inlay hints**
  - < Fable: Build soon — Pull-diagnostics is the protocol framing of the Tier-2 diagnostics-on-edit gate — the single best-evidenced mechanism in the whole exercise (+64% relative resolve on SWE-agent); build that first. `workspace/symbol` and inlay hints are cheap additive ops on the already-running code-intel LSP client (L2-clean) that ride along. >
- [ ] **SCIP static index** — zero-latency nav
  - < Fable: Skip — Already killed with receipts in the Killed section: SCIP is Sourcegraph-scale precomputed cross-repo intel, and live LSP + the codegraph ext already cover navigation for a single personal repo. A static index layer duplicates what code-intel/codegraph do at query time. Leave it dead. >
- [ ] **W3C traceparent through the T-105 subagent channel** — whole tree = one trace
  - < Fable: Maybe — Propagating a traceparent through the T-105 channel so a whole batch is one trace is elegant for debugging ~200-ticket orchestration, and the propagation itself is cheap (an id through the existing channel). But there's no trace backend in the setup to view it, so the payoff is latent — adopt the OTel attribute naming (grab-bag, names-only) now, add traceparent if/when a collector exists. >
- [x] **Terminal escapes** — OSC 8 clickable file:line, OSC 133 turn marks, OSC 9;4 dock/tab progress (all profile toggles, zero TUI code)
  - < Fable: Build now — XS, zero tokens, pure escape sequences behind profile toggles (exactly the no-new-commands shape). OSC 8 makes the file:line citations this repo lives on actually clickable, and OSC 9;4 dock progress suits long unattended night runs. Terminal-dependent, but the profile gate handles that cleanly — high delight-per-line. >
- [x] **Structured outputs for cheapQuery** — Anthropic constrained decoding (`output_format` / strict tool use, ~99.8% schema compliance): pass the Typebox schema on internal cheapQuery paths (capture, dream) so malformed JSON becomes impossible; keep Ajv retry as the fallback (feature-detect — host version drift is real). L6-safe: an API param, not client identity (S · − kills retry loops)
  - [Anthropic structured outputs](https://platform.claude.com/docs/en/build-with-claude); `core/llm-child.ts:261`
    - < Fable: Build soon — Net-negative tokens (kills the Ajv retry loop), L6-safe (an API param, not client identity), and it fixes weak-provider malformed JSON at the source on the capture/dream paths — all on-brand. The one caveat is the open gap: host support is unverified under Pi drift, so feature-detect and keep Ajv retry as fallback. With that guard, build it. >
- [x] **Prompt-cache stable-prefix audit** — one byte changed at position N invalidates every breakpoint ≥ N; interpolated dates/modes/usernames, reordered tool lists, unstable JSON key order are silent cache killers. Deterministic lint over prompt/context assembly; move volatile bits to the tail (S · − raises hit rate every turn)
  - [Anthropic prompt-caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)
    - < Fable: Build soon — Pure cost-frugality: a one-byte prefix change silently voids every cache breakpoint after it, and the harness injects volatile bits (currentDate, modes) that are textbook cache killers. The setup already measures `cacheHitPercent` (`session-usage.ts:64`), so the payoff is observable, and higher hit-rate directly cuts the metered-fallback bill. A deterministic assembly-order lint, run periodically — build it. >
- [x] **AGENTS.md interop** (3,020-upvote issue)
  - < Fable: Build soon — CLAUDE.md §1 already anticipates an `AGENTS.md` mirror, and it's becoming the cross-tool instruction standard (the 3,020-upvote issue). Reading it when present is low-cost and future-proofs the repo for whatever agent touches it next. Modest payoff for a Pi-primary solo setup, but near-zero cost and already sanctioned — do it. >
  - Yes, while we should scan for CLAUDE.md, GEMINI.md, CODEX.md etc the default should be AGENTS.md.
- [ ] **Profiles-as-code per task class** (Open Interpreter)
  - < Fable: Overlaps-existing — This is the Profile presets idea generalized to per-task-class configs — same mechanism (`writeProfile`/`listProfiles`), same no-new-commands fit. Merge into that: ship the presets first, and "per task class" is just naming conventions on the profiles that already exist. No separate build. >

## 10. Human workflow & steering

- [x] **Two-lane steer semantics** — queue follow-up vs interrupt-inject at next tool boundary, as a profile toggle on the input-transform seam (Cursor)
  - < Fable: Build soon — Rides the existing cache-safe input-transform seam and ships as a profile toggle, not a new command — exactly the on-brand shape. On long solo night runs, choosing queue-vs-interrupt without killing the turn is real daily friction relief. >
- [x] **Approval-posture presets + autoApprove globs** — approval-fatigue research (~93% of prompts approved → per-prompt confirm is theater): VS-Code-style file-globs + approval-memory scopes + `{suggest|copilot|autopilot}` presets in one profile field
  - < Fable: Build now — The ~93%-approval research makes per-prompt confirmation theater; glob/preset approval in one profile field is the evidence-backed fix and collapses the biggest standing friction in solo long sessions. No new command, and the catastrophic-op guard still floors it. >
  - 100% agree but it must follow Permissions.
- [ ] **Turn-end hunk-gate** — review-first diff TUI as a Stop hook, per-hunk y/n/comment
  - < Fable: Later — The opposite pull to the approval-fatigue fix above: valuable ceremony for high-stakes diffs, but heavy for the night batches he approves ~93% of anyway. Ship it profile-gated after the posture presets land so it's opt-in for the risky reviews only. >
- [x] **Denial-learns-rule** — two identical denials → auto deny-rule, agent told to stop asking
  - < Fable: Build soon — The mirror of the approval-preset fix from the deny side: repeat denials should compile into a rule instead of re-prompting, cutting the same approval-fatigue theater. Small, rides the permission layer, no new command. >
- [x] **Follow-in-statusline** — file:line the agent is touching, token-free (Zed follow mode)
  - < Fable: Build soon — Token-free and lives in the statusline ext that already owns the TUI; answers "what is it touching right now" at a glance during long unattended runs. Clean fit, zero standing cost. >
- [ ] **Statusline next-action hint** — Warp message-bar pattern
  - < Fable: Maybe — Cheap in the statusline, but a reliable next-action hint needs the model to declare intent up front and can go stale mid-turn. Nice-to-have behind Follow-in-statusline, not a priority. >
- [ ] **Idle-narrator + progress-ETA** — from todo ratio
  - < Fable: Maybe — ETA-from-todo-ratio is cheap but notoriously inaccurate, and since he's at the machine on the night shift the idle-narration payoff is low. Fold the progress fraction into Follow-in-statusline rather than building a separate narrator. >
- [ ] **Attach-last-error hotkey**
  - < Fable: Build soon — A keybind is the on-brand human-UX shape, and one-key "put the last error in context" kills a real copy-paste chore in the debug loop. Pairs naturally with the netpeek/debug work in the other theme. >
- [ ] **Reasoning tripwire** — user-defined stop-phrases pause before next tool
  - < Fable: Maybe — A stop-phrase brake on the tool_call seam is cheap and could catch a runaway before a bad op, but it overlaps the loop/scope guards elsewhere in the catalog. Low priority unless a specific runaway keeps biting. >
- [ ] **`/rewind`** — 4 restore modes + ESC-ESC picker
  - < Fable: Overlaps-existing — The restore machinery already lives in jardopi-checkpoint; this is mostly a picker UI over it, and the 4-mode command duplicates the `/undo` files-only work. Build the honest files-only restore first; add the ESC-ESC picker later if the checkpoint list gets unwieldy. >
- [ ] **Persistent draft buffer**
  - < Fable: Maybe — A draft that survives interrupts is genuine long-session ergonomics, but it's TUI plumbing with no token or safety angle and no documented pain behind it. Build only if the statusline/input work is already open. >
- [ ] **Cautious-burst posture flip** — N calls then auto-revert
  - < Fable: Later — A time-boxed autonomy burst only makes sense once the approval-posture presets exist to flip between — it's a modifier on that system. Sequence it after presets + denial-learns land. >
- [x] **Turn-end notification** — native banner when a long turn finishes (`terminal-notifier`/osascript; optional ntfy.sh push; tmux click-to-focus via `$TMUX`); gate on `notify.minSeconds` (XS–S · 0 tok)
  - `turn_end` hook live; `pi.exec` available; terminal-notifier (MIT), ntfy (Apache-2.0); statusline tracks elapsed (`statusline:1387,1416`)
    - < Fable: Build soon — Cheap (turn_end hook is live, 0 tokens), and even at the machine on long night turns you tab away, so a gated banner earns its keep. Keep it profile-gated on notify.minSeconds and skip the ntfy push since he's local, not away. >
    - I like it, make sure its compadible with Mac, Linux, Windows and herdr and tmux etc etc. Implement ntfy as optional (settings or something)
- [ ] **`/diff` session changes** — checkpoint auto-snapshots every mutation and `/review` diffs two refs; missing piece is a baseline snapshot at `session_start`, then diff tree vs baseline reusing the review renderer (S · 0 tok)
  - `jardopi-checkpoint/index.ts:230-312,473`
    - < Fable: Build soon — Reuses the checkpoint snapshots and review renderer already in place, so it's a small add with real payoff — "what changed this whole session" is a constant question on long runs. Ship it as a checkpoint op, not a new slash command, to stay on-brand. >
- [x] **`/undo` (files-only, honest label)** — restore op exists; conversation restore does NOT rewind the session. Ship as "revert files to pre-turn," not "undo turn" (S · 0 tok)
  - `jardopi-checkpoint/index.ts:83,452-464`; [Gemini CLI checkpointing](https://geminicli.com/docs/cli/checkpointing/) (Apache-2.0)
    - < Fable: Build soon — The restore op already exists; this is mostly the honest "files-only, not a turn rewind" framing so it can't mislead. Wire it as a checkpoint op — it's the foundation the `/rewind` picker would sit on. >
- [ ] **Usage-window budget alert** — one-shot notify when Anthropic 5h/7d utilization crosses a profile threshold; statusline already fetches the windows (S · 0 tok)
  - `core/usage.ts:12` (`UsageWindow{utilization,resetsAt}`)
    - < Fable: Build now — Directly serves the 5-provider quota juggle: a one-shot threshold notify off windows the statusline already fetches costs nothing and prevents hitting the wall mid-run. This is the human-facing half of quota-window living. >
- [ ] **Handoff seed** — cheap LLM distills thread state into a seed prompt for a FRESH thread (Amp) [hot]
  - < Fable: Build soon — cheapQuery already powers boundary distillation (naming, capture, dream), so a seed-for-a-fresh-thread is a natural extension that turns a dirty compaction into a clean branch — valuable for the long night sessions that otherwise compact lossy. >
  - Not sure what exactly this means or what it entails.
- [ ] **Handoff-as-compaction** — compaction also emits the seed so you can branch clean instead of compacting dirty [orig, hot]
  - < Fable: Build soon — Same build as Handoff seed viewed from the compaction boundary: emit the seed at compact time so you can branch clean instead of continuing dirty. Ship the two together — the seed generator is the engine, this is where it fires. >
  -   - Not sure what exactly this means or what it entails.
- [ ] **SESSION_LOG handoff writer/loader** [warm]
  - < Fable: Skip — This is the handoff-seed idea minus the cheap-LLM distillation, and a SESSION_LOG file fights L3/§1 zero-in-repo-state if it lands in the tree. The cheapQuery handoff seed covers the need better; don't build a redundant flat-file logger. >
- [ ] **`/copy-context` markdown export** [warm]
  - < Fable: Maybe — Marginal for a solo dev with no one to hand to, though a clipboard/markdown export could feed the cross-machine breadcrumb. Low priority; the handoff seed is the higher-value continuity mechanism. >
- [ ] **Return recaps after unattended runs** [warm]
  - < Fable: Later — Fits the night-shift schedule — a recap of what happened while you stepped away pairs with the turn-end notification and morning-recap card. Build it inside the night-shift profile cluster rather than standalone. >
- [ ] Digest checkpoints for human pacing
  - < Fable: Maybe — Vague as stated and overlaps the idle-narrator/progress work; "human pacing digests" need a concrete trigger to avoid becoming token noise. Fold any real version into the statusline progress element. >
- [ ] Diff-altitude per-glob review granularity [orig]
  - < Fable: Later — A natural companion to the autoApprove-globs work — terse review for tests, full for auth/db — but only worth it once the hunk-gate and glob-approval infrastructure exists. Sequence after those. >
- [ ] `/btw` side query without derailing the run
  - < Fable: Maybe — Genuinely useful on a long run, but it needs a real sub-thread mechanism and the slash-command framing is the suspect shape. Worth prototyping as a queue/sessions op if long-run interruption becomes a felt pain. >
- [x] stdin piping — `cmd | agent`
  - < Fable: Build soon — Piping `cmd | agent` is a clean Unix-native input path that fits a CLI-heavy, token-frugal workflow — feed logs/diffs straight in without a copy-paste round-trip. Small, rides pi.sendUserMessage. >
  - Not entirely sure what this means either.
- [ ] /paste clipboard image+text op
  - < Fable: Build soon — macOS-native clipboard paste (image+text) into context kills a real friction — screenshot an error and get it in without a detour. Ship as an op; pairs with the attach-last-error hotkey. >

**Remote & async** — remote-driving and unattended runs. Mostly warm/cold for a solo at-the-desk operator.

- [ ] **Telegram control channel** — Pi-native harness exists [warm]
  - < Fable: Maybe — a Pi-native Telegram harness exists, and remote-driving a night batch from your phone is a real solo-operator fantasy, but it's a standing bot process (moving parts) and a remote-command-execution security surface. Fun, not frugal; build only if you genuinely want to check batches away from the desk. >
- [ ] **Voice-memo → transcribed task inbox** — watched dir + cheapQuery [orig, warm]
  - < Fable: Later — appealing (drop a voice note, it becomes a queued goal) and it reuses queue+goal+cheapQuery, but transcription is outside the ext surface and it's more a nights-and-weekends toy than a workflow fix. Trigger: you actually capture ideas by voice. >
- [ ] **Cron runs delivering severity-tagged results to one channel** [warm]
  - < Fable: Later — scheduled autonomous runs are a real capability but a big trust+safety step for a harness that touches your repos; the batch-orchestration tooling should mature first. Trigger: a genuinely unattended recurring task (nightly dep-audit) you'd trust to run itself. >
- [ ] **Daemon mode** [warm]
  - < Fable: Skip — a persistent background agent daemon is the maximal moving-parts / standing-process smell, and nothing in the solo night-session workflow needs the harness resident when you're not driving it. >

## 11. Debugging & observability

- [x] **`jardopi-debug` over DAP** — one tool, ops break/step/inspect/eval/trace, spawns vscode-js-debug the way code-intel spawns tsserver (L2-clean; prior art mcp-debugger, 6 langs)
  - < Fable: Build now — The single biggest new capability in the whole scan, and it mirrors an existing pattern exactly: code-intel already spawns tsserver over JSON-RPC, so a DAP client spawning vscode-js-debug is a known-good shape. One tool with ops keeps L2 honest. Highest-conviction new build. >
- [x] **DAP logpoints = zero-edit tracing** — instrument a running program with printf-style logpoints WITHOUT touching source (L3-perfect); the killer variant
  - < Fable: Build now — The killer variant of jardopi-debug and uniquely L3-clean: printf-tracing a running program without editing source is the zero-in-repo-state ideal made literal. Build it as a first-class op of the debug tool, not a separate effort. >
  - Would this and jardpi-debug add a ton of overhead? Memory and CPU usage is scarce, but if these features are a must have for debugging then I agree with it.
- [x] **jardopi-netpeek — Chromium/Vivaldi network-tab reader** (S–M · list ~10 tok/row, bodies on demand) — kills the copy-paste-cURL-into-agents workflow. CDP over `ws://localhost:9222` (browser launched with `--remote-debugging-port=9222`; Vivaldi: `open -a "Vivaldi" --args --remote-debugging-port=9222`). One tool, ops:
  - `attach` — connect, buffer Network-domain events to ext state
  - `list` — compact filterable table (method/host/path/status/size)
  - `get <id>` — full request+response incl. body (`Network.getResponseBody`) for one request
  - `curl <id>` — emit reproducible cURL
  - `har <file>` — parse a DevTools "Export HAR" export (fallback for locked-down work browsers where the debug flag isn't allowed)
  - Zero deps (raw WebSocket+JSON, same pattern as mcp/code-intel clients); MUST route through redact ext — captures cookies/auth headers. Quick-win alternative that already exists: chrome-devtools MCP plugin (`list_network_requests`/`get_network_request`).
    - < Fable: Build now — A confirmed real work pain: reading the network tab without copy-pasting cURLs and responses into the agent. Zero deps over the same CDP-WebSocket client pattern as mcp/code-intel, and the redact-ext routing for cookies/auth is the one detail to get exactly right. The HAR-file op is a smart fallback for locked-down work browsers where the debug flag is blocked. >
    - Be aware Vivaldi is NOT installed on every machine, it should use any browser available on the machine thats Chromium based
- [x] **Incident-brief-on-red** — failing output + diffs since green + blame owner auto-assembled
  - < Fable: Build soon — "Failing output + diffs since green" auto-assembled is a real turn-saver in the debug loop; drop the blame-owner piece since it's a solo repo. Rides the checkpoint diff and tool_result seams already in place. >
  - While I like the idea I think we shouldnt just dump the diff into agent context that could add 100s of lines. We should think of a different more efficent agentic way
- [ ] **Machine-doctor** — osquery/procs/duf curated queries per failure class (EADDRINUSE→port owner)
  - < Fable: Later — The EADDRINUSE→port-owner reflex is genuinely useful, but osquery/procs/duf are external tool deps and the value overlaps `/doctor`. Fold the highest-hit failure-class lookups into the doctor rather than shipping a separate machine inspector. >
- [ ] **CDP op:inspect on the web ext** — real network+console from the user's own running app
  - < Fable: Overlaps-existing — Substantially the same CDP-over-WebSocket capability as netpeek, just hung on the web ext instead of a dedicated one. Pick one home — netpeek's dedicated tool with redact routing is the cleaner design; don't build both. >
- [x] **`/doctor`** — one command aggregating health that currently fails silent: rtk binary, per-provider auth validity, profile parse, scratch size, MCP reachability, oauth expiry (M · 0 tok, human command)
  - `core/rtk.ts`, `core/llm-child.ts:53`, `core/paths.ts`, `jardopi-mcp/client.ts`
    - < Fable: Build now — Directly targets the documented silent-self-heal fragility and the multi-machine/OAuth-per-box reality: one place to see rtk-missing, expired auth, unreachable MCP before they bite. Ship as an op; it's the natural home for the machine-doctor lookups and the llm-child failure-ring surfacing too. >
- [x] **statusline: latency per turn**
  - < Fable: Build soon — Token-free and lives in the ext that owns the TUI; per-turn latency is a cheap, honest signal of when things are dragging. Bundle it with the other statusline elements as one small pass. >
- [x] **statusline: usage-limit segment**
  - < Fable: Build now — The passive-display half of quota-window living: always-visible utilization for the 5-provider juggle, complementing the one-shot budget alert. The statusline already fetches the windows, so it's nearly free. >
- [x] **statusline: context-rot meter**
  - < Fable: Build soon — For the long night sessions, a visible context-fill meter tells you when compaction is about to fire — useful and token-free. Base it on the session-usage math already in core. >
- [x] **statusline: tunable warn/critical thresholds**
  - < Fable: Build soon — Profile-tunable thresholds are the on-brand shape and a small add once the latency/usage/rot elements exist — lets the night-shift profile run quieter. Ship alongside the other statusline elements. >

**Replay & time-travel** — debugging the harness itself. Sources: clay-good/agent-replay, LOOP paper ([arXiv:2605.14237](https://arxiv.org/abs/2605.14237)).

- [ ] **Append-only JSONL trace → deterministic replay via stubs** — zero-cost re-runs of every LLM call + tool response [hot]
  - < Fable: Later — genuinely powerful for debugging the harness, but it's real infrastructure (log every LLM call + tool response, plus a stub-replay engine) for a payoff that's developer-of-jardopi, not user-of-jardopi. Segments recovery already persists transcripts; lean on that. Trigger: you're chasing a nondeterministic extension bug you can't reproduce. >
- [ ] **Fork-at-step** — rewind to entry N, change one input, watch divergence [hot]
  - < Fable: Later — depends on the trace log existing first, and "rewind to entry N, change one input" is a debug-the-agent tool with no daily-driver pull. Park with the replay engine. >
- [ ] **Replay-as-regression-test** — freeze a session's tool-call sequence as a golden fixture, re-run after an ext edit, diff the trajectory not the prose [orig, hot]
  - < Fable: Maybe — the sharpest slice of the replay idea: freeze a session's tool-call sequence as a golden fixture and diff the trajectory after an extension edit. A real testing upgrade for a 44-ext harness, but it needs the trace capture first. Trigger: an extension change silently breaks a behavior the unit tests didn't catch. >
- [ ] **Trajectory bookmarks** — mark a tool_result known-good, rewind restores context + worktree together [orig, hot]
  - < Fable: Later — overlaps checkpoint named-labels + the files-only `/undo`; "mark a tool_result known-good, rewind context+worktree together" is the checkpoint operation-log restore under another name. Build the checkpoint labels first; this is that feature's ambition. >

## 12. Batch orchestration

- [x] **Cross-agent collision preview before firing a batch** — serialize overlapping tickets
  - < Fable: Build now — Directly serves the ~200-ticket parallel-worktree batches: knowing which tickets touch the same files before firing lets you serialize the overlaps instead of hitting merge conflicts. One of the highest personal-ROI items in the catalog. >
  - While yes I like this not all repos use Ordna. We should come up with a clever way to do this.
- [x] **Ticket↔worktree binding with auto-close on clean merge**
  - < Fable: Build now — Ties tickets to worktrees and closes them from real merge state — the antidote to the flaky ordna view where the .md status field is the only truth. Retires a documented batch hazard; build it with the collision preview. >
  - Same as above, not all repos use Ordna (I honestly plan to make a extension like ordna for our own use soon). I really like the idea but I don't want to force people into my preferred/opinionated tropes.
- [ ] **Batch settle digest** — "6 agents: 4 merged, 1 conflict on auth.ts"
  - < Fable: Build soon — The morning-after-a-batch view a solo operator actually wants — "4 merged, 1 conflict on auth.ts" in one glance. Deterministic to assemble from merge results; pairs with the night-shift recap. >
- [ ] **Batch conductor** — collision graph → wave plan
  - < Fable: Later — The ambitious layer on top of the collision preview: auto-planning execution waves from the collision graph. Build the preview first and see whether manual wave-planning from it is already enough before automating the conductor. >
- [x] **Task-staleness sweep** — git log T-NNN vs open tickets
  - < Fable: Build soon — Reconciles git log T-NNN references against open tickets to catch stale ones — a direct patch for ordna's lagging view using commit history as ground truth. Small and high-value for a ~200-ticket backlog. >
  - Yes but same issues as above. We should consider adding a ordna style to our JardoPi directly instead of relying on someone elses tool. We could remove it from repos and put it in ~/.pi/ somewhere. But once again not all will use it.
- [ ] **Recurring-bug-class radar** — the repo's own EPIPE/fail-closed/clobber history as an immunizer
  - < Fable: Later — A compelling idea — mine the repo's own EPIPE/fail-closed/clobber history to warn before a known bug class recurs — but it overlaps failure-memory and playbook-injection from other passes and needs a real corpus to be accurate. Revisit once failure-memory is capturing the data it would draw on. >

## 13. Token culture & personality

**Token-culture receipts**

- [x] **Unified session savings receipt** — rtk+inclean+compaction+slop in one tally
  - < Fable: Build now — this is the flagship of the frugality-as-a-game identity; rtk gain, inclean, compaction, and slop each already track their own numbers, so summing them into one receipt is cheap and lands squarely on the "receipts, not vibes" culture. Highest delight-per-token in this theme. >
  - Yes I talked about this previously
- [x] **Caveman-everywhere output toggle**
  - < Fable: Build soon — ships as a profile toggle (no new command, rule-clean) over the model's own narration, and personality is explicitly welcome in his own tool. Keep it to the model's prose only; do NOT let it compress tool_result line-numbers/identifiers or you re-create the exact reason LLMLingua was killed. >
  - Yes the idea is caveman everywhere, where it WONT break something. Token efficiency is top priority.
- [ ] **rtk-bypass weekly review**
  - < Fable: Maybe — the accountability-receipt instinct fits, but "weekly" needs a cron/cadence and the bypass log is niche. Promote once rtk-bypass.log rotation exists and the log has enough entries to make a review meaningful; fold it into the unified receipt rather than standing alone. >
- [ ] **Compression A/B harness**
  - < Fable: Later — measuring compression strategies is standing engineering overhead for a marginal tuning gain, which cuts against the lean bias. The unified receipt already gives him the observability that matters; revisit only if he wants to defend a specific compaction change with data. >
- [ ] **/fuckit bypass accountability recap** — "while bypassed you: force-pushed Y"
  - < Fable: Build soon — rides the existing /fuckit command (no new surface) and is honest-accounting-as-receipts, serving both the token-culture identity and the safety posture: after guards are off, tell him exactly which irreversible things happened. Pure turn-end/tool_result assembly, zero standing tokens. >

**Subagents — Ambiguity-escalation is the ask-never-assume rule for agents**

- [x] **Ambiguity escalation up the T-105 channel** — child hits ambiguity → routes the clarifying question to parent instead of guessing (ask-never-assume for agents)
  - < Fable: Build now — this encodes his #1 house rule (ask-never-assume) as agent infrastructure, and the transport already shipped (T-105 subagent channel, parent-reply-file dir). Subagents currently guess at forks; wiring the clarifying question back up the existing channel is the single highest-fidelity personality-to-mechanism translation in the theme. >
- [ ] **Session archaeologist** — cross-machine "how did I solve X last month" over transcripts+commits+memory
  - < Fable: Later — genuinely useful given multi-machine + long solo night sessions, but it's a real cross-machine transcript-index build and overlaps the memory recall path. Promote when a concrete "I know I solved this before" query repeatedly fails against MEMORY.md + segments; until then it's speculative surface. >

**Night shift — shaped to the actual schedule this repo is built on**

- [ ] **Morning recap card** — first session of a new day digests last night's commits/tasks/agents
  - < Fable: Build soon — fits the solo-nights schedule exactly and costs one cheapQuery on the first session of a new day (the boundary LLM is already paid for). Reuses the auto-name/handoff pattern; low risk, real "pick up where I left off" value across the day boundary. Build with the Session-start upstream digest as one thing. >
- [ ] **Night-shift autopilot profile** — one toggle: quiet notifies, tighter scope guard, lower compact threshold, recap armed
  - < Fable: Build soon — this is a profile preset in the exact mold of the lean/full/paranoid JSONs (listProfiles/writeProfile already exist), composing toggles for his real working hours rather than adding surface. It's the composition, so its value is gated on its component toggles (scope guard, recap) existing first. >
- [ ] **Fatigue-aware confirmation escalation**
  - < Fable: Maybe — on-brand for a personal night-shift tool, but the fatigue signal is fuzzy (time-of-day + session length) and the failure mode is nagging a tired operator. Promote as a sub-toggle of the night-shift profile once that ships and proves useful, tuned conservatively. >

**Cheap deterministic guards (npm-driven)**

- [ ] Weak-model narration — cheap LLM writes status lines [orig]
  - < Fable: Skip — standing cheapQuery calls for cosmetic status prose is exactly the kind of ambient token burn the frugality culture exists to avoid, and the statusline already renders real cost/usage data deterministically for free. The receipts he values are measured, not narrated. >
- [ ] **Dead-code sentinel** — knip scoped to exports YOUR change orphaned (enforces the surgical-changes law)
  - < Fable: Build soon — mechanizes CLAUDE.md §6 / the surgical-changes law he actually cares about, scoped to only what your edit orphaned (not a repo-wide sweep). Note the codegraph dead-symbol op does much of this with zero dep off the existing graph; prefer that unless knip's export analysis proves sharper. >
- [ ] **Copy-paste guard** — jscpd the just-written block ("you recreated an existing function")
  - < Fable: Maybe — the anti-duplication intent is right, but jscpd on every write adds latency and re-creating existing functions isn't a documented pain for him. Promote if the copy-paste failure actually shows up; the codegraph/code_intel path could flag it more cheaply than a full clone-detector. >
- [ ] **Secret tripwire on tool_result** — secretlint before context
  - < Fable: Overlaps-existing — the redact ext already scrubs secrets before context; secretlint would be a second engine. Fold this into redact as its "entropy secondary signal — gitleaks" upgrade rather than standing up a parallel tripwire. >
- [ ] **Syntax-highlighted reads** — via the L2 render carve-out
  - < Fable: Later — if it stays purely human-render via the L2 carve-out it's harmless polish, but ANSI color codes in model-facing context are pure token waste and anti-frugal. Low priority either way; a personal tool doesn't need pretty reads more than it needs cheap ones. >
- [ ] **Token-budget preflight on tool_result** — tokenizer + auto-collapse
  - < Fable: Build soon — token-counting IS his culture, and this is the measurement backbone for the whole Context-efficiency pruning pass: tokenize a tool_result, auto-collapse when over budget. Pairs with the condenser cost meter and feeds the unified receipt; @anthropic-ai/tokenizer is inline-friendly zero-dep. >
  - Not entirely sure what this means

## 14. Per-tool upgrade menu

- **web**
  - [x] op:map — sitemap inventory pre-fetch
    - < Fable: Later — sitemap inventory only earns its op slot for site-wide crawls, which isn't his dominant web pattern (fetch/search + deep-research fan-out is). Promote if a recurring "map this whole doc site first" need appears. >
  - [x] search-then-extract combo — full content for top-k hits, one op
    - < Fable: Build soon — collapses the search→fetch-top-k dance he already runs in the deep-research skill into one op, saving round-trips and tokens. Clean fit with how he actually uses web. >
  - [ ] ensemble extraction fallback — Readability→Trafilatura
    - < Fable: Later — a genuine extraction-quality upgrade, but Trafilatura is a Python shell-out / Readability an owner-ext dep, and single-extractor is fine until thin results become felt pain. Bundle with a broader web-tool pass. >
  - [ ] op:diff — re-fetch URL, return only changed sections [orig]
    - < Fable: Maybe — useful for watching a release/docs page for changes, token-lean by design. Promote if he starts polling pages; otherwise niche. >
  - [x] llms.txt preference
    - < Fable: Build soon — a cheap pre-check that fetches the curated llms.txt instead of raw HTML directly serves the frugality culture, and it's an emerging standard worth being early on. Trivial to add. >
  - [x] tiered fetch escalation (wigolo mechanism, reimplemented) — plain HTTP first, headless browser ONLY when SPA/challenge markers detected, remembered per domain [hot]
    - < Fable: Build soon — avoids paying browser-boot cost on the ~90% of fetches that are plain HTML, and the per-domain memory is L3-clean state in ~/.pi. Reimplementing the mechanism (not copying AGPL wigolo) is the license-clean path he already flagged. Strongest web item. >
  - [ ] byte-offset provenance excerpts + explicit failure labeling instead of silently thin results (wigolo mechanism) [warm]
    - < Fable: Later — explicit "this came back thin" labeling fits the anti-green-lie/truth culture, but it's lower urgency than tiered fetch. Bundle both into one web-tool pass; the honesty upgrade is the smaller half. >
  - [ ] wigolo as allowlisted MCP server — plug github.com/KnockOutEZ/wigolo into jardopi-mcp, allowlist ONLY search+fetch (10-tool schema flood otherwise); 18-engine fusion + bot-protection for tough sites, zero build. AGPL-3.0 = fine to use/self-host, never copy source [warm]
    - < Fable: Skip — a standing MCP server is exactly the startup-token cost his frugality flags (7 servers ≈ 67k tokens before you type), even allowlisted to two tools. Reimplement the tiered-fetch mechanism above instead; that's the same capability without the standing surface. >
- **swagger**
  - [x] OpenAPI autodiscovery — RFC 8631 / /openapi.json
    - < Fable: Build soon — removes the manual "point me at the spec" step in the exact workflow the tool exists for. Cheap, obviously earns its slot. >
  - [ ] op:call try-it-live with env-var auth
    - < Fable: Build soon (conditional) — turns swagger from read-only into execute, a real capability jump if he does live API work; gate auth via env vars and route mutating calls through confirmation. If swagger is mostly spec-reading for him, drop to Later. >
  - [ ] auth-probe — fail fast naming the missing env var [orig]
    - < Fable: Build soon — cheap companion to op:call that turns a cryptic 401 into "set FOO_TOKEN," saving a debugging turn. Ship it together with op:call, not separately. >
  - [ ] response-schema preview
    - < Fable: Later — the response shape is already in the OpenAPI doc the tool reads, so this is marginal convenience. Low priority against the call/auth pair. >
  - [ ] request chaining
    - < Fable: Skip — feeding one response into the next request is workflow logic the model can drive itself; baking it into an op adds schema complexity that doesn't earn its keep on a minimal-surface harness. >
- **mysql**
  - [x] EXPLAIN cost-tree render + EXPLAIN ANALYZE op
    - < Fable: Build soon — real DB work benefits from a legible cost tree, and it's a clean additive verb on a tool with live connections. Pairs naturally with the cost-budget gate below. >
  - [x] destructive-query guard — UPDATE/DELETE without WHERE
    - < Fable: Build now — mysql is the highest-stakes tool and this is its exact footgun; it mirrors the bash semantic guard philosophy (guard.ts) applied to SQL. Do this before any other mysql op. >
  - [x] cost-budget gate — EXPLAIN rows > threshold → warn [orig]
    - < Fable: Build soon — a cheap pre-flight that warns before a million-row scan, riding directly on the EXPLAIN op. Natural bundle with the EXPLAIN render. >
  - [ ] rolled-back-shadow default — every query in auto-rollback txn unless op:write [orig]
    - < Fable: Build soon — excellent default-safe design: exploration never mutates unless he explicitly says op:write, matching the guard-by-default / paranoid-profile posture. Caveat: DDL doesn't roll back cleanly in MySQL, so the guard must special-case schema statements. >
  - [ ] schema-diff op
    - < Fable: Later — useful around migrations but not a frequent need for a personal setup; lowest-priority mysql item. Promote if migration work picks up. >
- **code_intel**
  - [x] op:hover
    - < Fable: Build soon — pure additive verb on the already-running tsserver, and this is a TS-heavy, maximum-strictness codebase where type-at-position pays off constantly. Near-zero risk. >
  - [x] op:code-actions — apply server quick-fixes
    - < Fable: Build soon — auto-applying import-adds and quick-fixes directly speeds the strict-TS edit loop, additive on the existing LSP client. Highest-value code_intel verb after hover. >
  - [ ] op:signature-help
    - < Fable: Later — genuine but the model rarely needs interactive param hints mid-authoring the way a human editor does. Lower value than hover/code-actions; add if it proves wanted. >
  - [ ] op:call-hierarchy
    - < Fable: Overlaps-existing — codegraph already ships callers/callees/impact ops; LSP call-hierarchy duplicates that surface. Use codegraph, skip the redundant verb. >
  - [x] rename-preview count [orig]
    - < Fable: Build soon — cheap confirm-before-blast on an already-destructive rename ("this touches N sites"), fitting the surgical-changes / ask-first posture. Small, high-fit. >
  - [ ] more language servers via capability negotiation
    - < Fable: Later — the repo is TS-primary, so extra servers are speculative until a non-TS repo becomes a felt need. The negotiation plumbing is worth designing for, but ship it when a second language actually shows up. >
    - Using only TS i feel backs us into a corner here. Many people don't use typescript at all. How hard and how much would it be to add more servers that only load dynamically?
- **codegraph**
  - [x] dead-symbol detection — zero-caller exports
    - < Fable: Build soon — codegraph already builds the def/ref graph, so zero-caller detection is nearly free and enforces the anti-dead-code law without a knip dependency. Prefer this over the npm Dead-code sentinel. >
  - [ ] diff-scoped impact — "what did I break" = one op [orig]
    - < Fable: Build soon — scopes the existing impact op to uncommitted changes, answering the exact question he asks after every edit. Strong fit with the surgical-changes discipline; high value-per-line. >
  - [ ] unused-file/dep detection
    - < Fable: Later — housekeeping that overlaps knip and dead-symbol detection; useful occasionally but lower priority than the diff-scoped and zero-caller ops. Promote during a dedicated cleanup pass. >
- **checkpoint**
  - [x] named labels — jj bookmarks
    - < Fable: Build soon — turns the opaque shadow-snapshot list into a legible timeline he can navigate; flagged in his own Top picks. Cheap, foundational for the other checkpoint items. >
  - [ ] operation-log restore — restore workspace to any prior op
    - < Fable: Later — powerful but a real design lift (an op-log model on top of snapshots). Named labels + the existing restore + files-only /undo cover the common cases first; build this only if per-op time-travel becomes a felt need. >
  - [x] auto intent-labels — "ast_edit apply" → action timeline [orig]
    - < Fable: Build soon — derives a label automatically from the op that triggered each snapshot, so the timeline self-describes with zero user effort. Ship alongside named labels; together they make the snapshot list actually readable. >
  - [ ] op:revert-specific
    - < Fable: Later — granular file/hunk revert is nice, but the files-only /undo covers the common "undo that last turn" case. Add granularity once whole-snapshot restore proves too coarse in practice. >
- **agent**
  - [ ] capability-scoped spawn — tool-allowlist per teammate = least-privilege by construction [orig]
    - < Fable: Build now — this directly encodes his documented "specialists least-privilege, general is the daily driver" pattern, and it serves both the ~200-ticket batch orchestration and the safety posture. Least-privilege-by-construction is strictly better than hoping a subagent behaves. >
    - Is this not how it already worked? The orchestrator calls upon a subagent which already has permissions it has to follow?
  - [ ] merge-preview — compressed diff summary before merge [orig]
    - < Fable: Build soon — batch merges are exactly where his documented node_modules-symlink clobber hazard bites; a compressed diff preview catches the bad merge before it lands. High personal ROI given the memory of that recurring pain. >
  - [ ] shared task list
    - < Fable: Later — ordna is already his shared task substrate across batches, so an in-flight shared list overlaps it. Revisit only if live batch coordination (beyond ordna) proves painful. >
  - [x] fire-and-forget handles
    - < Fable: Build soon — non-blocking spawn plus later collection matches how he actually runs large parallel worktree batches; blocking on each agent doesn't scale to ~200 tickets. Natural fit with the batch-orchestration workflow. >
    - Pretty sure we already do this no? WHat do you mean
  - [ ] hidden internal-only subagents
    - < Fable: Maybe — useful for internal helpers (e.g. hosting the ask-vs-assume classifier off the model's tool surface), but it adds a concept. Promote when a concrete internal-only helper actually needs a home. >
- **ast_edit**
  - [ ] YAML rule library — versioned codemod recipes
    - < Fable: Later — reusable ast-grep codemods are valuable, but rule-authoring is upfront cost and the rules need an L3-clean home (~/.pi, not the repo). Build when a recurring codemod actually appears; don't pre-populate a library speculatively. >
  - [ ] rule-from-example — before/after pair → synthesized rule [orig]
    - < Fable: Maybe — delightful lowering of the codemod barrier, but rule synthesis is non-trivial. Promote only if the YAML library ships and authoring friction turns out to be the real blocker. >
    - Not entirely sure waht these 2 mean and how they'd benefit
- **atlassian**
  - [ ] issue templates
    - < Fable: Skip — solo personal repo runs on ordna, not Jira workflows; templates serve a team ritual he doesn't have. >
  - [ ] bulk transition by JQL
    - < Fable: Skip — bulk board management is team-scale; no evidence he runs Jira at that volume. The mysql destructive-guard matters far more than any atlassian op here. >
  - [ ] board/sprint view op
    - < Fable: Skip — sprint views are team ceremony; ordna is his actual task surface. Trigger to promote any atlassian item: a paid engagement that puts him in Jira daily. >
- **tasks**
  - [x] dependency edges — blocked hidden until unblocked
    - < Fable: Build soon — his parallel worktree batches need ordering, and dependency edges are precisely the "serialize overlapping tickets" collision-avoidance he wants. Strong fit with the ~200-ticket batch reality. >
  - [x] staleness sweep [orig]
    - < Fable: Build soon — with ~200 tickets and a documented ordna-lag problem (task .md status is truth, ordna's view trails), a sweep against git log T-NNN keeps the board honest. Matches a known pain directly. (Same as Batch-orchestration Task-staleness sweep — one build.) >
    - THis is nice but once again we plan on moving ordna as a extension (we'll probably do that this ticket batch so). Also not ALL tickets are T-NNN some could be MEM-NNN or J-NNN. So thats difficult
  - [ ] urgency scoring
    - < Fable: Later — prioritization is a judgment call he makes, and auto-scoring is speculative without a clear signal to rank on. Lower priority than dependency edges and staleness. >
- **redact**
  - [x] entropy secondary signal — gitleaks
    - < Fable: Build soon — entropy/gitleaks catches the high-entropy secrets pattern-matching misses, and redact is the one extension where a false negative is genuinely costly. This is also where the npm "Secret tripwire" belongs. >
  - [x] session-scoped secret memory — hash once-redacted values, auto-redact recurrences [orig]
    - < Fable: Build soon — cheap consistency win: a value redacted once stays redacted all session, storing only hashes (L3-clean, no plaintext). Closes the "redacted on line 10, leaked on line 400" gap. >
  - [x] allowlists
    - < Fable: Later — reduces false positives, but only worth it once over-redaction is actually annoying him. Start without it; add when the noise is felt. >
- **profile**
  - [x] op:explain — "why did it do that" → which setting controls it + current value [orig]
    - < Fable: Build soon — as the profile grows (lean/full/paranoid presets, night-shift, autonomy, plus every toggle these ideas add), a "which setting caused this and what's its value" op keeps the profile-driven design legible. Directly serves the no-new-commands / expose-as-profile preference. >
  - [ ] autonomy field — `review|auto` flips permissions + plan-mode together [orig]
    - < Fable: Build soon — one dial composing permissions + plan-mode matches the profile-preset pattern exactly and overlaps the night-shift-autopilot toggle. Clean, no new command, high fit with how he wants toggles exposed. >
    - Pretty sure doing /review already does READ only permissions.

## Maybes

Real but not now. Each verdict names the trigger that would promote it.

**From QOL pass**

- [ ] `/retry [harder]` escalation ladder (S–M)
  - < Fable: Skip-for-now — it's a new command (against the house rule) and effort routing already lets him pick a stronger model manually. Trigger: a repeatable "weak first attempt, want stronger retry" pattern frequent enough to justify a profile op instead of a command. >
- [ ] Test-loop op scoped to touched files (S)
  - < Fable: Later — the diagnostics-on-edit gate covers the fast-feedback need first and more cheaply. Trigger: TDD loops become frequent and full-suite runs are slow enough that a scoped test op earns its slot. >
- [ ] `/history` type-to-filter (S)
  - < Fable: Later — new command, and finding past sessions isn't a documented solo pain yet. Trigger: session count grows enough that navigation hurts, at which point it merges with the Session-archaeologist story. >
- [ ] Exit recap via cheapQuery (S)
  - < Fable: Later — the Morning recap card covers the cross-session "what happened" need better, and a standing per-exit cheapQuery is ambient token cost. Trigger: he specifically wants end-of-session summaries distinct from next-morning digests. >
- [ ] Stale-read→edit guard (S)
  - < Fable: Later — a real correctness guard, but the harness already errors when a file changed under an Edit, so the marginal coverage is thin. Trigger: a stale-edit clobber actually bites in a multi-agent/worktree session. >
- [x] Bash-timeout retry hint (XS)
  - < Fable: Maybe — genuinely trivial (XS) and could be grabbed anytime, but low frequency keeps it out of the now-queue. Trigger: bash timeouts recur often enough to be a papercut. >
- [ ] fff walk cache (XS, latency only)
  - < Fable: Skip — latency, not tokens, is the payoff, and latency isn't his optimization axis. Trigger: file-walk latency becomes noticeable on a large repo; even then it's a comfort fix, not a frugality one. >
- [ ] Rules-inject caching (XS)
  - < Fable: Later — overlaps the prompt-cache stable-prefix audit, which is the sharper lever on the same problem. Trigger: fold it into that cache-hit work rather than building standalone. >
- [ ] rtk-bypass.log rotation (XS)
  - < Fable: Later — housekeeping the log doesn't need until it grows. Trigger: the bypass log grows unbounded, and it pairs naturally with the rtk-bypass weekly review from the token-culture theme. >
- [ ] Checkpoint retention/GC (S)
  - < Fable: Later — overlaps the Scratch GC pattern and shadow checkpoints aren't a disk problem yet. Trigger: ~/.pi checkpoint storage balloons; reuse the scratch-sweep mechanism when it does. >
- [ ] OAuth provider dedup (M)
  - < Fable: Later — M-sized for a problem that isn't felt; the bigger multi-machine story is OAuth-per-box auth reality, not dedup. Trigger: duplicate provider configs actually cause auth confusion across his 5 providers. >
- [ ] Crash-loop breaker descoped to per-hook strike counter (M)
  - < Fable: Later — feasible despite the no-extension-load-seam platform fact (wrap handlers with a strike counter), and it's adjacent to the rtk-chokepoint fragility class. Trigger: the first crash-looping hook that bricks a session; until then M-cost with no incident to justify it. >
- [ ] `/doctor` auto-run on session_start (S)
  - < Fable: Later — depends entirely on /doctor shipping first, and auto-run trades session-start latency for convenience. Trigger: /doctor exists and manual-run proves he forgets to run it. >

**From wide-net pass**

- [ ] **Memory graph pair — A-MEM link-at-capture + HippoRAG PPR retrieval** (M) — typed links between facts at capture, then Personalized-PageRank retrieval (+20% multi-hop QA) · [arXiv:2502.12110](https://arxiv.org/abs/2502.12110), [arXiv:2405.14831](https://arxiv.org/abs/2405.14831)
  - < Fable: Later — the biggest recall capability jump available, but the current hybrid ranker + MEMORY.md `[[name]]` linking already covers single-hop, and his own note gates it on "felt pain." Trigger: multi-hop "how did these facts connect" queries repeatedly fail; the existing `[[name]]` links are a lightweight precursor to lean on first. >
- [ ] **Voyager procedural skill library** — verified-working command sequences saved as named indexed recipes · [arXiv:2305.16291](https://arxiv.org/abs/2305.16291)
  - < Fable: Skip-leaning — Anthropic Skills (which he already uses: caveman et al.) cover reusable procedures, and staleness/success-detection are real hazards. Trigger: a specific verified command sequence needs deterministic replay; even then, start with a manual `skill save` op, not auto-capture. >
- [ ] **Architect/editor two-pass split** (M–L) — best-quantified quality win in the field (~85% on aider's board) · [aider](https://aider.chat/2024/09/26/architect.html)
  - < Fable: Later — his fable/opus routing plus ast-edit already approximate the plan-then-edit split, so the marginal quality gain is smaller here than aider's numbers suggest, and M–L is heavy. Trigger: edit quality on complex multi-file changes visibly lags despite routing. >
- [ ] **Oracle/consult op** — read-only escalation to a stronger model in isolated context, returns verdict only (Amp pattern — port pattern only)
  - < Fable: Later — routing already escalates and worktrees cover isolated second-opinion runs. Trigger: he wants a stronger-model verdict without spawning a full worktree agent; the cross-family-veto-on-destructive-ops is the sharper, cheaper version of this instinct. Port the Amp pattern only, no code (proprietary). >
- [ ] **AI-comment watch mode** — `AI!` comments in the editor trigger turns via `pi.sendUserMessage` · [aider watch](https://aider.chat/docs/usage/watch.html) (Apache-2.0)
  - < Fable: Skip-leaning — the sendUserMessage seam exists, but a persistent file watcher is standing moving parts that sit awkwardly against the dep-free/simplicity bias. Trigger: in-editor `AI!`-comment-driven flow becomes a workflow he actually wants; the daemon is the real cost, not the trigger. >
- [ ] **OpenHands condenser schema** — SWE-tuned compaction summary fields (goals/progress/what's-left/critical-files/failing-tests) (MIT)
  - < Fable: Later (verify-first) — this is mostly an open-gap verification task: check whether segments recovery (T-201) already writes equivalent fields before spending. Trigger: the parity check shows a real gap in what compaction preserves. Cheap to investigate, so do the check opportunistically. >
  - Look into this yourself, should we have a templated compaction ?
- [ ] **scc repo-stats inject** — [boyter/scc](https://github.com/boyter/scc) (MIT)
  - < Fable: Skip — injecting LOC stats into every session is standing context cost for rarely-used numbers, which is anti-frugal. Trigger: repo-scale stats ever demonstrably help a session onboard; even then, on-demand op beats standing inject. >
- [ ] **git-absorb commit-hygiene op** — [tummychow/git-absorb](https://github.com/tummychow/git-absorb) (BSD-3)
  - < Fable: Later — his commit workflow is manual and commit-only-when-asked, so auto-absorb is niche. Trigger: he adopts a fixup-heavy commit flow; pairs with the surgical-commit-composer if that lands. >
- [ ] **OTel GenAI attribute naming for usage logs** — names only, no SDK dep
  - < Fable: Later — no external observability backend is consuming these logs today, so the naming convention buys nothing yet. Trigger: usage logs get exported to an OTel-aware sink; names-only means it's cheap exactly when that day comes. >
- [ ] **whisper.cpp dictation** — MIT, outside ext surface
  - < Fable: Later — voice input isn't an established preference and it lives outside the extension model. Trigger: voice becomes a wanted night-shift affordance; it would pair with the voice-memo→task-inbox idea if dictation ever gets pursued. >
- [ ] **jujutsu op-log undo** — Apache-2.0, watch-only; concept worth stealing if VCS workflow ever shifts
  - < Fable: Skip — the repo is git and jj isn't in the workflow. Trigger: an actual VCS migration to jj; until then the op-log concept already partly informs the checkpoint operation-log/named-label ideas, which is the reusable part. >

## Killed — with receipts

Not checkboxes — dead, with reasons. No Fable line needed; the receipt is the verdict.

- **Semantic bash guard** (was audit backlog #6) — **Already shipped.** `permissions/guard.ts:5-11,257,561` unwraps sudo/env/xargs/timeout/nice/eval/`bash -c`, extracts `$()`/backticks, blocks rm-rf/reset --hard/force-push; catastrophic floor on every allow (`permissions:511`). Only possible gap: recursion into `python -c`/`node -e` interpreter bodies (unconfirmed; ~XS if missing).
- **Auto session titles** — Already shipped: `registerAutoName` (`jardopi-sessions/index.ts:448`) fires on `turn_end` via cheapQuery.
- **Literal `/pin` (compaction-immune messages)** — No host seam; compaction is wholesale summarize-from-here. Redirected to Pin-note-to-context (Memory theme).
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
