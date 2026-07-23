# AGENTS.md — jardopi project rules

Rules for any AI or human working in this repo. Hard constraints, not suggestions. When these conflict with default agent behavior, these win.

This is a personal Pi coding-agent setup, built as independent Pi extensions on the Pi host (`@earendil-works/pi-coding-agent`). Core principle: rebuild features my way. Never install or import someone else's Pi extension. Referencing their source for behavior is fine. Using Pi's own platform APIs (`pi.registerTool`, `ctx.ui.*`, `ctx.compact()`, native OAuth helpers) is fine too, that's the framework, like importing React.

Extension catalog and per-extension reference: the [extensions reference](https://jardo5.github.io/jardopi/reference/extensions/) on the docs site and [`docs/extensions-map.md`](./docs/extensions-map.md).

---

## 1. Zero AI files in the repo

Never create agent/tool config, state, session, memory, or scratch files inside this repo. Not tracked, not untracked, not "temporarily." Includes, non-exhaustive:

```
.claude/  .claude.json  CLAUDE.local.md   .cursor/  .cursorrules   .aider*   .continue/
.windsurf/  .codeium/  .github/copilot*   .agent/  .agents/  .serena/  .crush/
.opencode/  .goose/   *.session.json   scratchpad/   .ai/   any AI tool's dotdir
```

- Only AI-authored files allowed: hand-directed instruction docs, meaning this `AGENTS.md` and the `CLAUDE.md` pointer to it. Everything else an agent wants to write here is banned.
- Exception, Ordna: `tasks/` and `.ordna/` are a deliberate local project-management tool, not agent cruft. Gitignored, exist locally, never committed. Managed via the `ordna` CLI, not by hand.
- Temp and working files go to a system scratchpad outside the repo (e.g. the harness scratchpad dir), never the working tree.
- `.gitignore` backstops accidents, but the rule is don't create at all. A gitignore entry is not permission to write one.
- Mirrors this project's own L3 law below: jardopi writes nothing into a user's repo, and nothing writes AI cruft into this one either.

If a task seems to need a file in a banned path, stop and flag it.

## 2. TypeScript, maximum strictness

- `strict: true` plus every extra strictness flag (enforced by `tsconfig.json`): `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, `noPropertyAccessFromIndexSignature`, `noUnusedLocals`, `noUnusedParameters`, `allowUnreachableCode: false`, `isolatedModules`, `verbatimModuleSyntax`.
- `any` is banned. Use `unknown` plus narrowing, or a real type. No `as any`, no `@ts-ignore`/`@ts-expect-error` without a one-line justification comment on the same construct.
- No non-null assertions (`!`) to silence the compiler. Handle `undefined`; `noUncheckedIndexedAccess` exists precisely for this.
- Prefer `type` aliases and discriminated unions. Validate external and tool input with Typebox schemas (Pi's convention). Never trust `unknown` blindly.
- Every exported function gets an explicit return type. No implicit `any` params.
- Throw `Error` subclasses with messages. Never swallow errors. No empty `catch`.

## 3. Lint and format, oxc

- Lint: `oxlint` (config `.oxlintrc.json`). Warnings are errors (`--deny-warnings`). Enforced rules include `no-explicit-any`, `no-non-null-assertion`, `no-unused-vars`, `no-floating-promises`, `eqeqeq`, `no-console` (use the project logger or `ctx.ui`), consistent-type-imports.
- Format: `oxfmt` (config `oxfmt.toml`). Don't hand-format or fight the formatter, run it. `npm run format` writes, `npm run format:check` verifies. `oxfmt` also formats Markdown; run `npm run format` after editing docs or `format:check` fails.
- Never disable a lint rule inline just to pass. Fix the code. A genuinely needed suppression gets a comment explaining why.

## 4. Glyph policy

- Terminal icons: Nerd Font glyphs only. No emoji, no dingbats, no geometric shapes. Enforced by a test in `npm run check`.
- Markdown docs render on GitHub in a browser, where Nerd Font private-use codepoints show as tofu. Docs use ASCII (`[x]`, `-`) and contain no emoji. Typographic punctuation (em dash, ellipsis, arrows, box drawing) stays legal everywhere.

## 5. The gate: `npm run check`

Before an extension ships (listed in the `pi.extensions` manifest of `package.json`), `npm run check` must pass:

```
npm run check   # = typecheck (tsc --noEmit) && lint (oxlint) && format:check (oxfmt) && test (vitest)
```

A change is not done until `check` is green. Never add an extension to the manifest on red. CI runs the same `npm run check` on every PR and on pushes to `master`.

## 6. Design laws (L1-L10)

Every extension obeys these.

- **L1 Independence.** An extension imports only `jardopi-core`, plus the Pi host. Never import another extension. Removing or breaking one extension must break nothing else.
- **L2 One tool per domain.** At most one `pi.registerTool` per extension; behaviors selected by an `op:` param. No tool floods (LSP is one `code_intel` tool with `op: rename|diagnostics|defs|refs`, not four tools). Carve-out: an extension may re-register Pi's own built-in tools under the same names purely to restyle rendering. That overrides, adds zero tools to the model surface, so no-floods still holds (`jardopi-tools`).
- **L3 Zero in-repo state.** jardopi writes nothing into the user's project. Session-scoped state goes to `pi.appendEntry()`; global or cross-session state goes to `~/.pi/agent/jardopi/`, per-project keyed by a path slug. The only exception is a user-created `.pi/jardopi/` override. Per §1, never this repo either.
- **L4 Caveman-ultra baked in.** The system prompt forces terse "caveman ultra" style globally, inherited by every subagent. Not a toggle. Token and context efficiency is first-class.
- **L5 rtk forced.** A `tool_call` hook auto-rewrites bash through `rtk`. Bypass only via an explicit `NORTK ` prefix; every bypass is logged so it stays rare and visible.
- **L6 First-party identity.** On any subscription-OAuth provider request, present as that provider's official first-party client (Anthropic to `claude-code/...`, xAI to `grok-cli/...`). Never emit `jardopi` on those requests. An honest user agent is fine on plain API calls. Security-sensitive, get this exactly right.
- **L7 TypeScript plus jiti.** Extensions are TypeScript loaded by Pi's jiti loader. No build step. Tool params use Typebox schemas. Stay dependency-free except through core (only `jardopi-memory` has runtime deps).
- **L8 License.** GNU GPL v2, copyleft. Derivatives must stay open under GPLv2. Rebuilds are original implementations.
- **L9 Definition of done.** An extension is done when its mock-loop and CLI smoke test pass, it has a one-paragraph `README.md` in its folder, and it's listed in the `pi.extensions` manifest of `package.json`. Operational detail in §10.
- **L10 Uniform structure.** Every extension puts state and surfaces UI the same way (§7 is the concrete contract): global state under `~/.pi/agent/jardopi/<domain>/` via `core/paths`, per-project nested by `<slug>` (L3). Each extension self-seeds its defaults on `session_start`, idempotent and write-if-absent, never clobbering a hand-edit, migrating retired defaults rather than deleting them. Every seeded resource is a plain user-editable file loaded from its own dir; tunable consts get promoted to seeded or per-profile config, nothing hardcoded shut. Every standing-state command opens a board-on-enter picker (Convention A, see §7).

## 7. Storage and conventions (the L10 contract)

- **Home.** All jardopi global state lives under `~/.pi/agent/jardopi/` (inside Pi's `PI_CODING_AGENT_DIR`). There is no `~/.jardopi/`. Pi-native paths jardopi may legitimately touch outside `jardopi/` (`auth.json`, `settings.json`, `themes/`, `agents/`) are documented exceptions dictated by Pi's own loaders. Everything else lives under `jardopi/`.
- **Paths (via `core/paths`).** One root, per-domain shape: a global singleton/config is `jardopi/<domain>.json`; a resource dir or per-project data is `jardopi/<domain>/`; per-project data is `jardopi/<domain>/<slug>/`, where `<slug>` is `basename-<8hex sha256(abspath)>`. One canonical dir per resource kind; two extensions never invent competing paths for the same thing. Secrets go to the OS keyring or a `0600` file written atomically (write-then-rename). The one in-repo path ever honored is a user-created `.pi/jardopi/` override.
- **Config tiers.** A tunable goes to the tier matching how it varies: a per-profile field in `jardopi/profiles/<name>.json` when it differs work-vs-personal (adds a field to the Profile schema, not a new file); a standalone global `jardopi/<domain>.json` when user-tunable but not profile-scoped, registry-shaped, holding live selection, or needing `0600`/keyring; a `const` in code only when the behavior is invariant. Where a const plausibly wants tuning, prefer promoting it over hardcoding it shut.
- **Core promotion.** Logic lives in `jardopi-core` only when a second extension needs it (L1: an extension may import only core); single-use logic stays local. Core modules today: `paths`, `profile`, `perm-client`, `secrets`, `usage`, `oauth-device`/`oauth-code`, `caveman`, `rtk`, plus render helpers `markdown`/`width`. Extensions import via the fixed relative path (`../../jardopi/core/index.ts`).
- **Seeding.** Guarded, idempotent, migrate-don't-clobber. On `session_start` each extension writes each bundled default only if the path is absent, never overwriting a hand-edit, ordering-independent. Active/selection state is set only when unset. Retiring a seed rewrites or deletes it only when its bytes still exactly equal a known old seed; a user edit is detected by the mismatch and left untouched. Bundled defaults resolve relative to the extension file. Runtime/token files (`tokens.json`, `memory.db`, venvs) are created lazily, never seeded.
- **User-editable resources.** A hand-editable resource is a plain file in its domain dir, loaded with three-scope precedence where later wins: bundled defaults seeded on first run; user global `jardopi/<domain>/`; project override `.pi/jardopi/<domain>/` (Pi-native `.pi/agents/` for agents), trust-gated. A malformed file is skipped and reported as a startup diagnostic, never fatal, except registries that must fail closed for safety (`mysql.json` denies all on a parse error). Adding, removing, or editing a resource is always a file edit, never a code change.
- **Board-on-enter.** Every command surfacing persistent standing state renders a board on Enter (Convention A): a titled card mounted as a centered overlay over the dimmed transcript via `mountBoard(..., { height: "centered" })`. This is the default for interactive boards, pickers, and editors, laid out to use the wider frame rather than mechanically wrapped. Pinned/live surfaces that must stay visible while work streams (the subagent widget, the statusline, the `/subagents` monitor, chat-pinned progress bars) stay anchored/pinned instead. Convention B (`ctx.ui.select`/`ctx.ui.input`) is reserved for linear one-shot flows with no standing state. Fast-path args coexist: bare command opens a board, command plus arg does a direct action. A notify-dump is not a substitute for a board. Full overlay mechanics and command classification live in [`docs/extensions-map.md`](./docs/extensions-map.md).

## 8. UX contract

Every interactive surface owes this contract. It's what a reviewer checks a UI-carrying diff against.

- **Wording.** Lowercase, no terminal period. Domain-prefixed, lowercase domain (`atlassian:` not `Atlassian:`). Name the thing and the remedy: `"<what happened> - <what to do>"`. No jargon, codes, or blame. Active voice, present-tense receipts.
- **Notify severity.** A success receipt is one short lowercase past-tense line as `"info"`. A caught `Error`'s message surfaces verbatim as `"warning"`. A usage/validation reply is `"error"` or `"warning"`. A notify is never a substitute for a board.
- **Discoverability.** Every interactive surface renders a key legend for every key it honors. First-run and empty states explain what the surface is and what to do, never render blank. The legend is part of the shared component, not the caller.
- **Consistency.** One legend/hint-row format: `key action · key action · q/esc close`, lowercase, `·` between items, no `:`/`=` between key and verb, movement as `↑↓`, always ending in the escape hatch, which leads with the mobile-reachable `q`. One confirm/cancel idiom: `enter <verb> · q/esc <verb>`; `q`/`esc` always aborts without side effect, never a positive action. Cards, boards, and pickers come only from the shared UI kit (`core/card.ts`, `core/board.ts`, `core/picker.ts`); a local reimplementation of a kit surface is banned (L1).
- **Responsiveness.** Every component defines its own narrow behavior: which columns drop, what truncates, what stacks. Side-by-side layouts use `hstack`'s `collapseBelow` breakpoint; they never assume the wide case. No fixed-width assumptions or hand-measured column math; measure through `core/tui` (`visibleWidth`/`truncateToWidth`/`sliceByColumn`), never by counting characters. Legible and non-throwing down to 20 columns. Every custom surface mounts through `tuiComponent`.
- **Input.** Keyboard operates everything; every action has a key, advertised in the legend. Per-item expansion is keyboard-focus-driven, not only a global toggle. Mouse is additive-only and never routes over the inline transcript: a full-height overlay takes the any-motion path (wheel scroll, hover, click-select); a centered board may opt into click-only tap-select.
- **PR compliance checklist.** Wording, legend, empty state, consistency, responsive, boundary (`tuiComponent`), input. Each box must be true, or marked `-` with a one-line reason.

## 9. Surgical changes

- Touch only what the task needs. No refactor, rename, or reformat of adjacent code that isn't yours to change.
- Match the surrounding style, even where you'd do it differently.
- Remove only imports and symbols your own change orphaned. Leave other dead code; mention it, don't delete it.
- One extension, one domain. Keep changes inside the extension you're working on unless the task is explicitly about `core`.

## 10. Testing and definition of done

- Every extension ships a `test.ts` using `test/harness.ts` (fake `pi`/`ctx`): a mock-loop asserting tool/hook behavior, plus a CLI smoke test for anything that shells out (`sg`, `rtk`, LSP).
- Tests run against a temp `PI_CODING_AGENT_DIR`, never real `~/.pi`.
- Definition of done (L9): `npm run check` green, one-paragraph `README.md` in the extension folder, listed in the `pi.extensions` manifest of `package.json`. Distribution is Pi-native: `pi install git:github.com/jardo5/jardopi` on a fresh machine, `pi update --extensions` to refresh. User config (`settings.json`, profile edits) syncs via chezmoi, not this repo.

## 11. Commits

- Conventional Commits, present tense, scoped to one extension where possible: `feat(hashline): ...`, `fix(core): ...`, `docs: ...`.
- Commit only when asked. Never commit with `check` red. Never commit a banned §1 path.
