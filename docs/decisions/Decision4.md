# Decisions, round 4 — the last forks (storage, shared lib, CC-style subagents, multi-sub statusline)

Your [`Decision3.md`](./Decision3.md) answers flipped three things and pointed me at a reference repo. Two needed research (Pi storage convention; Claude-Code's subagent UI). This is almost certainly the final round — everything else is locked.

📣 = research answer · 🏗️ big · 🔩 small.

---

## Part 1 — 📣 Research findings

### R6. Pi storage convention → resolves S1 _(you: "keep it inside .pi, whatever's natural for Pi, don't force something unnatural")_

Verified in Pi's extension docs. Pi's natural conventions:

- **Extensions load from** `~/.pi/agent/extensions/` (global) or `.pi/extensions/` (project) — fixed, can't move.
- **Session-surviving state** → **`pi.appendEntry(customType, data)`** — Pi's official "persist extension data" API. Survives restarts, restored via `ctx.sessionManager.getEntries()` on `session_start`. No custom paths, no files to manage. This is _the_ Pi-native way.
- **There is no separate "give me a data dir" API** — cross-session/global blobs (vector index, profiles, permission rules) are written by the extension itself.

**→ S1 resolved (below): drop `~/.jardopi/`.** Use `pi.appendEntry()` for session-scoped state, and a `~/.pi/agent/jardopi/` namespace for global blobs. All under Pi's own home, which is what you wanted.

### R7. Claude-Code's subagent UI is _ambient_, not a session-switcher → redesigns F1 _(you: "Claude Code style, not opencode")_

Read `yasasbanukaofficial/claude-code/src`. CC does **not** show a clickable list of separate sessions. It does two things:

1. **Footer pill** (`tasks/pillLabel.ts` → `getPillLabel`): a compact count of live background work — `◇ 2 local agents`, `1 shell`, etc. **Open diamond ◇ = running/needs-input, filled ◆ = awaiting approval.** One glyph + count, always visible in the footer.
2. **Rolling AI progress summary** (`services/AgentSummary/agentSummary.ts`): every **~30s** it _forks_ each running subagent's conversation and asks for a **3-5 word, present-tense** description of its current action — `"Reading runAgent.ts"`, `"Fixing null check in validate.ts"`. Cache-shared with the parent so it's cheap. That line is shown next to the pill.

So "see what it's doing, Claude-Code style" = **background subagents + a footer pill (glyph + count) + a live 30s micro-summary of each agent's current action** — _not_ a drill-into-full-transcript panel. Much lighter than the opencode design. → decision D4-F1.

---

## Part 2 — Final decisions

### S1′. 🔩 Storage — Pi-native, drop `~/.jardopi/` _(after R6)_

**Revised:**

- **Session-scoped state** (active goal, this session's checkpoint refs, subagent progress) → **`pi.appendEntry()`** (Pi-native, survives restart).
- **Global/cross-session blobs** (profiles, vector memory index, permission rulesets, skills/agents definitions, checkpoint snapshots) → **`~/.pi/agent/jardopi/`** (a namespace under Pi's own home). Per-project data keyed by path-slug: `~/.pi/agent/jardopi/checkpoints/<slug>/`, `.../memory/<slug>/`.
- **Still zero-in-repo** (your G4 rule holds): nothing auto-writes into the user's project. Optional project override only if the user creates `.pi/jardopi/` in the repo.
- `~/.jardopi/` is dropped.
  **Your call:** Agreed

### X1″. 🔩 Shared `jardopi-core` lib — confirm the coupling you accepted _(you: "shared runtime lib is fine, jardopi/core; I'm fine using Pi's internal tools, just not 3rd-party extensions")_

**What:** you reversed full-duplication — a shared `jardopi-core` (your own code) is OK.
**Reconciling with your independence rule (A1/E3):** the rule was "removing/breaking one _extension_ can't break another." A shared core doesn't violate that — extensions still don't depend on _each other_, they depend on one small lib you own. The one new accepted risk: **break `jardopi-core` → everything using it breaks.** That's normal and fine as long as core stays small, stable, and well-tested.
**My suggestion:** `jardopi-core` holds only truly-shared, stable primitives — device-code OAuth flow, profile reader, permission-check client, `~/.pi/agent/jardopi/` path helpers, the usage-API poller. Extensions import it; the installer lays it down alongside them. Each extension still owns its _domain_ logic. Nothing 3rd-party — 100% your code.
**Your call (what belongs in core vs stays per-extension):** Agreed

### X2″. 🔩 Distribution — installer + uninstaller only _(you: "just an installer and uninstaller script; saving to chezmoi is dumb, it changes a lot")_

> ⚠️ **SUPERSEDED (later reversal):** the user restored a CLI. Final = a **`jardopi` CLI** with `install` / `uninstall` / `sync` (sync converges every machine to the remote's ready catalog). See `PLAN.md` Part 4 (X2‴). The scripts-only shape below is kept for history.

**Locked shape (superseded):** `install.sh` / `install.ps1` + `uninstall.sh` / `uninstall.ps1`. **No `jardopi` CLI, no chezmoi.** Installer: lists `ready:true` extensions from `extensions.json`, checklist-picks extensions + profiles, copies chosen extensions **+ `jardopi-core`** into `~/.pi/agent/extensions/`, patches `~/.pi/agent/settings.json`, seeds profiles. Uninstaller removes them + optionally the `~/.pi/agent/jardopi/` state. Idempotent, re-runnable.
**Your call (confirm, or want per-extension update too?):** Confirmed

### D4-F1. 🏗️ Subagent UX — Claude-Code style _(after R7, replaces the opencode design)_

**What:** rebuild CC's ambient pattern, not opencode's session-switcher.
**Spec:**

- Subagents run as **background child processes in isolated git worktrees** (parallel edits don't collide).
- **Footer pill** via `ctx.ui.setStatus()`: glyph + count — `◇ 2 agents` (open ◇ running, filled ◆ needs approval), matching CC's language.
- **Rolling 30s progress summary** per agent: fork the subagent's convo, ask for a 3-5 word present-tense action line, show it by the pill. (Cache-shared to stay cheap — replicate CC's trick.)
- **Optional drill-in** via `ctx.ui.custom()` — a `/agents` view to expand the full transcript of one agent. Nice-to-have, not required for v1.
  **Options:** (a) full spec incl. 30s summaries in v1; (b) v1 = pill + count + final result, add 30s live summaries v2; (c) pill only.
  **My suggestion:** **(a)** — the 30s micro-summary is _the_ thing that makes it feel like Claude Code (you see what it's doing without opening anything). It's the signature, worth doing up front. `/agents` full-transcript drill-in is the only part safe to defer.
  **Your call:** A

### D4-H2. 🔩 Multi-provider statusline layout _(you: "what if I had Claude, OpenAI, and Grok all going — want to see them all cleanly")_

**What:** the subscription-window line(s) must scale to N active subscriptions without clutter.
**My suggestion:** a **subscriptions block that shows one compact row per authed provider**, and only for providers you're actually logged into (no row = not authed). Bars for the window, `↺` for reset:

```
◇ opus-4.8   ctx 34%   ↑12k ↓3k   $0.00   28 tps
  personal · main · goal: ship auth stone
─────────────────────────────────────────────
 Claude  5h ▓▓▓░░ 42%   7d ▓░░░░ 18%   ↺2h04
 OpenAI  5h ▓░░░░  8%                   ↺4h
 Grok    5h ▓▓▓▓░ 61%                   ↺40m
```

- One provider authed → one row (no clutter). Three authed → three tidy rows, aligned. Missing 7-day window → just omit that segment (OpenAI/Grok may only expose a 5h window).
- Usage polled per provider, **cached ~60s** so it never spams the endpoints.
- If vertical space is tight, a **compact single-line fallback**: `Claude 42%/18% ↺2h · OpenAI 8% ↺4h · Grok 61% ↺40m`.
  **Options:** (a) per-provider rows (above), compact fallback when cramped; (b) always single compact line; (c) only show the _active model's_ provider window, others on demand.
  **My suggestion:** **(a).** Rows are the "see them all cleanly" you asked for; the single-line fallback covers small terminals.
  **Your call (layout + which windows matter):** Perfect. Also a line of count of local commits not yet pushed up (if applicable).

### D4-D4note. 🔩 apply_patch adapter — you left it blank

Per the doc's rule (blank = my suggestion), this defaults to **build the model-gated `apply_patch` adapter** (swaps in for OpenAI/Codex, `hashline` stays default elsewhere). Flag if you want it dropped instead.
**Your call:** Yup create

---

## Part 2b — 🆕 New extension: `jardopi-redact` (secret masker)

**Your idea:** let the agent _read_ `.env` / secret files (so it sees structure — which keys exist) but **swap the values to gibberish before they reach the model**, so real secrets never enter LLM context. `GOOGLE_API_KEY=gh334-34-343` → `GOOGLE_API_KEY=xk992-11-874`.

**📣 Feasibility (verified in Pi extension docs):** fully Pi-native, no blocking, no fork of Read.

- **`tool_result` hook** (`extensions.md:807` — _"Can modify result"_): fires after any tool runs, exposes `event.input` (the file path), `event.content`, `event.toolName`. Handler scans, masks, `return { content: [...masked] }`. Chains like middleware.
- **`user_bash` hook** (`extensions.md:842`): same for manual `!cat .env`.
- So the real file on disk is **never touched**; only what the _model sees_ is masked. Env vars still resolve at runtime (`$GOOGLE_API_KEY` in a shell still works — the agent just never sees the literal).

Sub-decisions:

### D4-SEC1. 🔩 Name

`jardopi-redact` · `jardopi-secrets` · `secret-mask`.
**My suggestion:** **`jardopi-redact`** (verb, says what it does).
**Your call:** redact yes

### D4-SEC2. 🔩 Masking style _(your example was `0101020…`)_

- **(a) deterministic shape-preserving fake** — same length, same char-classes (letter→letter, digit→digit, keep `-`/`_`/`.`), **hash-seeded per real value** so the _same_ secret always maps to the _same_ fake (agent can still reason "these two vars hold the same key") and different secrets get different fakes. `sk-live-abc123` → `sk-mfkq-xz880` shape kept, value fake.
- **(b) full redact w/ length** — `GOOGLE_API_KEY=‹redacted:39›`.
- **(c) raw gibberish** — literally `0101020…` like you said, fixed junk, no shape.
  **My suggestion:** **(a).** Keeps the file _looking_ real (length/format checks in code still make sense) while leaking nothing, and it's consistent across the session. (b) is the safest/simplest if you'd rather it obviously scream "masked." (c) is fine but loses shape + consistency.
  **Your call:** A, but ensure they can still use the real key in a command like a cURL via the .env

### D4-SEC3. 🔩 Detection scope — what triggers masking

- **File-based:** whole file is sensitive → mask every value. Patterns: `.env`, `.env.*`, `*.pem`, `*.key`, `id_rsa*`, `credentials`, `.npmrc`, `.netrc`, `.aws/credentials`, `*service-account*.json`, `secrets.*`.
- **Value-based:** scan _any_ output for secret-shaped tokens even outside those files — known prefixes (`sk-`, `ghp_`/`gho_`, `AKIA…`, `AIza…`, `xoxb-`, JWT `eyJ…`), `KEY=/TOKEN=/SECRET=/PASSWORD=` assignments, high-entropy strings.
  **My suggestion:** **both, layered** — file-based catches the obvious, value-based catches a leaked key pasted into a log or printed by `env`. Value-based has a small false-positive risk (a random hash looks secret-y); tune the entropy threshold conservatively.
  **Your call:** Agreed

### D4-SEC4. 🔩 Reversibility / runtime escape hatch

- **(a) one-way for v1** — model only ever sees masks; real values live on disk + in env; agent must reference `$VAR`, never a literal. Simplest, safest.
- **(b) + session-only reverse map** — keep `fake→real` in memory (never in LLM context) so a dedicated tool could inject the _real_ value into a command at exec-time when genuinely needed, without ever showing the model.
  **My suggestion:** **(a) for v1.** (b) is a real footgun surface; add only if you hit a concrete "the agent actually needs the literal" case.
  **Your call:** Yes Agreed

### D4-SEC5. 🔩 Interaction with the permission-system extension

Today's plan had permission-system _blocking_ `.env` reads. With this extension, the story changes: `.env` becomes **allowed-but-masked** instead of denied.
**My suggestion:** let `jardopi-redact` own secret files — permission-system passes them through, redact masks them. One less "denied, please override" friction, and safer than a plain allow.
**Your call (redact owns them / keep block-by-default + redact only on approve):** Agreed

### D4-SEC6. 🔩 Where the secret-pattern registry lives

The prefix list + entropy detector is exactly the kind of thing permission-system might also want.
**My suggestion:** put the **secret-pattern registry + entropy check in `jardopi-core`** (per X1″), both extensions import it. Single source of truth for "what looks like a secret."
**Your call:** Agreed

---

## Part 3 — ✅ Locked deltas (updates to Decision3's locked list)

- **Storage:** ~~`~/.jardopi/`~~ → **`pi.appendEntry()` for session state + `~/.pi/agent/jardopi/` for global blobs.** Zero-in-repo holds.
- **Shared code:** ~~full duplication + `_reference/` cookbook~~ → **shared `jardopi-core` lib (your code); extensions independent of each other, all may use core.**
- **Distribution:** ~~installer + uninstaller scripts only~~ → **`jardopi` CLI: `install` / `uninstall` / `sync`** (later reversal; sync keeps all machines identical), chezmoi-independent.
- **Subagents:** **Claude-Code style** — background + footer pill + 30s forked progress summary; opencode session-switcher dropped.
- **Startup profile:** first launch = `personal`, then last-used.
- **Memory:** global with per-project namespace, `fastembed` `bge-small-en-v1.5` + `sqlite-vec`.
- **apply_patch:** build, model-gated (defaulted from blank).

Everything else in Decision3 Part 3 stands.

---

## Part 4 — the only things still open (tiny)

- **S1′:** `pi.appendEntry()` + `~/.pi/agent/jardopi/` split — good, or want _everything_ (even session state) in the visible `jardopi/` dir so it's greppable? Whatever you think is best.
- **X1″:** which primitives go in `jardopi-core` vs stay per-extension (my list: OAuth device-code, profile reader, permission client, path helpers, usage poller). Anything thats like "default" and "reliably reuseable"
- **D4-F1:** 30s micro-summaries in v1 (my pick) or v2? Micro v1
- **D4-H2:** per-provider rows vs single compact line as the default. per provider rows
- **D4-D4note:** confirm apply_patch stays in (blank defaulted it to build). yep
- **`jardopi-redact` (new, Part 2b):** SEC1 name · SEC2 mask style (shape-preserving fake / redact / raw gibberish) · SEC3 scope (file + value) · SEC4 one-way vs reverse-map · SEC5 relationship to permission-system · SEC6 pattern registry in core. read what i wrote above

After these, the decision set is complete and we can turn `Decision*.md` into an actual build spec / task list whenever you want.

---

## Part 5 — two reconciliations from your round-4 answers

### H2+. Unpushed-commit count _(you added: "a line of count of local commits not yet pushed, if applicable")_

**Locked:** statusline shows `↑N` on the branch segment when an upstream is set and `git rev-list --count @{u}..HEAD` > 0. Nothing shown if 0 or no upstream. Example:

```
  personal · main ↑3 · goal: ship auth stone
```

Cached with the rest of the git segment (~cheap, no network — it's local vs tracked upstream ref).

### SEC2 × SEC4. "shape-preserving fake" **and** "still use the real key in a curl via .env" — how both hold

You picked SEC2 **(a)** shape-preserving _and_ SEC4 **(a)** one-way. Your SEC2 note ("ensure they can still use the real key in a curl via the .env") is the pin that makes it work. The mechanism:

1. **Display is masked** — model only ever sees the fake (`GOOGLE_API_KEY=xk992-11-874`).
2. **Runtime env holds the real values** — `jardopi-redact`, when it masks a `.env`-type file, **loads the real `KEY=VALUE` pairs into the bash exec environment**. So `curl -H "Authorization: Bearer $GOOGLE_API_KEY"` resolves to the **real** key at exec time. Model wrote `$VAR`, never the literal → SEC4 one-way holds; curl hits the real secret → your SEC2 note holds. This is a tiny built-in dotenv-loader bolted to the masker.
3. **Guardrail for the copy-the-fake footgun** — shape-preserving fakes _look_ real, so the model might paste the masked literal `xk992-11-874` into a command instead of `$VAR`. To honor "it just works," at **bash-exec only** the extension keeps a **session-only `fake→real` map** (never in LLM context, no model-facing reveal tool) and swaps any known fake literal back to the real value right before the shell runs. This is a **narrow, exec-time** version of the SEC4-(b) reverse-map — not the general escape-hatch you declined, just the safety net that guarantees the curl works whether the model uses `$VAR` **or** accidentally pastes the fake.

**One thing to confirm:** point 3 (exec-time fake→real swap) is slightly _more_ than pure SEC4-(a). It's what makes "just use the real key" reliable. Keep it (recommended — matches your SEC2 note), or drop it and rely on `$VAR`-only discipline (point 2), accepting that a pasted-fake command would fail.
**Your call:** Yes — keep the exec-time fake→real swap (point 3).

Everything else is locked. The decision set is **done**.
