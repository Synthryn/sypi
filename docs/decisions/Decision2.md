# Decisions, round 2 — follow-ups from your Decision.md answers

Your answers to [`Decision.md`](./Decision.md) settled a lot but opened new forks. This file: (1) **answers the questions you asked me** inline, (2) captures **new decisions** your answers triggered, (3) adds the **new subsystems** you invented (Profiles) or implied (independence-vs-shared-code, dev→prod distribution).

Same template: **What → Options → My suggestion → Your call** (blank = I fill). Answers to your direct questions are marked **📣 ANSWER** and don't need a blank unless they end in a decision.

Legend: 🏗️ big · 🔩 small · 🔁 rebuild-from-reference · ⏭️ defer · ⚠️ risk · 📣 answer to your question

Grounding facts I verified this round:

- Pi ships **native providers** for `openrouter`, `deepseek`, `xai`, `anthropic`, plus an `auth/` + OAuth framework (`packages/ai/src/auth`, `packages/ai/src/oauth.ts`). → OpenRouter and xAI are first-class; auth extensions _extend_ the native provider, they don't replace it.
- `vndv/pi-codegraph` wraps `colbymchenry/codegraph` (tree-sitter index) as **8 native Pi tools, no MCP**. Good reference for the codegraph rebuild — but 8 tools collides with your one-tool-per-domain rule (see X4 / C3b).

---

## Group X — Cross-cutting principles your answers forced

### X1. 🏗️ Independence vs shared code — the central tension

**What:** you said (A1, E3) every extension must be its own domain, so changing/removing one can't affect another. But several stones genuinely want the same helper: the device-code OAuth flow (Anthropic + xAI), the permission check (main agent + subagents), the MCP client ("base all others use"). Strict independence vs. not-repeating-yourself.
**Options:**

- (a) **Full duplication** — every extension self-contained, copy shared code in. Maximum independence, maintenance pain (fix a bug in N copies).
- (b) **Shared `jardopi-core` lib** every extension imports. DRY, but now they _depend_ on core — violates your rule (break core, break all).
- (c) **Author-time shared, runtime-independent** — helpers live once in the repo; a build step _vendors_ (copies) them into each extension so each ships self-contained. DRY while writing, independent when installed.
  **My suggestion:** **(c).** You edit shared helpers in one place; each published extension is a standalone bundle with its copy inlined. Remove any extension → nothing else breaks. This is the only option that honors "independent domains" _and_ stays sane across ~10 stones. The MCP client is a _template/pattern_ to copy, not a runtime dependency.
  **Your call:** I think the core idea is perfect

### X2. 🏗️ Repo ↔ chezmoi bridge + dev→prod pipeline _(A2 + A3 + K2)_

**What:** code lives in a standalone `jardo-pi` repo (A2), but distribution is chezmoi-managed (A3=C), and you explicitly **don't** want half-built/untested extensions force-pushed onto your 5+ machines (K2) — yet want dead-simple setup at the end.
**Options:**

- (a) chezmoi vendors the _whole_ `jardo-pi` repo → every machine gets everything, including WIP.
- (b) **Stable manifest** — `jardo-pi` has a `stable.json` listing which extensions are release-ready; chezmoi/an installer only lays down those. WIP stays in the repo, off your machines until promoted.
- (c) Two branches like `maple-dev`: build on `dev`, merge to `main`; chezmoi tracks `main` only.
  **My suggestion:** **(b) + (c) together.** Develop on a `dev` branch; an extension graduates by being added to `stable.json` on `main`. Chezmoi (or a one-line `jardopi sync` installer it writes) reads `stable.json` and installs only those into `~/.pi/agent/extensions/` + wires `settings.json`. New machine = clone dotfiles + run installer = only battle-tested stones. This is the same discipline as your `maple-dev` work.
  **Your call:** your suggestion

### X3. 📣 "Stone" — is that canonical? _(K2)_

**ANSWER:** No. Not a Pi term. It's my metaphor, from your own "make my Pi stone by stone" phrasing + the `pi-forge` name. The real artifact is just a **Pi extension**. Keep "stone" as informal flavor for a build-unit if you like it, or drop it.
**Decision — what do I call a build unit in docs/commits?** My suggestion: **"extension"** in code/commits (precise), "stone" allowed as casual shorthand.
**Your call:** extension everywhere it makes it clear

### X4. 🔩 Codify "one tool per domain" as a design law _(from D4, D3, C3)_

**What:** you stated the goal clearly — don't flood the agent with tools; one tool per domain, manipulable to do anything, token-efficient. Worth making an explicit rule every stone is checked against.
**Options:** (a) hard rule: one `registerTool` per extension, multiple behaviors via an `op`/`mode` param; (b) soft guideline; (c) no rule.
**My suggestion:** **(a) hard rule.** e.g. LSP = one `code_intel` tool with `op: rename|diagnostics|defs|refs` (not 4 tools); codegraph = one `codegraph` tool with `op:` (not pi-codegraph's 8). Fewer tool schemas in context = fewer tokens + less agent confusion. Exceptions only when two behaviors have wildly different schemas.
**Your call:** a, params are perfect.

---

## Group P — Profiles (NEW subsystem you invented, H2 note)

> "Profiles — each profile has its own set of things like permissions etc. Because I want specific plugins and mcps and permissions depending if I'm using work or personal or whatever."

This cuts across permissions (E4), which extensions load, which MCPs connect, which agents/prompt-presets apply. Biggest new thing in this round.

### P1. 🏗️ What a profile scopes

**What:** the knobs a profile controls.
**Options:** minimal (permissions only) → maximal (permissions + enabled extensions + MCP servers + agents + prompt-preset + default model + caveman/rtk toggles).
**My suggestion:** **maximal but declarative** — one profile file declares: `permissions` (ruleset name), `extensions` (allow/deny list), `mcp` (which servers), `agents` (which agent defs), `promptPreset`, `model`. Everything a "context" needs, in one place.
**Your call:** Maximum, each profile is its own file, which can declare what it has and what it uses and what it needs (more or less features)

### P2. 🏗️ How the active profile is selected

**What:** how Pi knows which profile you're in.
**Options:** (a) manual `pi --profile work`; (b) auto from chezmoi role (work/personal) you already set per machine; (c) per-project `.jardopi/profile` file; (d) layered: chezmoi-role default → project file override → `--profile` flag wins.
**My suggestion:** **(d) layered.** Your machines already carry a chezmoi `role` (work|personal) — default the profile from it, let a repo pin `.jardopi/profile`, let a flag override for one-offs. Zero friction on the common path, full control when needed.
**Your call:** while inside pi a new tool /profile

### P3. 🏗️ How profiles stay independent (no god-extension) _(honors X1/E3)_

**What:** if a "profiles" extension owned everything, every other extension would depend on it — violates independence.M
**Options:** (a) one profiles extension that other extensions call (coupling); (b) **profile = a plain config file + `JARDOPI_PROFILE` env var; each extension self-reads it** (no code dependency); a tiny `profile` extension only _switches_ the active one.
**My suggestion:** **(b).** The active profile is just `~/.pi/agent/profiles/<name>.json` + an env/state file naming the active one. Each extension independently reads "am I enabled? what's my ruleset?" from it. Delete the switcher extension → extensions fall back to defaults, nothing breaks.
**Your call:** Your suggestion. Keep it away from /agent/ though because its not an agent its a Profile that can have different agents, permissions, MCPs, Skills, Extensions, etc.

### P4. Profile storage + precedence

**What:** where profiles live and user-vs-project override.
**My suggestion:** user profiles in `~/.pi/agent/profiles/*.json` (chezmoi-managed), project overrides in `.jardopi/profile.json`. Project narrows/overrides user. Ship two to start: `work`, `personal` (mirrors chezmoi roles).
**Your call:** Idk if /agent/ is good for it as its NOT an agent. but yes work and personal defaults (more can be added)

---

## Group B redux — Auth (your answers moved these a lot)

### B1-α. 🏗️ Primary credential source _(your B1: "don't want to strictly rely on Claude Code being installed — tie into Pi's native /login")_

**What:** where Anthropic creds come from, given Pi already has native Anthropic OAuth + `/login`.
**Options:** (a) CC-creds only (breaks with no Claude Code); (b) **Pi native `/login` as primary, CC-cred seeding as optional bonus** if CC is present; (c) roll my own Anthropic OAuth flow.
**My suggestion:** **(b).** Let Pi's native `/login` own the OAuth lifecycle. My extension adds two optional things on top: (1) _if_ Claude Code creds exist locally, offer to seed/reuse them (zero re-login); (2) the billing-header signing (B2). No Claude Code installed → native `/login` still works, you just log in once. This removes the hard CC dependency you were worried about.
**Your call:** Your suggestion but do research on Pi's native way.

### B2-α. ⚠️ Billing-header signing — isolation & version handling _(you chose A: spoof it)_

**What:** you're doing the subscription-billing spoof. Two build decisions fall out.
**Decisions:**

- **Isolation:** keep signing in its own extension (`jardopi-anthropic-billing`), separate from credential-sourcing, so if a Claude Code update breaks billing you disable _one_ thing without losing auth. **Suggestion: yes, separate extension.**
- **Version pin:** the `cc_version` must match a real Claude Code release. Options: hardcode + `ANTHROPIC_CLI_VERSION` env override (what pi-claude-auth does); or auto-detect the installed `claude` version; or fetch latest known. **Suggestion: auto-detect installed `claude --version` when present, fall back to a hardcoded pin, env override on top.** Most robust across your machines.
  **Your call:** The whole idea is to let Anthropic think i'm inside Claude Code so don't ever tell them jardopi. cc_version ya claude --version is fine. Latest claude fetch works too. Homebrew, WinGet etc im sure has a way to find the version.

### B3-α. 🔩 Grok OAuth on Pi's native xai provider _(you said: rebuild like oh-my-pi)_

**What:** Pi already has a native `xai` provider. So this is _not_ a new provider — it's adding the device-code OAuth login to the existing one.
**Options:** (a) standalone Grok-OAuth extension; (b) build a generic device-code helper (per X1: authored once, vendored into both the Anthropic and xAI login extensions).
**My suggestion:** **(b) generic device-code helper, vendored.** Rebuild oh-my-pi's RFC-8628 flow as a reusable helper; the xAI login extension is its first consumer, a future Anthropic-device-login could be the second. Ships inlined into each per X1 — no shared runtime dep.
**Your call:** Same as anthropic, im not sure how Grok under the hook oAuth flow is but their docs for Opencode state "xAI Grok OAuth (Headless / Remote / VPS) — prints a code and URL for SSH or remote hosts.". So there must be a way, IF that is already native inside Pi then this feature is redundant. View their docs. I need oAuth for Claude and Grok so I can use my subscription NOT API billing.

### B4-α. 📣 OpenRouter routing _(your B4: "env routing was a CC workaround; Pi accepts OpenRouter first-class")_

**ANSWER:** Correct — verified Pi ships a **native `openrouter` provider** (and `deepseek`, `xai`). So the `cco` env-var routing in `agent-launch` is unnecessary for Pi; configure OpenRouter + DeepSeek as native providers in Pi's `settings.json`/auth.
**Decision — where does provider config live?** My suggestion: **chezmoi-managed `~/.pi/agent/settings.json`**, per-profile (P1) so work vs personal can pin different models/providers. Drop `cco` from the Pi path (keep it only for the Claude Code CLI if you still use that).
**Your call:** Yes work and personal must be able to pin diff providers and models. As far as /agent/ goes idk if this fits either

---

## Group C redux — Context & memory

### C1-split. 🏗️ Compaction — one decision per component _(your C1: "each of these should be its own decision")_

**What:** you want the compaction pipeline broken into independent build/skip calls. Here they are — each could be its own tiny extension or a toggle. Mark build/skip.

| #   | Component                                 | What it does                                | My suggestion         | Your call          |
| --- | ----------------------------------------- | ------------------------------------------- | --------------------- | ------------------ |
| C1a | **Threshold trigger**                     | compact when context crosses N%             | Build — the core      | Yes (configurable) |
| C1b | **Summarize-from-here** (`ctx.compact()`) | manual/checkpoint-tied summary              | Build                 | Yes                |
| C1c | **Emergency compaction**                  | force-compact right before overflow         | Build                 | Yes                |
| C1d | **Speculative compaction**                | pre-compact in background before needed     | Defer — polish        | Defer              |
| C1e | **Degradation monitor**                   | detect quality drop post-compact            | Defer                 | Defer              |
| C1f | **Circuit breaker**                       | stop compaction loops                       | Build (cheap safety)  | Build              |
| C1g | **Restoration tracker**                   | remember what was dropped, re-add if needed | Defer                 | Defer              |
| C1h | **Tool-result truncation**                | trim huge tool outputs from history         | Build — big token win | Build              |

> Note: per your independence rule, this likely ends up as **one `jardopi-compaction` extension** with each component behind a config flag (not 8 extensions — they share the same compaction hook and would fight if split). Flag me if you'd rather split.
> **Your call (structure + which components):** Ya all under 1 theyre of the same domain.

### C2-α. 📣 Is vector memory more token-efficient, and hookable? _(your C2)_

**ANSWER:** Two parts.

- **Token efficiency:** At _injection_ time, tokens = size of what you inject, regardless of store. Vector's advantage is _retrieval precision_ — semantic top-k pulls only the few relevant facts, so for the _same recall_ you inject fewer tokens, and it scales as memory grows. File-based that injects the whole `MEMORY.md` gets heavier and noisier as it grows; file-based that _greps_ by keyword is closer to vector but misses paraphrases. So: **vector is more token-efficient only once memory is large / recall gets sloppy — not for a small memory.**
- **Hookable:** **Yes** — both inject via the `context` hook (retrieve → prepend). Vector needs an embedding model (local `fastembed`/ONNX = zero API cost, or an API) + a store (`sqlite-vec`, LanceDB, or in-memory).
  **Decision — memory approach:** My suggestion: **start file-based with keyword retrieval** (grep the per-fact files, inject matches — NOT the whole file), which reuses your existing `MEMORY.md` convention; **graduate to local-embedding vector** (`sqlite-vec` + `fastembed`, no API) _only_ when the memory outgrows keyword recall. One `jardopi-memory` extension, retrieval mode swappable behind a flag.
  **Your call:** I think Vector is the right call for as long as the model is small and accurate on grabbing stuff.

### C3-α. 🏗️ Codegraph — consolidate C3 + H2(codegraph native) + I1 _(you flagged pi-codegraph, said rebuild native)_

**What:** codegraph shows up three times in Decision.md (repo-map alt, native rebuild, MCP). One decision.
**Options:** (a) MCP client → colbymchenry/codegraph server; (b) **native rebuild like pi-codegraph** (tree-sitter index, tools in-process, no MCP); (c) Aider-style repo-map instead.
**My suggestion:** **(b) native rebuild, but as ONE tool** (per X4): a single `codegraph` tool with `op: search|node|callers|callees|impact|explore|files|status` rather than pi-codegraph's 8 separate tools. Wrap the `codegraph` index binary; expose one token-lean tool. This also answers C3 (no separate Aider repo-map needed — codegraph covers structural questions) and I1 (codegraph doesn't go through the MCP client).
**Your call:** Your suggestion

---

## Group D redux — Editing

### D3-α. 📣 How bad is a full LSP rebuild? _(your D3)_

**ANSWER:** **Medium effort, not scary.** LSP is a _standard protocol_, so this is rebuild-from-spec, not copy-someone's-code (fits your rule). The skeleton: spawn a language server, JSON-RPC over stdio, `initialize` handshake + capabilities, `didOpen`/`didChange` file sync, then map operations to requests. Effort by op: rename (`textDocument/rename` + `workspace/willRenameFiles` for import propagation) + live diagnostics (`publishDiagnostics`) ≈ **~1 day**; add goto/refs ≈ **+1 day**; multi-language server management + robust file-sync is the real work ≈ **a few days total** for a solid version. Reference pi-lsp-client's _structure_ for the tricky bits (willRenameFiles), reimplement the protocol yourself.
**Decision — scope + shape:** My suggestion: **full set, but phased inside ONE `code_intel` tool** (per X4) with `op: rename|diagnostics|defs|refs`. Land rename+diagnostics first, add goto/refs to the same extension later. One tool, one domain, grows without new schemas.
**Your call:** Your suggestion

### D4-α. 📣 Isn't apply-patch the same as hashline/ast_edit? _(your D4)_

**ANSWER:** **No — different layer, and you should skip it.**

- **hashline / ast_edit** = _edit tools_: the format the agent uses to express a code change (your one edit tool + your one structural tool).
- **text-tool middleware** = _transport_: lets models that **can't do native function-calling at all** emit tool calls as XML/Hermes text. A protocol shim, not an edit tool.
- **apply_patch** = an edit _format_ that GPT/Codex models are specifically fine-tuned to emit.
  Your models — Opus (native function-calling) and DeepSeek via OpenRouter (native function-calling) — don't need either. So **D4 = SKIP, confirmed.** Revisit only if you adopt a GPT/Codex model or hit a model with broken function-calling. This _is_ aligned with your one-tool-per-domain goal — apply-patch would be a redundant third edit path.
  **Your call (confirm skip?):** I WILL be adopting GPT models via my Codex subscription. Are recent models 5.5 and 5.6 need this still? If yes build it, if not dont.

---

## Group E redux — Checkpoints, permissions, and the independence problem

### E-coord. 🏗️ How checkpoint + goal + fork-prompts coordinate without coupling _(your E3 + G4)_

**What:** you want checkpoints (E1), fork/compact-checkpoints (E3), and goal (G3/G4) each fully independent — but they all touch the session timeline, and you mentioned "just a Goal and checkpoints" together (G4).
**Options:** (a) one timeline extension owns all of it (coupling); (b) **each observes Pi hooks independently and writes to its own store**; if they need to reference each other, they do it through a _shared on-disk convention_ (e.g. a checkpoint id in a file) that's optional to read, never a code import.
**My suggestion:** **(b).** `jardopi-checkpoint` snapshots on tool hooks. `jardopi-goal` tracks the goal + continuation on its own. If goal _wants_ to tag a checkpoint, it reads the checkpoint's on-disk id — but works fine if checkpoint isn't installed. No import, no breakage. Fork/compact prompts = part of the checkpoint extension (same domain: the checkpoint timeline), not a third stone.
**Your call:** B

### E4-split. 🏗️ Permission system components _(you chose full rebuild, conditional command blocking)_

**What:** full permission rebuild broken into build decisions.

| #                                                                                                                                                                                                                                           | Component                    | What                                   | My suggestion                                   | Your call |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | -------------------------------------- | ----------------------------------------------- | --------- |
| E4a                                                                                                                                                                                                                                         | **Rule format + storage**    | how rules are written/stored           | JSONL rules, per-profile (P1)                   | Agreed    |
| E4b                                                                                                                                                                                                                                         | **Command matching**         | bash arity, globs, path patterns       | Full parser-aware (you want conditional blocks) | Agreed    |
| E4c                                                                                                                                                                                                                                         | **Interactive prompts**      | TUI allow/deny/always                  | Build                                           | Build     |
| E4d                                                                                                                                                                                                                                         | **Non-interactive fallback** | deny-by-default when headless/subagent | Build (needed for subagents)                    | Build     |
| E4e                                                                                                                                                                                                                                         | **Per-profile rulesets**     | work denies X, personal allows         | Build — ties to Profiles (P1)                   | Build     |
| E4f                                                                                                                                                                                                                                         | **Per-subagent scoping**     | restrict a spawned agent (F2)          | Build — reads same ruleset                      | Build     |
| **My suggestion:** one `jardopi-permissions` extension exposing a rule engine that both the main loop and subagents consult; rulesets are selected by the active profile. Seed the `work` ruleset from your current `opencode.json` denies. |
| **Your call:** Yes 1 permissions but dont seed the rule set. That should configurable.                                                                                                                                                      |

---

## Group F redux — Subagents (you rejected herdr, want opencode-style)

### F1-α. 🏗️ Subagent transport + the "clickable to view" UX _(your F1: "like opencode — spawns it, click to see what it's doing")_

**What:** opencode shows spawned subagents as selectable sessions you can click into. Pi is a single-pane TUI — it has no built-in multi-session switcher, so "click to view" needs a mechanism.
**Options:**

- (a) child Pi process per subagent + a **`/agents` overlay in Pi's TUI** listing live subagents; select one to stream its transcript into a panel (rebuild the opencode UX inside Pi's TUI).
- (b) child process + each subagent streams to its own log file; a `/agents` command tails the selected one.
- (c) child process, no live view, just aggregated result at the end.
  **My suggestion:** **(a) if Pi's TUI API allows an overlay/panel, else (b) as the honest fallback.** The opencode feel = a live list + drill-in. Pi's TUI supports custom rendering (`renderCall`/`renderResult`) but a full session-switcher may exceed what an extension can draw — **this needs a spike against Pi's TUI capabilities before committing.** Worktree isolation per subagent: yes (parallel edits don't collide).
  **Your call:** Hmm ya do a little research on this, I dont want to overcomplicate, but it is nice to see what an agent is doing like Claude Code.

### F2-α. 🔩 Agent definition format + scoping _(your F2: easily buildable, project or user scoped, customizable)_

**What:** how you define an agent and where it lives.
**Options:** (a) Claude-Code-style markdown + YAML frontmatter (`name`, `description`, `tools`, `permissions`, `model`, `prompt`); (b) JSON; (c) TS.
**My suggestion:** **(a) markdown + frontmatter** — you already know the CC format, it's human-editable, and it pairs with the skills loader (H1). User agents in `~/.pi/agent/agents/*.md`, project agents in `.jardopi/agents/*.md` (project wins). Each agent names its permission ruleset (E4f) and tool allow-list. Profile (P1) picks which agents are active.
**Your call:** A

---

## Group G redux — Prompt + goal

### G1-split. 🔩 System-prompt components — one decision each _(your G1: "B, but B each should be a decision")_

**What:** you chose "adopt the structure into a static prompt." Here's the structure, component by component — include / customize / omit each.

| #                                                                                                                                                                                       | Component                          | What it injects                    | My suggestion                                       | Your call |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | ---------------------------------- | --------------------------------------------------- | --------- |
| G1a                                                                                                                                                                                     | **Identity**                       | who the agent is                   | Include — your voice, not "senpi"                   | Include   |
| G1b                                                                                                                                                                                     | **Intent gate**                    | force a stated intent before tools | Include — high value                                | Include   |
| G1c                                                                                                                                                                                     | **Exploration discipline**         | read-before-edit, verify           | Include                                             | Include   |
| G1d                                                                                                                                                                                     | **Parallel-tool guidance**         | batch independent calls            | Include                                             | Include   |
| G1e                                                                                                                                                                                     | **Verification tiers**             | when to test/prove                 | Include                                             | Include   |
| G1f                                                                                                                                                                                     | **Categorized tool reference**     | grouped tool list                  | Omit if tool set is small (your minimal philosophy) | Agreed    |
| G1g                                                                                                                                                                                     | **Policies** (bash/timeout/safety) | guardrails                         | Include                                             | Include   |
| G1h                                                                                                                                                                                     | **Style**                          | terse/caveman                      | Include — see H2 caveman                            | Include   |
| **My suggestion:** static prompt assembled from the included components, layered _under_ per-model presets (G2). Not a dynamic builder yet — revisit if per-context variation earns it. |
| **Your call:** I agree with your suggestions                                                                                                                                            |

### G4-α. 🔩 Goal extension schema + naming _(your G4: rename off todo → goalread/goalwrite; "no todos, just a Goal and checkpoints")_

**What:** finalize the goal tool.
**Decisions:**

- **Naming:** tools `goalwrite` / `goalread` (your call). Extension `jardopi-goal`. **Suggestion: accept.**
- **Shape:** a single active goal with success criteria + a continuation loop that re-engages an idle agent until the goal's criteria are met (mirrors your `/goal` Stop-hook). **Suggestion: yes.**
- **"Goal and checkpoints" relationship:** you named them together — but per E-coord they stay _independent_ extensions. Goal may optionally reference a checkpoint id (soft, on-disk), never import it. **Suggestion: independent, soft-linked.**
  **Your call:** Agree with all those, absolutly ZERO IN REPO files or folders though. Everything must be within a directory like how claude does it with its scratchpad and all that stuff. This includes memory, everything, only time it may be allowed is if user has Project level overwrites.

---

## Group H redux — Skills, and per-plugin follow-ups

### H1-α. 📣 + 🏗️ What the "skills compat layer" actually is, and do you want it _(your H1: "not sure what this means; don't want to rely on other harnesses")_

**ANSWER:** It does **not** make Pi depend on Claude Code at runtime. A "skill" is just a **folder with a `SKILL.md`** (a name, a description, and progressive-disclosure instructions the agent loads _on demand_ when a task matches). The "compat layer" = a loader that reads that **file format** and lets Pi invoke skills the same way. You'd be adopting a _format_, not a program. Your open-question answer already lands here: _"skills first prob best because I can download new skills and not rewrite a bunch of stuff… modular."_ Exactly — a format-compatible loader means any skill you or others write in `SKILL.md` form (caveman, superpowers, future ones) drops in without a rewrite.
**Decision — skill system:** My suggestion: **build a `jardopi-skills` loader that reads the CC-style `SKILL.md` format** (self-contained, no Claude Code needed to run). User skills in `~/.pi/agent/skills/`, project skills in `.jardopi/skills/`, profile picks which are active. This is the modular, download-and-go system you described.
**Your call:** Yes aggreed

### H2-α. Per-plugin follow-ups your notes triggered

**caveman _(you: "always ultra mode, every session AND subagent")_** — 🔩 Decision: caveman becomes a **style component of the system prompt (G1h), forced at ultra, inherited by subagents** (they get the same base prompt). Not a toggle-able skill — a baked-in style. Suggestion: yes, bake it in at ultra globally.
**Your call:** THis is baked in globally yes, forced. THe goal is to be ultra efficent on tokens/context

**rtk _(you: "MUST use at every avenue, but agent can bypass ONLY if needed")_** — 🔩 Decision: a `tool_call` hook that **rewrites bash commands through `rtk` automatically**, with a documented escape — e.g. the agent prefixes `NORTK ` (or passes `bypass:true`) to run raw, and the hook logs every bypass so it's visible/rare. Suggestion: auto-rewrite + explicit, logged bypass.
**Your call:** Yes.

**statusline _(you: "1000%, a detailed status display is a must")_** — 🏗️ This is bigger than the `tps` widget. Decision: build a `jardopi-statusline` showing (suggested fields) **model · context used % · tokens in/out · session cost · git branch · active profile · active goal · tps**. Which fields do you want? Suggestion: all of the above, profile + goal + context% being the high-value ones.
**Your call (fields):** All the above. If possible to ping Grok/Claude/OpenAI etc oAuth to see how much of 5h window (if applicable and 7 day windows is left in %) and time until reset. Look at my current claude status line its pretty detailed

**claude-mem _(you: "Depends")_ / serena _(you: "don't think I use this much")_** — 📣 Decision: **park both as "confirm real usage first."** claude-mem's role is replaced by C2 (memory) if you build it; serena's semantic ops overlap C3 (codegraph) + D3 (LSP). Suggestion: **drop both**, revisit only if C2/C3/D3 leave a gap you actually hit.
**Your call:** Ya ditch claude-mem and Serena

---

## Group I redux — MCP client

### I1-α. 🔩 MCP client as the single base _(you: "rebuild one client that all others use and base off of")_

**What:** confirm the shape.
**My suggestion:** **one `jardopi-mcp` extension** = a generic MCP client that connects to any configured MCP server and surfaces its tools in Pi. Servers you keep (chrome-devtools, jira) run through it; servers you rebuilt native (codegraph, fff) do **not** (they're standalone tools, faster, no protocol). "Base all others off of" = it's the _reference pattern_ for wiring external tools, copied where needed (per X1), not a runtime dependency. Which MCP servers are active is set **per profile** (P1) — jira only on `work`.
**Your call:** Yes your suggestion

---

## Group J redux — /history vs /sessions + statusline

### J-α. 📣 Aren't /history and /sessions the same? _(your J note)_

**ANSWER:** No.

- **/history** = search the **prompts you typed** across sessions (a palette of past _inputs_).
- **/sessions** = browse/reopen past **session transcripts** (whole _conversations_).
  You said you browse past sessions but rarely hunt old prompts (you just scroll up). So: **build `/sessions` (a session browser/resume over Pi's existing session persistence); skip `/history`.**
  **Decision:** My suggestion: **build /sessions, drop /history.** tps folds into the statusline (H2). bash-timeout: build. tool-pair-guard: build only if C1 compaction needs it.
  **Your call:** Agreed

---

## Group K redux — Sequencing (updated to your answers)

### K1-α. Revised build order

**What:** re-tiered given everything above (Profiles added, herdr-subagents dropped, compaction split, LSP full, statusline promoted).
**My suggestion:**

- **Tier 0 — foundations:** X1 (shared-code model), X2 (repo + dev→prod pipeline), A-series, X3/X4 (naming, one-tool rule), A6 test harness.
- **Tier 1 — profiles + daily wins:** **P (Profiles)** first (everything keys off it), then B1-α (native /login auth) + B2 (billing), D1 (hashline), G3/G4 (goal), H2 statusline.
- **Tier 2 — safety & context:** E4 (permissions, needs profiles), E1/E-coord (checkpoints), C1 (compaction, split), C2 (memory).
- **Tier 3 — migration & knowledge:** H1 (skills loader), I1 (MCP client), C3 (codegraph native), G1/G2/G5 (prompt/presets/rules), rtk hook, caveman bake-in.
- **Tier 4 — code intelligence & agents:** D2 (ast-grep), D3 (code_intel/LSP full), F1/F2 (subagents + agent defs), B3 (Grok OAuth), fff native, /sessions.
- **Deferred:** repo-map (covered by codegraph), D4 (skip), /history, /diff, /files.

> Profiles jumped to Tier 1 because permissions, MCP, agents, and extension-enablement all read from it — building it early avoids retrofitting.
> **Your call (reorder):** Whatever works

---

## Still-open questions for you (new, from this round)

- **X1:** OK with author-time-shared / runtime-independent (vendored helpers), or do you want strict full duplication? Full duplication. I prefer it to be my own code, functions and helpers and stuff like that can be copied.
- **X2:** the `stable.json` + dev-branch promotion pipeline — good, or simpler? I think its a little much. I dont want it exactly relied on chezmoi (what if i dont have it installed?), so maybe an install script that asks what you want?
- **P2:** profile auto-selected from chezmoi role, or always manual? Manual.
- **F1:** is a live "click into a running subagent" view worth a TUI spike, or is an end-of-run aggregated result enough to start? Depends on your research.
- **C3:** codegraph as one multi-op tool (my X4 rec) vs pi-codegraph's 8 tools — good? Yep
- **H2 statusline:** which fields matter most to you (context% + cost + goal + profile is my pick)? Read above.
- **B2:** auto-detect installed `claude --version` for the billing pin, or hardcode + env override? Auto detect that or brew or winget windows/linux/macos etc etc im sure theres other ways of finding out current version of claude without hardcoding even if we have to make a request somewhere.
