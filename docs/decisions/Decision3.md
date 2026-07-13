# Decisions, round 3 — research answers + reconciling your round-2 answers

Your [`Decision2.md`](./Decision2.md) answers reversed or sharpened several things (full duplication over vendoring, an interactive installer over chezmoi, manual `/profile`, **zero-in-repo storage**, vector memory, GPT/Codex now in scope, subscription-window statusline). Some needed the research you asked for. This file:

1. **📣 Research findings** — the things you told me to verify (Pi native `/login`, Grok OAuth, TUI feasibility, statusline windows, apply_patch).
2. **New/reconciled decisions** those answers + findings created.
3. A **locked list** at the end — what's fully settled so we stop circling.

Same template. 📣 = research answer · 🏗️ big · 🔩 small · ⚠️ risk.

---

## Part 1 — 📣 Research findings (resolve your round-2 questions)

### R1. Pi's native OAuth is bigger than we thought — this reshapes all of Group B

Verified in `earendil-works/pi`, `packages/ai/src/utils/oauth/` + `providers/`:

| Provider                                | Native OAuth in Pi?                                                                                                                                                              | Consequence                                                                                                                                   |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **Anthropic (Claude Pro/Max)**          | ✅ **Yes** — `anthropicProvider()` ships `oauth: lazyOAuth({ name: "Anthropic (Claude Pro/Max)", load: loadAnthropicOAuth })`; `loginAnthropic` / `refreshAnthropicToken` exist. | `/login` → your Claude subscription works out of the box. Your auth extension shrinks to _billing-header signing + optional CC-seed_ (below). |
| **OpenAI Codex (ChatGPT subscription)** | ✅ **Yes** — `openai-codex.ts`: `loginOpenAICodex`, `loginOpenAICodexDeviceCode`, browser + device-code methods, `refreshOpenAICodexToken`.                                      | **Your "GPT via Codex subscription" needs ZERO auth build** — `/login`, pick ChatGPT, done.                                                   |
| **GitHub Copilot**                      | ✅ Yes (`github-copilot.ts`) — bonus, if you ever want it.                                                                                                                       | Free capability, no build.                                                                                                                    |
| **xAI Grok**                            | ❌ **No** — `xai.ts` is `apiKey: envApiKeyAuth(["XAI_API_KEY"])` only.                                                                                                           | **Grok OAuth (B3) is NOT redundant — must build.** But Pi ships a reusable `device-code.ts` helper (RFC 8628) you build on.                   |

**So Group B collapses to just three real build items** (see D3-B).

### R2. 📣 apply_patch / GPT-5.x — do the new Codex models need it? _(your D4)_

**Short answer: yes, for editing, if you code with Codex/GPT models — build it as a model-gated adapter.**

- OpenAI's Codex-family and GPT-5.x coding models are trained on the freeform **`apply_patch`** tool and edit **materially more reliably** with it than with generic function-calling edits. GPT-5.5 / 5.6 still benefit — this hasn't gone away.
- It is **not** a third general edit tool and **not** the same as text-tool middleware (that's transport for models with _no_ function-calling; GPT has function-calling). It's an **edit _format_** those models prefer.
- **Recommendation:** build a thin `apply_patch` **edit adapter that swaps in only when the active model is OpenAI/Codex** (senpi's `gpt-apply-patch` pattern). Your `hashline` tool stays the default for Claude/DeepSeek. Honors one-tool-per-_context_: the agent still sees one edit tool, it's just the right format per model. → decision D3-D4.

### R3. 📣 Subagent "click-to-view" is feasible _(your F1)_

Pi's extension API exposes **`ctx.ui.custom()` — full TUI components with keyboard input** (guard with `ctx.mode === "tui"`), plus `pi.registerCommand()` and `pi.appendEntry()`/`registerEntryRenderer()` for durable TUI-only content. So an opencode-style **`/agents` live list + drill-into-a-running-subagent panel is buildable** — it isn't limited to the end-of-run-result fallback. Real work is streaming child output into the component, not whether it's possible. → decision D3-F1.

### R4. 📣 Statusline can show subscription-window usage _(your H2 — "like my Claude statusline")_

Your current statusline is `claude-hud` (`~/.local/bin/cs`). Verified how it gets the 5h/weekly numbers: an authenticated **`GET https://api.anthropic.com/api/oauth/usage`** returning `{ five_hour, seven_day, utilization, reset }`. So the jardopi statusline can show **% of the 5h + 7-day window used + time-to-reset for Anthropic** with the OAuth token you already hold. Grok/OpenAI likely have analogous endpoints (discover per-provider when wiring each). Rendering vehicle: **`ctx.ui.setWidget()`** (multi-line HUD above the editor), refreshed on `turn_end` / `model_changed`. → decision D3-H2.

### R5. 📣 "Using Pi's own helpers" ≠ "stealing a plugin"

You chose full duplication ("my own code"). Worth a clear line: calling **Pi's _platform_ exports** (`pi.registerTool`, `ctx.ui.custom`, the native `device-code.ts` OAuth util, `ctx.compact()`) is just using the framework API — same as importing React. That's _not_ the thing you're avoiding. What you're avoiding is **installing/importing someone's _extension_** (pi-claude-auth, pi-lsp-client, senpi builtins). Those you rebuild. Reusing Pi's built-in device-code helper for Grok OAuth is fine and encouraged.

---

## Part 2 — New / reconciled decisions

### S1. 🏗️ Storage root — the "zero in-repo, everything in a home dir" rule _(your G4 + repeated `/agent/` objection)_

**What:** you were firm — jardopi writes **nothing** into the user's project (no memory, no checkpoints, no state), everything lives in a home directory "like Claude's scratchpad," and you dislike `~/.pi/agent/` for non-agent things. Only exception: explicit project-level overrides.
**The unavoidable constraint:** Pi _loads extensions_ from `~/.pi/agent/extensions/` and reads its own `settings.json`/`auth.json` from `~/.pi/agent/` (that's `PI_CODING_AGENT_DIR`, Pi's dir — I can't relocate Pi's own files). So there are two different things:

- **Where extension _code_ is installed:** `~/.pi/agent/extensions/` — Pi dictates this, can't move it.
- **Where jardopi _state/data_ is written:** my choice.
  **Options for state root:** (a) `~/.jardopi/`; (b) `~/.pi/jardopi/`; (c) `~/.config/jardopi/`.
  **My suggestion:** **(a) `~/.jardopi/`** as the single state root, laid out:

```
~/.jardopi/
  profiles/            work.json, personal.json, …
  memory/              vector index + fact store (global) ; per-project under memory/<project-slug>/
  checkpoints/<project-slug>/   shadow snapshots — NEVER in the project repo
  skills/  agents/  permissions/  logs/  sessions-index/
```

Per-project data is keyed by a **slug/hash of the project's absolute path**, stored under the home root — so a repo stays pristine. **Project override opt-in:** only if the user creates `.jardopi/` inside a repo (then it wins for that project). Nothing is auto-written into a repo, ever.
**Your call:** ehh I'd prefer if it was inside .pi as its a pi related. idc if its in agent now I didnt know thats where everything about pi is.

### X1′. 🔩 Full-duplication mechanics _(you chose full duplication, "my own code; helpers can be copied")_

**What:** no build-time vendoring, no shared runtime lib. But you allowed "functions/helpers can be copied."
**Options:** (a) a `_reference/` folder of helper _snippets_ you copy + adapt by hand into each extension (nothing imports it — it's a cookbook); (b) truly rewrite every helper from scratch each time; (c) tiny shared lib after all.
**My suggestion:** **(a) `_reference/` cookbook.** One `jardo-pi` monorepo, one dir per extension, each fully self-contained (its own copy of whatever it needs), plus a `_reference/` dir holding canonical snippets (device-code flow, profile-reader, permission-check) you paste-and-own into each extension. DRY-ish while authoring, zero runtime coupling, all "your code." Removing/breaking any extension touches nothing else.
**Your call:** Shared runtime lib is fine? A jardopi/core or something? I'm fine with using Pi's internal tools just not 3rd party extensions, I want those as all my own accord.

### X2′. 🏗️ Interactive installer (replaces the chezmoi-driven pipeline) _(you: "don't rely on chezmoi — an install script that asks what you want")_

**What:** how extensions land on a machine, without depending on chezmoi being present.
**Proposal:** `jardo-pi` ships **`install.sh` + `install.ps1`**. Run it →

1. lists **only extensions marked `ready: true`** in a top-level `extensions.json` catalog (WIP stays hidden);
2. asks which extensions + which profiles you want (checklist);
3. copies the chosen extensions into `~/.pi/agent/extensions/` and writes/patches `~/.pi/agent/settings.json` + seeds `~/.jardopi/profiles/`.
   Idempotent, re-runnable, works with **zero** chezmoi. (chezmoi _may_ call it, but never required.) New machine = clone repo + `./install.sh` + tick boxes.
   **Options:** (a) this checklist installer; (b) a `jardopi` CLI subcommand (`jardopi install <ext>`); (c) both — installer for first-run, CLI for day-to-day add/remove.
   **My suggestion:** **(c)** — `install.sh` for bootstrap, a small `jardopi` CLI (`jardopi add/remove/list/update`) for incremental changes afterward. Both read the same `extensions.json` catalog + `ready` flag.
   **Your call:** just a installer script and uninstall script. Saving this shit to chezmoi seems dumb as it will change a lot.

### D3-B. 🏗️ Group B, collapsed to reality _(after R1)_

Given native Anthropic + Codex OAuth, here's the whole auth build. Confirm each.

| Item                               | Build?              | Shape                                                                                                                                                                                                                                  | Your call |
| ---------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| **Claude subscription login**      | **Don't build**     | Pi native `/login` → Claude Pro/Max                                                                                                                                                                                                    | Agreed    |
| **Claude billing-header signing**  | **Build** ⚠️        | Separate `jardopi-anthropic-billing` extension; `before_provider_request` injects `x-anthropic-billing-header` + CC user-agent so it bills subscription, not API. Native login may still bill as API without it — verify on first run. | Agreed    |
| **Claude CC-cred seed (optional)** | **Build, optional** | If Claude Code creds exist locally, offer to reuse (skip even the one native login). Pure convenience.                                                                                                                                 | Agreed    |
| **OpenAI/Codex login**             | **Don't build**     | Pi native `/login` → ChatGPT/Codex subscription                                                                                                                                                                                        | Agreed    |
| **Grok/xAI OAuth**                 | **Build**           | New `jardopi-xai-oauth` using Pi's native `device-code.ts` helper + xAI endpoints (client_id/scopes referenced from oh-my-pi) → subscription, not API                                                                                  | Agreed    |

**Outbound identity policy** _(your B2: "never tell Anthropic jardopi")_: for any subscription-OAuth provider, present as **that provider's official first-party client** (Anthropic → `claude-cli/…`; xAI → `grok-cli/…` if needed). Never emit `jardopi` on those requests. Non-subscription/API calls can be honest.
**Version-pin detection** _(your B2)_: resolve the Claude Code version at runtime, precedence: **`claude --version`** → **package manager** (`brew list --versions claude` / `winget` / `dpkg`) → **remote lookup** (npm registry latest) → **hardcoded fallback** + `ANTHROPIC_CLI_VERSION` env override on top. Never hardcode-only.
**Your call (identity + version approach):** Agreed with the package manager and cli detection yada yada

### D3-C2. 🔩 Vector-memory stack _(you: "vector is the right call, small + accurate model")_

**What:** confirm the local vector stack.
**My suggestion:** embeddings via **`fastembed` (ONNX, local, zero API)** with a small accurate model — **`bge-small-en-v1.5`** (384-dim, strong recall/size ratio) or `all-MiniLM-L6-v2` if you want smaller; store in **`sqlite-vec`** (single file, no server). Index lives at `~/.jardopi/memory/` (global) with optional per-project namespace. Retrieval = top-k semantic over the `context` hook. One `jardopi-memory` extension; model swappable via config.
**Your call (model + store, global vs per-project memory):** thats fine

### P2′. 🔩 Manual `/profile` — the startup default _(you: manual via `/profile`; keep profiles out of `/agent/`)_

**What:** you switch profiles with a `/profile` command in-session. But something must be active at launch.
**Options:** (a) persist last-used profile, restore it; (b) a configured `defaultProfile`; (c) prompt on first run only.
**My suggestion:** **(a) persist last-used**, falling back to `personal` on a fresh machine. Profiles stored at **`~/.jardopi/profiles/`** (not `~/.pi/agent/` — honoring your objection), active one recorded in `~/.jardopi/state`. `/profile` lists + switches; `/profile <name>` jumps directly.
**Your call:** on first launch its Personal. But after that its last used yes I agree with you.

### D3-D4. 🔩 apply_patch edit adapter _(after R2 — you ARE adopting Codex)_

**What:** since you'll code with Codex/GPT models, and they edit better with `apply_patch`.
**My suggestion:** **build it, model-gated.** A `jardopi-applypatch` adapter that, when the active model is OpenAI/Codex, presents the edit tool in `apply_patch` freeform format; otherwise your `hashline` tool is used. The agent always sees "one edit tool" — the format follows the model. Skip the _text-tool middleware_ still (your models all have native function-calling).
**Your call:** _______________

### D3-F1. 🏗️ Subagent view — scope now that it's feasible _(after R3)_

**What:** `ctx.ui.custom()` makes the live drill-in possible. How far to go v1.
**Options:** (a) full opencode-style — `/agents` live list + stream a selected subagent's transcript in a panel; (b) v1 = list + status + final result, add live-stream drill-in v2; (c) result-only.
**My suggestion:** **(b) phased.** v1: child processes in isolated worktrees + a `/agents` component showing each subagent's status and final result. v2: live transcript streaming into the panel (the heavier part). You get the "see what it's doing" feel without the hardest streaming work blocking v1.
**Your call:** I dont want opencode style I want Claude Code style. Look here or temp clone it https://github.com/yasasbanukaofficial/claude-code/tree/main/src

### D3-H2. 🏗️ Statusline fields _(after R4)_

**What:** lock the HUD contents.
**My suggestion:** `ctx.ui.setWidget()` multi-line HUD, refreshed on `turn_end` + `model_changed`:

- **Line 1:** model · context used % · tokens in/out · session $cost · tps
- **Line 2:** active profile · git branch · active goal (from `goalread`)
- **Line 3 (subscription windows):** per active provider — **5h window % + 7-day % + time-to-reset**, via `/api/oauth/usage`-style calls (Anthropic confirmed; Grok/OpenAI discovered per-provider). Cache the usage call (~60s) so it doesn't spam.
  **Your call (fields / layout):** Yep, but this could get tricky, but i trust your judgement. Because what if I had Claude, OpenAI, and Grok subscriptions all going at same time. I'd want to see them all cleanly.

---

## Part 3 — ✅ Locked (settled across all three rounds — no more questions)

Foundations: independent extensions (A1) · repo `jardo-pi` (A2) · install into `~/.pi/agent/extensions/`, state in `~/.jardopi/` (A3/S1) · TypeScript + jiti (A4) · prefix `jardopi-` (A5) · mock-loop + CLI-smoke tests (A6) · MIT/private (A7) · **"extension" terminology** (X3) · **one-tool-per-domain hard rule, `op:` params** (X4) · **full duplication + `_reference/` cookbook** (X1′).

Profiles: maximal, one file each (P1) · manual `/profile`, last-used default (P2′) · self-read config, no god-extension, stored in `~/.jardopi/profiles/` (P3/P4).

Auth: Claude login native, **build billing-signing only** + optional CC-seed (D3-B) · **OpenAI/Codex login native — build nothing** · **Grok OAuth build on Pi's device-code helper** · never reveal jardopi to subscription providers · runtime version detection.

Editing/intel: `hashline` one edit tool (D1) · `ast_edit` one structural tool (D2) · one `code_intel` tool, full LSP phased (D3) · **`apply_patch` model-gated adapter for Codex** (D3-D4) · one `codegraph` multi-op tool, native, no MCP (C3) · text-tool middleware **skipped**.

Context: one `jardopi-compaction` extension (C1a/b/c/f/h build, d/e/g defer) · **vector memory**, local `fastembed`+`sqlite-vec`, in `~/.jardopi/memory/` (C2).

Safety/agents: one `jardopi-permissions` engine, full/parser-aware, **no seeded rules** (E4) · checkpoints independent, soft-linked via on-disk ids, **shadow snapshots in `~/.jardopi/`, never in repo** (E-coord/S1) · subagents as child processes, worktree-isolated, `/agents` view phased (F1) · agents = markdown+frontmatter, user + project scoped (F2).

Prompt/workflow: static prompt, components G1a–e,g,h include / G1f omit · per-model presets (G2) · `goalread`/`goalwrite`, continuation loop, **zero in-repo state** (G4) · rules/AGENTS.md injection (G5).

Migration: `jardopi-skills` loader (CC `SKILL.md` format, self-contained) (H1) · **caveman baked into prompt at ultra, global + subagents** (H2) · **rtk auto-rewrite hook + logged bypass** (H2) · `jardopi-statusline` with subscription windows (H2/D3-H2) · **drop claude-mem + serena** (H2) · one `jardopi-mcp` generic client, profile-gated (I1) · build `/sessions`, drop `/history` (J) · `bash-timeout` build, `tool-pair-guard` if compaction needs it.

Distribution: **interactive `install.sh`/`install.ps1` + `jardopi` CLI, chezmoi-independent, `ready:true` catalog hides WIP** (X2′).

---

## Part 4 — remaining open (small; likely the last round)

- **S1:** `~/.jardopi/` as the state root — good name, or prefer `~/.pi/jardopi/` / `~/.config/jardopi/`?.. Honestly whatever is the best convention for Pi. I don't care and dont want to force something unnatural
- **X2′:** installer + `jardopi` CLI both — or just the installer to start? Installer uninstaller
- **D3-H2:** the 3-line statusline layout — right fields, right order? Yes (read tricky not tho)
- **D3-F1:** phased subagent view (list+result v1, live-stream v2) — acceptable, or want live-stream in v1? (read)
- **D3-C2:** `bge-small-en-v1.5` + `sqlite-vec`, memory global with per-project namespace — or per-project only? (global memory with project namespace)
