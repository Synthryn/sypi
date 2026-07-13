# Decisions — building _my_ Pi setup, stone by stone

Every decision needed to turn the [`claude-to-pi/README.md`](../claude-to-pi/README.md) survey into a concrete build plan. **I rebuild features my own way — I do not install/adopt anyone's plugin.** Where the README said "install, don't build" (pi-claude-auth, pi-lsp-client, pi-ast-grep, senpi builtins), that's re-framed here as _rebuild it my way, using their source only as a reference._

## How to use this file

- Each decision: **What** it is → **Options** → **My suggestion** (with reasoning) → **Your call** (blank — I fill this).
- Fill `**Your call:**` for each. Anything left blank = go with my suggestion.
- Decisions are grouped; **Group A (foundations) shapes everything else — decide those first.**
- Feature → decision map is complete: every §8 backlog item (#1–14), every §9 item (#15–24), the §9.2 extras, and the §4 structural gaps are covered.

Legend: 🏗️ big build · 🔩 small build · 🔁 rebuild-from-reference · ⏭️ probably defer · ⚠️ risk/ToS flag

---

## Group A — Foundations (decide first; they constrain every stone)

### A1. Overall architecture

**What:** how the whole thing is shaped.
**Options:** (a) one monolithic fork of pi-mono (senpi/oh-my-pi style); (b) many small independent extensions loaded via `settings.json` `packages`; (c) hybrid — stock Pi + one "meta" extension that registers several tools.
**My suggestion:** **(b) many small independent extensions.** Keeps me on upstream Pi (no rebase tax), lets me build/test/drop one stone at a time, and matches Pi's extension-first design. Forks (senpi/oh-my-pi) are maintenance-heavy and against the "rebuild my way" goal.
**Your call:** Small independant extensions so they aren't relying on each other.

### A2. Where the code lives

**What:** repo/dir layout for my extensions.
**Options:** (a) `pi-forge/pi-buildout/` monorepo, one dir per stone; (b) one git repo per extension; (c) vendored straight into chezmoi dotfiles like nvim is.
**My suggestion:** **(a) + (c) combined** — author in `pi-forge/pi-buildout/<stone>/`, then vendor the built extensions into chezmoi (`dot_pi/agent/extensions/`) so they sync to every machine exactly like the vendored nvim config. No npm account needed.
**Your call:** New repo, new folder in projects called "jardo-pi"

### A3. Distribution / install mechanism

**What:** how Pi loads them on each machine.
**Options:** (a) `settings.json` `packages` with local paths; (b) npm publish + install; (c) chezmoi writes them into `~/.pi/agent/extensions/`.
**My suggestion:** **(c) chezmoi-managed local extensions**, referenced from a chezmoi-managed `~/.pi/agent/settings.json`. Same model as the `maple-dev` dotfiles work — one source of truth, zero drift, no publishing.
**Your call:** C

### A4. Language + build

**What:** what I write extensions in.
**Options:** (a) TypeScript via jiti (Pi's native, no compile step); (b) precompiled JS.
**My suggestion:** **(a) TypeScript + jiti** — matches Pi's loader, no build step, Typebox schemas for tools as the README documents.
**Your call:** Typescript yes.

### A5. Naming / branding

**What:** namespace so my extensions group together in Pi's startup list.
**Options:** (a) prefix like `pf-` (pi-forge) or `jarod-`; (b) no prefix.
**My suggestion:** **prefix `pf-`** (e.g. `pf-hashline`, `pf-checkpoint`). Groups visually, avoids collisions with any real `pi-*` package.
**Your call:** "jardopi-"

### A6. Testing harness

**What:** how I verify an extension actually works (not just typechecks).
**Options:** (a) rebuild a senpi-qa-style sandbox driver (mock-model loop + CLI smoke + TUI drive); (b) lightweight manual smoke only; (c) mock-loop only.
**My suggestion:** **(c) start with a mock-model loop + CLI smoke**, grow toward (a) if stones get complex. A zero-token deterministic agent-loop is worth it early since I'll build many stones. Ties to my `/goal` habit — each stone's "done" = its smoke test passes.
**Your call:** C

### A7. License on my rebuilds

**What:** license I ship under.
**Options:** MIT / private / unlicensed.
**My suggestion:** **MIT** if I ever publish, but default **private/in-dotfiles** — they're personal. Rebuilds are my own implementations, referencing others' source for behavior, not copying it.
**Your call:** MIT (this will most likely be Private repo)

---

## Group B — Auth & billing (§4 gap, §9.1, §9.3)

### B1. 🔁 Claude subscription auth — rebuild? _(README #15)_

**What:** use my Claude Pro/Max subscription from Pi with no separate login (vs. current `cco`→OpenRouter→DeepSeek workaround).
**Options:** (a) rebuild the credential-sourcing + `registerProvider({oauth})` half my way; (b) skip, stay on API/DeepSeek routing.
**My suggestion:** **(a) rebuild the credential half.** Read Claude Code creds from Keychain / `~/.claude/.credentials.json`, seed Pi's AuthStorage on `session_start`, direct OAuth refresh with write-back. This is clean and high-value. (Billing-header question is separate — B2.)
**Your call:** Idk if I want to strictly rely on Claude Code (what if I dont have it installed?), so maybe tie into Pi'snative /login function?

### B2. ⚠️ Billing-header signing — include it or not?

**What:** the `x-anthropic-billing-header` + spoofed `claude-cli/… (external, sdk-cli)` user-agent that routes billing to the **subscription** instead of pay-as-you-go. Without it, subscription auth still bills as API "extra usage."
**Options:** (a) rebuild the signing too (get subscription billing, accept grey-area ToS + version-pin brittleness); (b) credential reuse only, no signing (cleaner, but bills as API); (c) skip Claude subscription entirely, keep DeepSeek routing.
**My suggestion:** **(b) for now — credential reuse without the signing spoof.** The signing impersonates the Claude Code client to claim subscription billing; it's a ToS grey area and pinned to a CC version that breaks on updates. Revisit if Anthropic ships a sanctioned path. _This is genuinely your call — (a) is the only way to actually get subscription billing._
**Your call:** Spoof it A, use other repo's and finding as guide on how to do safely and effiectivly

### B3. 🔁 Grok subscription OAuth provider — rebuild? _(README #17)_

**What:** RFC 8628 device-code OAuth for xAI Grok, to use a Grok Build subscription instead of API credits.
**Options:** (a) rebuild now; (b) build a generic device-code OAuth helper now, add Grok on top; (c) defer until I actually use Grok daily.
**My suggestion:** **(b) build the generic device-code helper, Grok as first consumer** — the helper is reused by any future subscription provider, and Grok's flow (from oh-my-pi) is a clean reference. Gate the actual Grok provider behind "do I use Grok enough."
**Your call:** Yes rebuild the Grok implementation like how oh-my-pi does it.

### B4. Provider routing (DeepSeek/OpenRouter)

**What:** how model routing is configured (today: `cco` env vars in `agent-launch`).
**Options:** (a) keep env-routing in `agent-launch` (already works in `maple-dev`); (b) build a provider-registry extension (README #12); (c) both.
**My suggestion:** **(a) keep env-routing.** #12 (Models.dev-style registry) is explicitly a bad first stone in the README — big ongoing maintenance. My `agent-launch` profiles already cover it.
**Your call:** env routing was only a work around for claude code, Pi accepts OpenRouter as 1st class (I believe)

---

## Group C — Context & memory (§4 sessions limit, §9.2 compaction)

### C1. 🏗️ Compaction pipeline — rebuild? _(README #18)_

**What:** adaptive context compaction (Pi's session/context management is thin per §4).
**Options:** (a) full rebuild (adaptive thresholds, speculative + emergency, degradation monitor, circuit breaker, restoration tracker, tool-result truncation); (b) minimal (threshold trigger + emergency compaction + summarize-from-here); (c) skip, rely on Pi default.
**My suggestion:** **(b) minimal first**, grow toward full. Threshold + emergency + `ctx.compact()` summarize-from-here covers 80%. The degradation monitor/circuit-breaker are polish.
**Your call:** Each of (A) these should be a decision not just compiled as 1.

### C2. 🔩 Memory layer

**What:** persistent memory across Pi sessions (today I have claude-mem/headroom/serena on CC/opencode).
**Options:** (a) file-based memory injected via the `context` hook, reusing my existing `MEMORY.md` pattern; (b) rebuild a vector-memory store; (c) rebuild/port one of claude-mem/headroom; (d) none.
**My suggestion:** **(a) file-based via `context` hook.** I already maintain a `MEMORY.md` + per-fact files convention — inject relevant ones each turn. Simple, inspectable, no vector infra. Vector memory only if file-based feels thin.
**Your call:** Is Vector more token efficent, and hookable?

### C3. ⏭️ Repo map — rebuild? _(README #3, #4, #5)_

**What:** Aider-style repo map (tree-sitter definition extraction + PageRank ranking) sent every turn.
**Options:** (a) rebuild all three (#3 map, #4 tree-sitter, #5 pagerank); (b) map only, simpler ranking (by recency/imports); (c) defer.
**My suggestion:** **(c) defer.** Heavy, and Pi's read/grep tools + my nvim-tree cover discovery. Build later if the agent keeps missing cross-file context. If built, do (b) before the full PageRank.
**Your call:** Defer, but because I use codegraph a lot we should consider https://github.com/vndv/pi-codegraph remaking

---

## Group D — Editing & code intelligence (§8 #6–8, §9.2)

### D1. 🔁 Hash-anchored edits ("Hashline") — rebuild? _(README #6)_

**What:** content-hash anchors instead of exact-line matching — cuts edit tokens, kills string-not-found retry loops.
**Options:** (a) rebuild as a `registerTool` edit tool; (b) skip, use Pi's default edit.
**My suggestion:** **(a) rebuild — high ROI.** This is a daily-driver win (token savings + fewer failed edits), proven pattern in oh-my-pi. One of the first stones.
**Your call:** Rebuild

### D2. 🔁 ast-grep structural edit — rebuild? _(README #7, supersede #23)_

**What:** `ast_edit` tool wrapping the `sg` binary with preview-before-apply.
**Options:** (a) rebuild a thin `ast_edit` wrapper over `sg` (I already have `ast-grep` in the personal Brewfile); (b) skip.
**My suggestion:** **(a) rebuild thin wrapper.** Stage → preview diff → explicit resolve/apply. Small since `sg` does the heavy lifting. Reference oh-my-pi / pi-ast-grep for the two-phase UX, implement my own.
**Your call:** Rebuild

### D3. 🔁 LSP client — rebuild? _(README #8, supersede #23)_

**What:** LSP ops (rename that fixes imports, goto, refs, diagnostics).
**Options:** (a) rebuild full set; (b) rebuild rename + diagnostics only first; (c) skip.
**My suggestion:** **(b) rename + diagnostics first.** Rename-with-import-propagation (`workspace/willRenameFiles`) and live diagnostics are the highest-value ops; goto/refs I mostly do in nvim. Grow later.
**Your call:** How bad would full rebuild be? We can take code from open sourced repos to not stall us.

### D4. ⏭️ GPT apply-patch / text-tool middleware — rebuild? _(README #22)_

**What:** Codex freeform `apply_patch` (GPT models) + XML/Hermes text-tool protocols for models lacking native function-calling.
**Options:** (a) rebuild text-tool middleware (helps DeepSeek/OpenRouter if their tool-calling is flaky); (b) rebuild apply_patch too; (c) skip until a model actually needs it.
**My suggestion:** **(c) skip until needed.** Only build if DeepSeek/OpenRouter tool-calling proves unreliable in practice. Don't pre-build for models I might not lean on.
**Your call:** Isn't this the same as ast_edit/hashline edit? what benefit is this? The goal is to not overwelm the agent with a bunch of tools just one per domain that can be manipulated to doing whatever, easily, token efficent.

---

## Group E — Checkpoints, safety, permissions (§8 #1–2, #10, #13–14, §9.2)

### E1. 🔁 Shadow-repo checkpoint-per-tool-call — rebuild? _(README #1)_

**What:** snapshot the working tree after every write/edit/bash into a separate shadow git repo (pi-rewind prior art).
**Options:** (a) rebuild; (b) skip (rely on my own git commits).
**My suggestion:** **(a) rebuild.** Safety net that doesn't pollute real history; pairs with my normal git flow. Reference pi-rewind's hook usage, implement my own dedup (skip snapshot when tree unchanged).
**Your call:** A

### E2. 🔩 Three-mode restore UX — rebuild? _(README #2)_

**What:** files-only / conversation-only / both restore.
**Options:** (a) rebuild on top of E1; (b) files-only restore is enough.
**My suggestion:** **(a) rebuild** — cheap once E1 exists, and the three modes are genuinely useful (undo code but keep the chat, etc.).
**Your call:** A

### E3. 🔩 Fork/compact-aware checkpoint prompts — rebuild? _(README #13, #14)_

**What:** checkpoint on `session_before_fork`; tie `ctx.compact()` summarize-from-here to the checkpoint timeline.
**My suggestion:** **fold into E1's extension** rather than a separate stone. Same hooks, same timeline.
**Your call:** Create, but dont tie onto other extensions. Each extension should be its own domain so if its changed or removed it doesnt effect anything else

### E4. 🏗️ Permission system — rebuild? _(README #20, answers #10)_

**What:** opencode-style allow/deny (rules, JSONL storage, TUI prompts, parser-aware bash/glob/apply_patch patterns, non-interactive fallback).
**Options:** (a) rebuild full; (b) rebuild a minimal allow/deny keyed off my existing work-machine rules; (c) skip.
**My suggestion:** **(b) minimal, seeded from my `opencode.json` work-role deny list.** I already run destructive-git/SQL denies on the work machine — port that policy to Pi. Full parser-aware matching can come later. This also unblocks per-subagent scoping (F2).
**Your call:** Yes full permissions rebuild. I want to be able to block certain commands depending.

---

## Group F — Subagents & orchestration (§8 #9–11)

### F1. 🏗️ Subagent spawning — rebuild? _(README #9)_

**What:** parallel Pi instances for task distribution (base Pi has none).
**Options:** (a) rebuild via child_process/worktrees (oh-my-pi style); (b) rebuild **herdr-native** — spawn subagents as herdr panes/agents; (c) skip.
**My suggestion:** **(b) herdr-native subagents.** I already run herdr as my multiplexer — spawning a subagent as a tracked herdr agent (with its own pane/worktree) reuses infra I have and gives me visibility. Novel angle vs. raw child_process.
**Your call:** No herdr, I like how opencode does theirs. It spawns it but if you want to see what its doing you can click on it. So rebuild.

### F2. Per-subagent permission scoping _(README #10)_

**What:** restrict a spawned subagent's tools/permissions (CC frontmatter model).
**My suggestion:** **depends on E4** — once the permission system exists, scope each subagent to a rule subset. Same extension, don't build twice.
**Your call:** Yes, agents should be easily buildable and project or User scroped and easily customizable to what they have.

### F3. ⏭️ Multi-session parallel _(README #11)_

**What:** concurrent Pi sessions on the same project.
**My suggestion:** **skip a dedicated extension — herdr already gives me this** (workspace/pane per project via `proj`). No new stone.
**Your call:** Skip

---

## Group G — Prompt, goals, workflow (§9.2 dynamic-prompt / prompt-preset / goal / todo / rules)

### G1. 🔩 Dynamic system prompt + intent gate — rebuild? _(README #24)_

**What:** structured prompt builder (identity → forced intent gate → exploration discipline → tool reference → policies).
**Options:** (a) rebuild the builder; (b) adopt just the _structure_ into a static prompt; (c) skip.
**My suggestion:** **(b) adopt the structure** as my system prompt first; upgrade to a dynamic builder only if per-context variation earns it. The intent-gate idea is worth keeping regardless.
**Your call:** B but B each should be a decision

### G2. 🔩 Per-model prompt presets — rebuild? _(README #19)_

**What:** per-family system prompts (Opus vs DeepSeek vs Kimi…).
**My suggestion:** **rebuild — yes.** I run multiple families; each wants different nudges (DeepSeek terser, Opus more autonomy). Small, high daily value.
**Your call:** Yes

### G3. 🔩 Goal tracking + continuation loop — rebuild? _(README #21)_

**What:** persistent goal, TUI footer, continuation prompts that re-engage an idle agent (mirrors the `/goal` Stop-until-condition I already use).
**My suggestion:** **rebuild — yes.** This is literally the workflow I lean on. Native Pi version, tied to my "definition of done per stone" habit.
**Your call:** Absolutely yes 100%.

### G4. Todo tools + idle re-engagement

**What:** `todowrite`/`todoread`, sidebar, anti-stall loop.
**Options:** (a) fold into G3's goal extension; (b) separate stone.
**My suggestion:** **(a) fold into goal** — one "workflow" extension covering goal + todo + continuation. Less surface, one mental model.
**Your call:** a but rename off todo, goalread, goalwrite. We have no Todos. Just a Goal and checkpoints

### G5. 🔩 Rules / AGENTS.md / nested injection — rebuild?

**What:** auto-inject `.claude/rules`, `.cursor/rules`, `AGENTS.md`, `CLAUDE.md`, and nearby nested `AGENTS.md` via the `context` hook.
**My suggestion:** **rebuild — yes, cheap.** I already keep `CLAUDE.md`/`AGENTS.md`; auto-injecting them is low effort, high consistency.
**Your call:** Yes

---

## Group H — CC/OpenCode compatibility & plugin fate (§9.2 hooks layer; §2/§3 current setup)

### H1. 🏗️ CC hook/command/skill compat layer — rebuild? _(README #16)_

**What:** a dispatcher that runs my existing Claude Code skills/commands/hooks under Pi (senpi's biggest migration lever).
**Options:** (a) rebuild full (skills + commands + hooks); (b) rebuild **skills-first** (progressive-disclosure `SKILL.md` loader), then commands, then hooks; (c) skip — rewrite each skill as a native Pi extension.
**My suggestion:** **(b) skills-first compat layer.** My biggest CC asset is the skill library (caveman, the superpowers set, etc.). A `SKILL.md` loader that Pi can invoke lets that library survive the migration without rewriting each one. Commands/hooks follow. This is the single highest-leverage stone after auth.
**Your call:** Not 100% sure what this means and how it would benefit. I don't want to rely on other harnesses at all though.

### H2. Which current plugins to port / rebuild / drop

**What:** decide the fate of each thing I run today. Fill the right column.

| Plugin / tool (current)      | What it does                       | My suggestion                                                   | Your call                                                                                                                                                                                    |
| ---------------------------- | ---------------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **caveman** (skill)          | Terse output mode                  | **Port via H1** (skills-first)                                  | Yes but always ultra mode, and applies to every session and subagent                                                                                                                         |
| **rtk** (Rust token killer)  | Token-optimized CLI proxy via hook | **Rebuild as Pi tool_call hook** — proxy bash through rtk       | Yes its a requirement that the agent MUST use it at every avenue possible, but sometimes it can compact things that shouldnt be so the agents should have a way to bypass but ONLY if needed |
| **claude-mem**               | Session memory/search              | **Drop → replace with C2** file-based memory                    | Depends                                                                                                                                                                                      |
| **claude-hud / statusline**  | Status display                     | **Rebuild as tps-style widget (J1)**                            | 1000%, a detailed status display is a must                                                                                                                                                   |
| **headroom** (MCP)           | Context compression                | **Drop → replace with C1** compaction                           | Drop                                                                                                                                                                                         |
| **serena** (MCP)             | Semantic code tools                | **Rebuild hot ops as native tools (D3 LSP overlaps)**           | I dont think I even use this much?                                                                                                                                                           |
| **oh-my-opencode-slim**      | Agent roster                       | **Drop — Pi + my extensions replace it**                        | DROP                                                                                                                                                                                         |
| **MCP: codegraph**           | Code graph                         | **Rebuild native (see I1) or keep via generic MCP client**      | Rebuild native I1                                                                                                                                                                            |
| **MCP: chrome-devtools**     | Browser control                    | **Keep via generic MCP client (I1)** — not worth native rebuild | Generic                                                                                                                                                                                      |
| **MCP: fff**                 | Fast file find                     | **Rebuild native tool** — hot path, cheap                       | Rebuild                                                                                                                                                                                      |
| **MCP: memory**              | KV memory                          | **Drop → C2**                                                   | Drop                                                                                                                                                                                         |
| **MCP: sequential-thinking** | Reasoning scaffold                 | **Drop — G1 intent-gate covers it**                             | Drop                                                                                                                                                                                         |
| **MCP: jira** (work)         | Jira                               | **Keep via generic MCP client (I1), work role only**            | Keep generic                                                                                                                                                                                 |

**Your call (overrides/notes):** Theres also a thing I want to implement called "Profiles" each profile has its own set of things like permissions etc etc. Because I want specific plugins and mcps and permissions depending if im using at work or personal or whatever

---

## Group I — MCP strategy (§4 "biggest structural gap")

### I1. 🏗️ How to handle MCP at all

**What:** Pi has no native MCP. My current setup leans on several MCP servers (codegraph, chrome-devtools, fff, memory, sequential-thinking, jira).
**Options:** (a) rebuild ONE generic MCP-client extension (unlocks every existing server); (b) natively rebuild each server's capability as a Pi tool; (c) drop MCP entirely.
**My suggestion:** **hybrid — (a) then (b) selectively.** Build one generic MCP-client extension first (cheap unlock of everything I already run), then natively rebuild only the hot-path servers (fff, codegraph) for speed/token wins. Drop the ones a native stone replaces (memory→C2, sequential-thinking→G1). See H2 for per-server calls.
**Your call:** Rebuild one client that all others use and base off of

---

## Group J — TUI / quality-of-life (§9.2 extras)

### J1. Which QoL widgets to rebuild

**What:** small daily-nicety extensions. Pick which are worth it.

| Widget                | What                                         | My suggestion                                  | Your call                                                                                                              |
| --------------------- | -------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| **tps**               | tokens/sec per turn                          | **Rebuild first** — cheap, replaces claude-hud | Yes                                                                                                                    |
| **/history**          | cross-session prompt search                  | **Rebuild** — high daily value                 | Maybe? Read below.                                                                                                     |
| **/sessions**         | peek prior transcripts                       | ⏭️ defer                                       | Yes, isnt this the same as history? I always look at past sessions but rarely old prompts (I just scroll up if needed) |
| **prompt-url-widget** | GH PR/issue URL → auto-name session via `gh` | ⏭️ defer (nice, not core)                      | defer                                                                                                                  |
| **/diff, /files**     | git-status pickers → open in editor          | ⏭️ defer — nvim-tree covers it                 | defer                                                                                                                  |
| **bash-timeout**      | default+max bash timeout + policy            | 🔩 rebuild — cheap safety                      | rebuild                                                                                                                |
| **tool-pair-guard**   | strip orphan tool_result blocks              | 🔩 rebuild **if** C1 compaction needs it       | Rebuild if                                                                                                             |

**Your call:** Lot of these are useful.

---

## Group K — Sequencing

### K1. Build order (tiers)

**What:** the order I actually build stones.
**My suggestion (dependency-ordered):**

- **Tier 0 — foundations:** A1–A7 (architecture, repo, distribution, testing).
- **Tier 1 — daily wins:** B1 (Claude auth, minus B2), D1 (Hashline), G3+G4 (goal/todo), J1-tps.
- **Tier 2 — safety & context:** E1+E2 (checkpoints), C1 (compaction-min), C2 (memory), E4 (permissions-min).
- **Tier 3 — migration:** H1 (skills compat layer), I1 (generic MCP client), G2/G5 (presets, rules).
- **Tier 4 — code intelligence:** D2 (ast-grep), D3 (LSP), F1 (herdr subagents), B3 (Grok OAuth).
- **Deferred:** C3 (repo map), D4 (text-tool middleware), J /sessions, /diff, /files.
  **Your call (reorder / re-tier):** No opinion, whatever makes most sense

### K2. Definition of done per stone

**What:** when a stone counts as finished.
**My suggestion:** each stone ships with (1) its A6 smoke test passing, (2) a one-paragraph `README` in its `pi-buildout/<stone>/` dir, (3) vendored into chezmoi + loading on `mac-mini`. Tie to my `/goal` habit — the smoke test _is_ the success criterion.
**Your call:** why are you calling it stone, is that cannocal? But yes to the smoke test and paragraph but I don't want it FORCED into my chezmoi, especially if its broken and not properly tested yet. I'm not sure the best way to do this. Its a personal tool but I have like 5 laptops and desktops n servers so I want it to be easily set up at the end/

---

## Open questions for me to answer

- B2: am I willing to run the billing-header spoof for real subscription billing, or stay on API/DeepSeek? _(the one genuinely values-based call)_ Yes, its allowed n legal.
- Do I use Grok enough to justify B3 now, or defer? Yes
- H1 scope: is the skills-first compat layer worth the build, or would rewriting my ~handful of actually-used skills natively be less work? Skills first prob best because I can download new skills and not have to rewrite a bunch of stuff...modular
- I1: generic MCP client first, or just rebuild the 2–3 MCP servers I actually use and drop the protocol? Generic client and build based off that client. Small footprint, easy to install others n setuff
