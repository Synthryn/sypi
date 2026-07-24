# AGENTS.md — jardopi project rules

Rules for any AI or human working in this repo. Hard constraints, not suggestions. When these conflict with default agent behavior, these win.

A personal Pi coding-agent setup, built as independent extensions on the Pi host (`@earendil-works/pi-coding-agent`). Core principle: rebuild features my way. Never install or import someone else's Pi extension; reading their source for behavior is fine. Pi's own platform APIs (`pi.registerTool`, `ctx.ui.*`, `ctx.compact()`, native OAuth helpers) are the framework, like importing React — use them freely.

Extension catalog: the [extensions reference](https://jardo5.github.io/jardopi/reference/extensions/) and [`docs/extensions-map.md`](./docs/extensions-map.md).

---

## 1. Zero AI files, and only jardopi/Pi gets named

Never create agent/tool config, state, session, memory, or scratch files inside this repo. Not tracked, not untracked, not "temporarily." Non-exhaustive:

```
.claude/  .claude.json  CLAUDE.local.md   .cursor/  .cursorrules   .aider*   .continue/
.windsurf/  .codeium/  .github/copilot*   .agent/  .agents/  .serena/  .crush/
.opencode/  .goose/   *.session.json   scratchpad/   .ai/   any AI tool's dotdir
```

- The only AI-authored files allowed are hand-directed instruction docs: this `AGENTS.md` and the `CLAUDE.md` pointer to it.
- Exception, Ordna: `tasks/` and `.ordna/` are a deliberate local project-management tool. Gitignored, local-only, never committed, managed via the `ordna` CLI.
- Temp and working files go to a scratchpad outside the repo, never the working tree.
- `.gitignore` backstops accidents; it is not permission to write one.
- Mirrors L3: jardopi writes nothing into a user's repo, and nothing writes AI cruft into this one.

**Naming other harnesses.** In prose — comments, JSDoc, READMEs, docs — the only coding agent this repo names is **jardopi**, or **Pi** where the host itself is meant. Never Claude Code, Codex, Kilo, Kiro, OpenCode, oh-my-pi, Aider, Cursor, Windsurf, Copilot, Crush, Goose, or any other harness.

The exception is **load-bearing** references, which stay verbatim and are not lint:

- L6 first-party identity strings (`claude-code/<ver>`, `grok-cli/<ver>`, `kimi-code-cli/<ver>`, client ids, beta flags, tool-name shims) — and the comments explaining why each is required.
- `jardopi-cc-seed` credential paths, `jardopi-prompt`'s rules filenames and `.cursor`/`.claude` rules subpaths.
- The cross-harness benchmark roster under `test/bench/isolated-harness/`.
- The banned-dotdir list above and its `.gitignore` mirror.
- `jardopi-slop` detection data.
- Model and product names (Claude, Opus, Sonnet, Haiku, Grok, Kimi, Claude Pro/Max) — not harnesses.
- Homographs: `cursor` meaning a terminal/parser/DB cursor, `copilot` as the `jardopi-permissions` approval posture.

If a task seems to need a banned path, or you cannot tell whether a reference is load-bearing, stop and flag it. Never guess.

## 2. TypeScript, maximum strictness

- `strict: true` plus every extra flag (`tsconfig.json`): `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, `noPropertyAccessFromIndexSignature`, `noUnusedLocals`, `noUnusedParameters`, `allowUnreachableCode: false`, `isolatedModules`, `verbatimModuleSyntax`.
- `any` is banned. Use `unknown` plus narrowing, or a real type. No `as any`; no `@ts-ignore`/`@ts-expect-error` without a one-line justification comment on the same construct.
- No non-null assertions (`!`) to silence the compiler. Handle `undefined` — `noUncheckedIndexedAccess` exists for this.
- Prefer `type` aliases and discriminated unions. Validate external and tool input with Typebox schemas. Never trust `unknown` blindly.
- Every exported function gets an explicit return type. No implicit `any` params.
- Throw `Error` subclasses with messages. Never swallow errors. No empty `catch`.

## 3. Comments

Use comments sparingly. The enforced standard:

- **Never comment out code.** Delete it. Git remembers.
- **Never narrate the act of changing code.** No past tense about edits — "added", "removed", "changed", "now handles", "updated to". Bad: `this.timeout(10_000); // Increase timeout for API calls`. Bad: `// This function now validates the input before processing`.
- **Never restate what the next line obviously does.**
- **A comment must be shorter than the code it documents.** A 4-line function gets at most a 1-line doc. Over that, cut it to one line or delete it. A comment longer than its code is the single most reliable bloat signal in this repo.
- **File headers: 6 lines max**, `/**` and `*/` included. One sentence on what the module is, plus at most one genuinely non-obvious constraint. Not an architecture essay, not a migration history, not a restatement of what the exports already say.
- **No doctrine citations in code.** `(L10: nothing hardcoded shut)`, `(L3)`, `per AGENTS.md §7`, `(T-358)`. The rule lives here; repeating it at the call site is noise. The one exception is L6 identity rationale, where the constraint is security-critical and non-obvious.
- **State the fact once.** The same explanation in the file header and on the symbol means deleting it from the header.
- **Consts earn a comment only when the VALUE is non-obvious.** Keep "2 minutes, long enough that a real boundary lands first"; drop "tunable per profile via `x.y`" — the schema already says that.
- **Comment only what is genuinely non-obvious**: a tricky algorithm, a non-obvious workaround, a gotcha that would bite the next reader, or the "why" behind a security or protocol constraint (L6 identity, fail-closed permission checks, transport quirks). These earn their place — keep them tight.
- **JSDoc is the documentation form** for exported functions: purpose, params, return. Not inline prose walking through the logic step by step. Add it where an export genuinely benefits; do not paper every symbol reflexively, and never JSDoc an individual `it(...)` block — the test name is the doc. If the name and signature already say it, there is no doc to write.
- **Preserved by default**: license headers, `@ts-expect-error` and lint-suppression justifications (§2 requires them), functional directives that only look like comments (`# syntax=`, shebangs), and `// ── name ─────` section dividers in files over 250 lines, where they are navigation. Below that length a divider is decoration — cut it.
- **Rule of thumb**: comment lines should sit near or below 15% of a file. Security and protocol modules (L6 identity, the permission guard, the SQL gate, SSRF, ANSI/transport handling) legitimately run higher — nothing else does.

## 4. Lint, format, glyphs

- Lint: `oxlint` (`.oxlintrc.json`), warnings are errors (`--deny-warnings`). Enforced: `no-explicit-any`, `no-non-null-assertion`, `no-unused-vars`, `no-floating-promises`, `eqeqeq`, `no-console` (use the project logger or `ctx.ui`), consistent-type-imports. Never disable a rule inline just to pass — fix the code; a genuinely needed suppression gets a reason.
- Format: `oxfmt` (`oxfmt.toml`). Don't hand-format or fight it. `npm run format` writes, `npm run format:check` verifies. It formats Markdown too — run `npm run format` after editing docs or `format:check` fails.
- Terminal icons: Nerd Font glyphs only. No emoji, no dingbats, no geometric shapes. Enforced by a test in `npm run check`.
- Markdown renders on GitHub, where Nerd Font private-use codepoints show as tofu — docs use ASCII (`[x]`, `-`) and contain no emoji. Typographic punctuation (em dash, ellipsis, arrows, box drawing) is legal everywhere.

## 5. The gate, and definition of done

```
npm run check   # typecheck (tsc --noEmit) && lint (oxlint) && format:check (oxfmt) && test (vitest)
```

A change is not done until `check` is green. CI runs the same command on every PR and on pushes to `master`.

An extension is **done** (L9) when: `check` is green, it ships a `test.ts` using `test/harness.ts` (a mock-loop asserting tool/hook behavior, plus a CLI smoke test for anything that shells out — `sg`, `rtk`, LSP), it has a one-paragraph `README.md` in its folder, and it is listed in the `pi.extensions` manifest of `package.json`. Never add an extension to the manifest on red.

Tests run against a temp `PI_CODING_AGENT_DIR`, never real `~/.pi`. Distribution is Pi-native: `pi install git:github.com/jardo5/jardopi`, `pi update --extensions` to refresh. User config syncs via chezmoi, not this repo.

## 6. Design laws (L1-L10)

Every extension obeys these.

- **L1 Independence.** An extension imports only `jardopi-core`, plus the Pi host. Never import another extension. Removing or breaking one must break nothing else.
- **L2 One tool per domain.** At most one `pi.registerTool` per extension; behaviors selected by an `op:` param. No tool floods — LSP is one `code_intel` tool with `op: rename|diagnostics|defs|refs`, not four tools. Carve-out: an extension may re-register Pi's built-in tools under the same names purely to restyle rendering, which adds zero tools to the model surface (`jardopi-tools`).
- **L3 Zero in-repo state.** jardopi writes nothing into the user's project. Session state goes to `pi.appendEntry()`; global or cross-session state to `~/.pi/agent/jardopi/`, per-project keyed by a path slug. Only exception: a user-created `.pi/jardopi/` override. Per §1, never this repo either.
- **L4 Caveman-ultra baked in.** The system prompt forces terse "caveman ultra" style globally, inherited by every subagent. Not a toggle. Token and context efficiency is first-class.
- **L5 rtk forced.** A `tool_call` hook auto-rewrites bash through `rtk`. Bypass only via an explicit `NORTK ` prefix; every bypass is logged so it stays rare and visible.
- **L6 First-party identity.** On any subscription-OAuth provider request, present as that provider's official first-party client (Anthropic `claude-code/...`, xAI `grok-cli/...`). Never emit `jardopi` on those requests. An honest user agent is fine on plain API calls. Security-sensitive — get this exactly right, and see §1 on why these strings are never cleaned up.
- **L7 TypeScript plus jiti.** Extensions are TypeScript loaded by Pi's jiti loader. No build step. Tool params use Typebox schemas. Dependency-free except through core (only `jardopi-memory` has runtime deps).
- **L8 License.** GNU GPL v2, copyleft. Derivatives stay open under GPLv2. Rebuilds are original implementations.
- **L9 Definition of done.** See §5.
- **L10 Uniform structure.** Every extension stores state and surfaces UI the same way; §7 is the concrete contract. Each self-seeds its defaults on `session_start`, idempotent and write-if-absent, never clobbering a hand-edit, migrating retired defaults rather than deleting them. Every seeded resource is a plain user-editable file; tunable consts get promoted to seeded or per-profile config, nothing hardcoded shut. Every standing-state command opens a board-on-enter picker (Convention A, §7).

## 7. Storage and conventions (the L10 contract)

- **Home.** All jardopi global state lives under `~/.pi/agent/jardopi/` (inside Pi's `PI_CODING_AGENT_DIR`). There is no `~/.jardopi/`. Pi-native paths jardopi may legitimately touch outside `jardopi/` (`auth.json`, `settings.json`, `themes/`, `agents/`) are documented exceptions dictated by Pi's own loaders.
- **Paths (via `core/paths`).** One root, per-domain shape: a global singleton/config is `jardopi/<domain>.json`; a resource dir is `jardopi/<domain>/`; per-project data is `jardopi/<domain>/<slug>/`, where `<slug>` is `basename-<8hex sha256(abspath)>`. One canonical dir per resource kind; two extensions never invent competing paths for the same thing. Secrets go to the OS keyring or a `0600` file written atomically (write-then-rename). The one in-repo path ever honored is a user-created `.pi/jardopi/` override.
- **Config tiers.** Match the tier to how the tunable varies: a per-profile field in `jardopi/profiles/<name>.json` when it differs work-vs-personal (a field on the Profile schema, not a new file); a standalone global `jardopi/<domain>.json` when user-tunable but not profile-scoped, registry-shaped, holding live selection, or needing `0600`/keyring; a `const` in code only when the behavior is invariant. Where a const plausibly wants tuning, promote it rather than hardcode it shut.
- **Core promotion.** Logic moves to `jardopi-core` only when a second extension needs it (L1); single-use logic stays local. Core today: `paths`, `profile`, `perm-client`, `secrets`, `usage`, `oauth-device`/`oauth-code`, `caveman`, `rtk`, plus render helpers `markdown`/`width`. Extensions import via the fixed relative path (`../../jardopi/core/index.ts`).
- **Seeding.** Guarded, idempotent, migrate-don't-clobber. On `session_start` each extension writes each bundled default only if absent, ordering-independent. Active/selection state is set only when unset. Retiring a seed rewrites or deletes it only when its bytes still exactly equal a known old seed — a mismatch means a user edit, which is left alone. Bundled defaults resolve relative to the extension file. Runtime/token files (`tokens.json`, `memory.db`, venvs) are created lazily, never seeded.
- **User-editable resources.** A hand-editable resource is a plain file in its domain dir, loaded with three-scope precedence, later wins: bundled defaults seeded on first run; user global `jardopi/<domain>/`; project override `.pi/jardopi/<domain>/` (Pi-native `.pi/agents/` for agents), trust-gated. A malformed file is skipped and reported as a startup diagnostic, never fatal — except registries that must fail closed for safety (`mysql.json` denies all on a parse error). Adding, removing, or editing a resource is always a file edit, never a code change.
- **Board-on-enter.** Every command surfacing persistent standing state renders a board on Enter (Convention A): a titled card mounted as a centered overlay over the dimmed transcript via `mountBoard(..., { height: "centered" })`. This is the default for boards, pickers, and editors, laid out to use the wider frame rather than mechanically wrapped. Pinned/live surfaces that must stay visible while work streams (the subagent widget, the statusline, the `/subagents` monitor, chat-pinned progress bars) stay anchored instead. Convention B (`ctx.ui.select`/`ctx.ui.input`) is reserved for linear one-shot flows with no standing state. Fast-path args coexist: bare command opens a board, command plus arg does a direct action. A notify-dump is never a substitute for a board. Overlay mechanics and command classification: [`docs/extensions-map.md`](./docs/extensions-map.md).

## 8. UX contract

What a reviewer checks a UI-carrying diff against.

- **Wording.** Lowercase, no terminal period. Domain-prefixed, lowercase (`atlassian:` not `Atlassian:`). Name the thing and the remedy: `"<what happened> - <what to do>"`. No jargon, codes, or blame. Active voice, present-tense receipts.
- **Notify severity.** A success receipt is one short lowercase past-tense line as `"info"`. A caught `Error`'s message surfaces verbatim as `"warning"`. A usage/validation reply is `"error"` or `"warning"`.
- **Discoverability.** Every surface renders a key legend for every key it honors. First-run and empty states explain what the surface is and what to do — never render blank. The legend belongs to the shared component, not the caller.
- **Consistency.** One legend format: `key action · key action · q/esc close` — lowercase, `·` between items, no `:`/`=` between key and verb, movement as `↑↓`, always ending in the escape hatch, which leads with the mobile-reachable `q`. One confirm/cancel idiom: `enter <verb> · q/esc <verb>`; `q`/`esc` always aborts without side effect, never a positive action. Cards, boards, and pickers come only from the shared UI kit (`core/card.ts`, `core/board.ts`, `core/picker.ts`); a local reimplementation of a kit surface is banned (L1).
- **Responsiveness.** Every component defines its own narrow behavior: which columns drop, what truncates, what stacks. Side-by-side layouts use `hstack`'s `collapseBelow` breakpoint and never assume the wide case. No fixed-width assumptions or hand-measured column math — measure through `core/tui` (`visibleWidth`/`truncateToWidth`/`sliceByColumn`), never by counting characters. Legible and non-throwing down to 20 columns. Every custom surface mounts through `tuiComponent`.
- **Input.** Keyboard operates everything; every action has a key, advertised in the legend. Per-item expansion is keyboard-focus-driven, not only a global toggle. Mouse is additive-only and never routes over the inline transcript: a full-height overlay takes the any-motion path (wheel, hover, click-select); a centered board may opt into click-only tap-select.
- **PR checklist.** Wording, legend, empty state, consistency, responsive, boundary (`tuiComponent`), input. Each box true, or marked `-` with a one-line reason.

## 9. Surgical changes

- Touch only what the task needs. No refactor, rename, or reformat of adjacent code that isn't yours to change.
- Match the surrounding style, even where you'd do it differently.
- Remove only imports and symbols your own change orphaned. Leave other dead code — mention it, don't delete it. (Commented-out code is not dead code under this rule; §3 says delete it.)
- One extension, one domain. Keep changes inside the extension you're working on unless the task is explicitly about `core`.

## 10. Commits

- Conventional Commits, present tense, scoped to one extension where possible: `feat(hashline): ...`, `fix(core): ...`, `docs: ...`.
- Commit only when asked. Never commit with `check` red. Never commit a banned §1 path.
