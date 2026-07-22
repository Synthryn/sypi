# CLAUDE.md — jardopi project rules

Rules for any AI or human in this repo. **Hard constraints**, not suggestions. Conflict with default behavior → these win.

**What this is:** personal Pi coding-agent setup, built as independent Pi extensions on the Pi host (`@earendil-works/pi-coding-agent`). **Core principle:** rebuild features _my way_ — never install or import someone else's Pi extension; referencing their source for behavior is fine, and using Pi's own platform APIs (`pi.registerTool`, `ctx.ui.*`, `ctx.compact()`, native OAuth helpers) is fine (that's the framework, like importing React). The design laws (L1–L10), storage model, and conventions are defined below (§5–§6) — read them before writing code. Extension catalog + tier/core metadata: [`docs/extensions-map.md`](./docs/extensions-map.md).

---

## 1. Zero AI files in the repo — absolute

**Never create agent/tool config, state, session, memory, or scratch files inside this repo.** Not tracked, not untracked, not "temporarily." Includes (non-exhaustive):

```
.claude/  .claude.json  CLAUDE.local.md   .cursor/  .cursorrules   .aider*   .continue/
.windsurf/  .codeium/  .github/copilot*   .agent/  .agents/  .serena/  .crush/
.opencode/  .goose/   *.session.json   scratchpad/   .ai/   any AI tool's dotdir
```

- **Only** AI-authored files allowed: hand-directed instruction docs — **this `CLAUDE.md`** (plus `AGENTS.md` mirror if added). All else agent wants to write: banned.
- **Exception — Ordna:** `tasks/` and `.ordna/` are deliberate local project-management tool (not agent cruft). **Gitignored** — exist locally, never committed. Managed via `ordna` CLI, not by hand.
- **Temp/working files go to system scratchpad outside repo** (e.g. harness scratchpad dir), never working tree.
- `.gitignore` backstops accidents, but rule is **don't create at all** — gitignore entry not permission to write one.
- Mirrors project's own L3 law: jardopi writes nothing into user's repo; nothing writes AI cruft into _this_ one either.

Task seems to need file in banned path → stop, flag it.

## 2. TypeScript — maximum strictness

- **`strict: true` plus every extra strictness flag** (enforced by `tsconfig.json`): `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, `noPropertyAccessFromIndexSignature`, `noUnusedLocals`, `noUnusedParameters`, `allowUnreachableCode:false`, `isolatedModules`, `verbatimModuleSyntax`.
- **`any` banned.** Use `unknown` + narrowing, or real type. No `as any`, no `@ts-ignore`/`@ts-expect-error` without one-line justification comment on same construct.
- **No non-null assertions (`!`)** to silence compiler. Handle `undefined` — `noUncheckedIndexedAccess` exists precisely for this.
- Prefer `type` aliases + discriminated unions; validate external/tool input with **Typebox** schemas (Pi's convention), never trust `unknown` blindly.
- Every exported function: explicit return type. No implicit `any` params.
- Errors: throw `Error` subclasses with messages; never swallow. No empty `catch`.

## 3. Lint & format — oxc

- **Lint:** `oxlint` (config `.oxlintrc.json`). Warnings are errors (`--deny-warnings`). Enforced rules include: `no-explicit-any`, `no-non-null-assertion`, `no-unused-vars`, `no-floating-promises`, `eqeqeq`, `no-console` (use project logger / `ctx.ui`), consistent-type-imports.
- **Format:** `oxfmt` (config `oxfmt.toml`). **Don't** hand-format or fight formatter; run it. `npm run format` writes, `npm run format:check` verifies.
- Never disable lint rule inline to pass — fix code. Genuinely-needed suppression gets comment explaining why.

## 4. The gate — `npm run check`

Before extension ships (listed in `pi.extensions` manifest of `package.json`), **`npm run check` must pass**:

```
npm run check   # = typecheck (tsc --noEmit) && lint (oxlint) && format:check (oxfmt) && test (vitest)
```

Change not done until `check` green. No adding extension to manifest on red.

> Superseded by Pi packaging: old `ready:true`/`extensions.json` catalog gone. Install list now = `pi.extensions` array in `package.json`; "shipped" = "listed there." Tier/core-module metadata in `docs/extensions-map.md`.

## 5. Design laws (L1–L10) — every extension obeys these

- **L1 Independence:** an extension imports **only** `jardopi-core` (plus the Pi host). Never import another extension. Removing or breaking one **must** break nothing else.
- **L2 One tool per domain:** at most one `pi.registerTool` per extension; behaviors selected by an `op:` param. No tool floods (LSP = one `code_intel` with `op: rename|diagnostics|defs|refs`, not four tools). **Carve-out:** an extension may re-register Pi's _own_ built-in tools (same names) purely to restyle rendering — this overrides, adds **zero** tools to the model surface, so no-floods holds (`jardopi-tools`).
- **L3 Zero in-repo state:** jardopi writes **nothing** into the user's project. Session-scoped state → `pi.appendEntry()`; global/cross-session → `~/.pi/agent/jardopi/`, per-project keyed by path-slug. Only exception: a user-created `.pi/jardopi/` override. (Per §1, never _this_ repo either.)
- **L4 Caveman-ultra baked in:** the system prompt forces terse "caveman ultra" style globally, inherited by every subagent. Not a toggle. Token/context efficiency is first-class.
- **L5 rtk forced:** a `tool_call` hook auto-rewrites bash through `rtk`. Bypass **only** via an explicit `NORTK ` prefix; every bypass is logged so it stays rare and visible.
- **L6 First-party identity:** on any subscription-OAuth provider request, present as **that provider's official first-party client** (Anthropic → `claude-code/…`, xAI → `grok-cli/…`). **Never emit `jardopi`** on those requests; honest UA is fine on plain API calls. (Security-sensitive — get exactly right.)
- **L7 TypeScript + jiti:** extensions are TypeScript loaded by Pi's jiti loader — **no build step**. Tool params use Typebox schemas. Keep dependency-free except via core (only `jardopi-memory` has runtime deps).
- **L8 License:** GNU GPL v2 — copyleft; derivatives must stay open under GPLv2. Rebuilds are my own implementations.
- **L9 Definition of done:** an extension is done when (1) its mock-loop + CLI smoke test passes, (2) it has a one-paragraph `README.md` in its folder, (3) it's listed in the `pi.extensions` manifest of `package.json` (superseded the old `ready:true` catalog). Operational detail in §8.
- **L10 Uniform structure:** every extension puts state and surfaces UI the same way (§6 is the concrete contract): global state under `~/.pi/agent/jardopi/<domain>/` via `core/paths`, per-project nested by `<slug>` (L3); each extension **self-seeds** its defaults on `session_start`, **idempotent and write-if-absent** — never clobbering a hand-edit, migrating retired defaults rather than deleting them; every seeded resource is a **plain user-editable file** loaded from its dir, tunable consts promoted to seeded/per-profile config with **nothing hardcoded shut**; every standing-state command opens a **board-on-enter** picker (Convention A).

## 6. Storage & conventions (the L10 contract)

- **Home.** All jardopi global state lives under `~/.pi/agent/jardopi/` (inside Pi's `PI_CODING_AGENT_DIR`). There is **no** `~/.jardopi/`. Pi-native paths jardopi may legitimately touch outside `jardopi/` — `auth.json`, `settings.json`, `themes/`, `agents/` — are documented exceptions dictated by Pi's own loaders; everything else lives under `jardopi/`.
- **Paths (via `core/paths`).** One root, per-domain shape: a global singleton/config → `jardopi/<domain>.json`; a resource dir or per-project data → `jardopi/<domain>/`; per-project data → `jardopi/<domain>/<slug>/`, where `<slug>` = `basename-<8hex sha256(abspath)>`. One canonical dir per resource kind — two extensions never invent competing paths for the same thing. Secrets → OS keyring or a `0600` file written atomically (write-then-rename). The **one** in-repo path ever honored is the user-created `.pi/jardopi/` override.
- **Config tiers.** A tunable goes to the tier matching _how_ it varies: (1) a **per-profile field** in `jardopi/profiles/<name>.json` when it differs work-vs-personal — adds a field to the Profile schema, not a new file; (2) a **standalone global `jardopi/<domain>.json`** when user-tunable but not profile-scoped, registry-shaped, holding live selection, or needing `0600`/keyring; (3) a **`const` in code** only when the behavior is invariant. Where a const plausibly wants tuning, prefer promoting it over hardcoding shut.
- **Core promotion.** Logic lives in `jardopi-core` **only when a second extension needs it** (L1: an extension may import only core); single-use logic stays local. Core modules today: `paths`, `profile`, `perm-client`, `secrets`, `usage`, `oauth-device`/`oauth-code`, `caveman`, `rtk`, plus render helpers `markdown`/`width`. Extensions import via the fixed relative path (`../../jardopi/core/index.ts`).
- **Seeding — guarded, idempotent, migrate-don't-clobber.** On `session_start` each extension writes each bundled default **only if the path is absent** (never overwriting a hand-edit, ordering-independent); active/selection state is set **only when unset**; retiring a seed rewrites/deletes it **only when its bytes still exactly equal a known old seed** (a user edit is detected by the mismatch and left untouched). Bundled defaults resolve relative to the extension file. Runtime/token files (`tokens.json`, `memory.db`, venvs) are created lazily, never seeded.
- **User-editable resources — layered load.** A hand-editable resource is a plain file in its domain dir, loaded with three-scope precedence (**later wins**): (1) bundled defaults seeded on first run; (2) user global `jardopi/<domain>/`; (3) project override `.pi/jardopi/<domain>/` (Pi-native `.pi/agents/` for agents), trust-gated. A malformed file is skipped and reported as a startup diagnostic, never fatal — except registries that must **fail closed** for safety (`mysql.json` → deny-all on parse error). Adding, removing, or editing a resource is always a file edit, **never a code change**.
- **Board-on-enter.** Every command surfacing persistent standing state renders a **board** on Enter (**Convention A**: a titled card mounted as a **centered overlay** over the dimmed transcript via `mountBoard(..., { height: "centered" })` — the default for interactive boards/pickers/editors, laid out to use the wider frame, not mechanically wrapped; pinned/live surfaces that must stay visible while work streams — the subagent widget, statusline, `/subagents` monitor, chat-pinned progress bars — stay anchored/pinned instead). **Convention B** (`ctx.ui.select`/`ctx.ui.input`) is reserved for linear one-shot flows with no standing state. Fast-path args coexist (bare command → board, command + arg → direct action); a notify-dump is not a substitute for a board. Full overlay mechanics + command classification: [`docs/extensions-map.md`](./docs/extensions-map.md). Every interactive surface also owes the UX contract — plain wording, visible key legend, no blank empty state, one legend/confirm/notify format, defined narrow-width behavior, keyboard-first input: [`docs/ux-doctrine.md`](./docs/ux-doctrine.md).

## 7. Surgical changes

- Touch only what task needs. No refactor, rename, reformat of adjacent code not yours to change.
- Match surrounding style. Remove only imports/symbols _your_ change orphaned.
- One extension = one domain. Keep changes inside extension you work on unless task explicitly about `core`.

## 8. Testing & done

- Every extension ships `test.ts` using `test/harness.ts` (fake `pi`/`ctx`): mock-loop asserting tool/hook behavior + CLI smoke for anything shelling out (`sg`, `rtk`, LSP).
- Tests run against **temp `PI_CODING_AGENT_DIR`**, never real `~/.pi`.
- **Definition of done (L9):** `npm run check` green · one-paragraph `README.md` in extension folder · listed in `pi.extensions` manifest of `package.json`. Distribution Pi-native: `pi install git:github.com/jardo5/jardopi` on fresh machine, `pi update --extensions` to refresh (superseded old `jardopi sync`). User config (`settings.json`, profile edits) syncs via chezmoi, not this repo.

## 9. Commits

- Conventional style, present tense, scoped to one extension where possible: `feat(hashline): …`, `fix(core): …`, `docs: …`.
- Commit only when asked. Never commit with `check` red. Never commit banned §1 path.
