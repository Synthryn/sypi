# CLAUDE.md — jardopi project rules

Rules for any AI or human working in this repo. These are **hard constraints**, not suggestions. When they conflict with a default behavior, these win.

**What this is:** my personal Pi coding-agent setup, built as independent Pi extensions. The full spec is [`PLAN.md`](./PLAN.md). Read `PLAN.md` before writing code — it defines the design laws (L1–L9), the storage model, `jardopi-core`, the `jardopi` CLI, and every extension's contract.

---

## 1. Zero AI files in the repo — absolute

**Never create agent/tool config, state, session, memory, or scratch files inside this repo.** Not tracked, not untracked, not "temporarily." This includes (non-exhaustive):

```
.claude/  .claude.json  CLAUDE.local.md   .cursor/  .cursorrules   .aider*   .continue/
.windsurf/  .codeium/  .github/copilot*   .agent/  .agents/  .serena/  .crush/
.opencode/  .goose/   *.session.json   scratchpad/   .ai/   any AI tool's dotdir
```

- The **only** AI-authored files allowed to live here are hand-directed instruction docs: **this `CLAUDE.md`** (and an `AGENTS.md` mirror if added). Everything else an AI agent wants to write is banned.
- **Exception — Ordna:** `tasks/` and `.ordna/` are the deliberate local project-management tool (not agent cruft). They are **gitignored** — allowed to exist locally, never committed. Managed via the `ordna` CLI, not by hand.
- **Temp/working files go to the system scratchpad outside the repo** (e.g. the harness scratchpad dir), never into the working tree.
- `.gitignore` backstops accidental creation, but the rule is **don't create them at all** — a gitignore entry is not permission to write one.
- This mirrors the project's own L3 law: jardopi writes nothing into a user's repo; nothing writes AI cruft into _this_ one either.

If a task seems to need a file in one of these paths, stop and flag it instead.

## 2. TypeScript — maximum strictness

- **`strict: true` plus every extra strictness flag** (see `PLAN.md` §2.4): `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, `noPropertyAccessFromIndexSignature`, `noUnusedLocals`, `noUnusedParameters`, `allowUnreachableCode:false`, `isolatedModules`, `verbatimModuleSyntax`.
- **`any` is banned.** Use `unknown` + narrowing, or a real type. No `as any`, no `@ts-ignore`/`@ts-expect-error` without a one-line justification comment on the same construct.
- **No non-null assertions (`!`)** to silence the compiler. Handle the `undefined` — `noUncheckedIndexedAccess` exists precisely so you do.
- Prefer `type` aliases + discriminated unions; validate external/tool input with **Typebox** schemas (Pi's convention), never trust an `unknown` blindly.
- Every exported function has an explicit return type. No implicit `any` params.
- Errors: throw `Error` subclasses with messages; never swallow. No empty `catch`.

## 3. Lint & format — oxc

- **Lint:** `oxlint` (config `.oxlintrc.json`). Warnings are errors (`--deny-warnings`). Enforced rules include: `no-explicit-any`, `no-non-null-assertion`, `no-unused-vars`, `no-floating-promises`, `eqeqeq`, `no-console` (use the project logger / `ctx.ui`), consistent-type-imports.
- **Format:** `oxfmt` (config `oxfmt.toml`). Do **not** hand-format or fight the formatter; run it. `npm run format` writes, `npm run format:check` verifies.
- Never disable a lint rule inline to make code pass — fix the code. A genuinely-needed suppression gets a comment explaining why.

## 4. The gate — `npm run check`

Before an extension ships (is listed in the `pi.extensions` manifest of `package.json`), **`npm run check` must pass**:

```
npm run check   # = typecheck (tsc --noEmit) && lint (oxlint) && format:check (oxfmt) && test (vitest)
```

A change isn't done until `check` is green. Don't add an extension to the manifest on red.

> Superseded by Pi packaging (T-081): the old `ready:true`/`extensions.json` catalog is gone. The install list is now the `pi.extensions` array in `package.json`; "shipped" = "listed there." Tier/core-module metadata lives in `docs/extensions-map.md`.

## 5. Architecture rules (from PLAN.md — enforced here)

- **L1 Independence:** an extension imports **only** `jardopi-core`. Never import another extension. Removing one must break nothing else.
- **L2 One tool per domain:** at most one `pi.registerTool` per extension; behaviors via an `op:` param. No tool floods. **Carve-out:** an extension may re-register Pi's _own_ built-in tools (same names) purely to restyle their rendering — this overrides, adding **zero** tools to the model's surface, so the no-floods intent holds (`jardopi-tools`).
- **L3 Zero in-repo state:** runtime state → `pi.appendEntry()` (session) or `~/.pi/agent/jardopi/` (global). Never a user's project. (And per §1, never _this_ repo either.)
- **L7 TS + jiti:** no build step for extensions; they're loaded as TS. Keep them dependency-free except via core (only `jardopi-memory` has runtime deps).
- **L6 First-party identity:** on subscription-OAuth provider requests, present as that provider's official client; **never emit `jardopi`**. (Security-sensitive — get it exactly right.)

## 6. Surgical changes

- Touch only what the task needs. Don't refactor, rename, or reformat adjacent code that isn't yours to change.
- Match the surrounding style. Remove only the imports/symbols _your_ change orphaned.
- One extension = one domain. Keep changes inside the extension you're working on unless the task is explicitly about `core`.

## 7. Testing & done

- Every extension ships a `test.ts` using `test/harness.ts` (fake `pi`/`ctx`): a mock-loop asserting tool/hook behavior + CLI smoke for anything shelling out (`sg`, `rtk`, LSP).
- Tests run against a **temp `PI_CODING_AGENT_DIR`**, never your real `~/.pi`.
- **Definition of done (L9):** `npm run check` green · one-paragraph `README.md` in the extension folder · listed in the `pi.extensions` manifest of `package.json`. Distribution is then Pi-native: `pi install git:github.com/jardo5/jardopi` on a fresh machine, `pi update --extensions` to refresh (superseded the old `jardopi sync`, T-081). User config (`settings.json`, profile edits) syncs via chezmoi, not this repo.

## 8. Commits

- Conventional style, present tense, scoped to one extension where possible: `feat(hashline): …`, `fix(core): …`, `docs: …`.
- Commit only when asked. Never commit with `check` red. Never commit a banned §1 path.
