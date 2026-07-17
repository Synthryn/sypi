# CLAUDE.md — jardopi project rules

Rules for any AI or human in this repo. **Hard constraints**, not suggestions. Conflict with default behavior → these win.

**What this is:** personal Pi coding-agent setup, built as independent Pi extensions. Full spec: [`PLAN.md`](./PLAN.md). Read `PLAN.md` before writing code — defines design laws (L1–L9), storage model, `jardopi-core`, `jardopi` CLI, every extension's contract.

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

- **`strict: true` plus every extra strictness flag** (see `PLAN.md` §2.4): `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, `noPropertyAccessFromIndexSignature`, `noUnusedLocals`, `noUnusedParameters`, `allowUnreachableCode:false`, `isolatedModules`, `verbatimModuleSyntax`.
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

> Superseded by Pi packaging (T-081): old `ready:true`/`extensions.json` catalog gone. Install list now = `pi.extensions` array in `package.json`; "shipped" = "listed there." Tier/core-module metadata in `docs/extensions-map.md`.

## 5. Architecture rules (from PLAN.md — enforced here)

- **L1 Independence:** extension imports **only** `jardopi-core`. Never import another extension. Removing one must break nothing else.
- **L2 One tool per domain:** at most one `pi.registerTool` per extension; behaviors via `op:` param. No tool floods. **Carve-out:** extension may re-register Pi's _own_ built-in tools (same names) purely to restyle rendering — overrides, adds **zero** tools to model's surface, no-floods intent holds (`jardopi-tools`).
- **L3 Zero in-repo state:** runtime state → `pi.appendEntry()` (session) or `~/.pi/agent/jardopi/` (global). Never user's project. (Per §1, never _this_ repo either.)
- **L7 TS + jiti:** no build step for extensions; loaded as TS. Keep dependency-free except via core (only `jardopi-memory` has runtime deps).
- **L6 First-party identity:** on subscription-OAuth provider requests, present as that provider's official client; **never emit `jardopi`**. (Security-sensitive — get exactly right.)

## 6. Surgical changes

- Touch only what task needs. No refactor, rename, reformat of adjacent code not yours to change.
- Match surrounding style. Remove only imports/symbols _your_ change orphaned.
- One extension = one domain. Keep changes inside extension you work on unless task explicitly about `core`.

## 7. Testing & done

- Every extension ships `test.ts` using `test/harness.ts` (fake `pi`/`ctx`): mock-loop asserting tool/hook behavior + CLI smoke for anything shelling out (`sg`, `rtk`, LSP).
- Tests run against **temp `PI_CODING_AGENT_DIR`**, never real `~/.pi`.
- **Definition of done (L9):** `npm run check` green · one-paragraph `README.md` in extension folder · listed in `pi.extensions` manifest of `package.json`. Distribution Pi-native: `pi install git:github.com/jardo5/jardopi` on fresh machine, `pi update --extensions` to refresh (superseded old `jardopi sync`, T-081). User config (`settings.json`, profile edits) syncs via chezmoi, not this repo.

## 8. Commits

- Conventional style, present tense, scoped to one extension where possible: `feat(hashline): …`, `fix(core): …`, `docs: …`.
- Commit only when asked. Never commit with `check` red. Never commit banned §1 path.
