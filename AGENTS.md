# AGENTS.md — jardopi repository laws

These laws bind every human and agent working in this repository. When another instruction conflicts, these win. jardopi is a personal Pi setup built as independent extensions on `@earendil-works/pi-coding-agent`; Pi APIs are framework dependencies, but third-party Pi extensions are never installed or imported. See the [extension catalog](https://jardo5.github.io/jardopi/reference/extensions/) and @docs/extensions-map.md.

## L1. Keep the repository pure

Never create agent configuration, state, sessions, memory, scratch files, or tool dotdirs here—not tracked, untracked, or temporary. This includes `.claude/`, `.claude.json`, `CLAUDE.local.md`, `.cursor/`, `.cursorrules`, `.aider*`, `.continue/`, `.windsurf/`, `.codeium/`, `.github/copilot*`, `.agent/`, `.agents/`, `.serena/`, `.crush/`, `.opencode/`, `.goose/`, `*.session.json`, `scratchpad/`, `.ai/`, and equivalents. Only this hand-directed `AGENTS.md` and its `CLAUDE.md` pointer are allowed. Ordna's gitignored `tasks/` and `.ordna/` are the sole local project-management exception. Put working files outside the repository; `.gitignore` is a backstop, not permission.

In prose, comments, JSDoc, READMEs, and docs, name only **jardopi**, or **Pi** when referring to the host. Other harness names are allowed only where load-bearing: first-party identity strings and their rationale; `jardopi-cc-seed` credential paths; `jardopi-prompt` rule filenames and paths; the isolated-harness benchmark roster; the banned-path list above and `.gitignore`; `jardopi-slop` data; and product/model names. Ordinary homographs such as a parser cursor and the permissions `copilot` posture are fine. If uncertain, stop and flag it.

## L2. Use maximally strict TypeScript

Honor every `tsconfig.json` strictness flag, including unchecked indexes, exact optionals, explicit overrides and returns, switch fallthrough, index-signature access, unused symbols, unreachable code, isolated modules, and verbatim module syntax. `any`, unjustified `@ts-ignore` or `@ts-expect-error`, and non-null assertions are banned. Narrow `unknown`, handle `undefined`, prefer type aliases and discriminated unions, and validate external/tool input with Typebox. Every exported function has an explicit return type. Throw informative `Error` subclasses; never swallow errors or leave an empty `catch`.

## L3. Comments must earn their space

Never comment out code, narrate an edit, restate the next line, or cite these laws at the call site. Comments explain only a non-obvious algorithm, workaround, protocol/security constraint, or gotcha, and must be shorter than the code they document. Keep file headers within six lines. State each fact once. Values deserve comments only when their choice is non-obvious. Use JSDoc for purpose, parameters, and returns where an exported API genuinely benefits, not reflexively and never on an individual test. Preserve licenses, justified suppressions, functional directives, shebangs, and section dividers used for navigation in files over 250 lines. Keep comment density near or below 15% except in genuinely security- or protocol-heavy modules.

## L4. Let the repository tools decide style

Lint with `oxlint --deny-warnings`; do not weaken rules inline to pass. Fix violations of explicit `any`, non-null assertions, unused values, floating promises, equality, console use, and type-import consistency. Use the project logger or `ctx.ui`, never `console`. Format with `oxfmt`; run it after Markdown edits too. Terminal UI may use Nerd Font glyphs, but never emoji, dingbats, or geometric symbols. GitHub-facing Markdown uses ASCII rather than private-use glyphs; typographic punctuation and box drawing remain legal.

## L5. Extensions are independent domains

An extension imports only Pi and `jardopi-core`, never another extension. Move logic into core only when a second extension needs it; otherwise keep it local. Use the fixed `../../jardopi/core/index.ts` import. Register at most one model-facing tool per extension, selecting behavior with an `op` parameter. Re-registering Pi built-ins under their existing names solely to restyle them is the only exception.

Extensions are TypeScript loaded by jiti, require no build, and use Typebox tool schemas. They have no runtime dependencies beyond core except `jardopi-memory`. All code is GPLv2; derivatives remain GPLv2 and implementations remain original.

## L6. Write no state into a user's repository

Session state belongs in `pi.appendEntry()`; global and cross-session state belongs under Pi's `PI_CODING_AGENT_DIR` at `jardopi/`. Never create `~/.jardopi/`. Pi-native files required by Pi's loaders—`auth.json`, `settings.json`, `themes/`, and `agents/`—are documented exceptions. The only project-local state honored is a user-created, trust-gated `.pi/jardopi/` override. jardopi must leave both user repositories and this repository free of generated state.

## L7. Give every resource one canonical home

Use `core/paths`. Store singleton configuration at `jardopi/<domain>.json`, resource collections at `jardopi/<domain>/`, and project data at `jardopi/<domain>/<basename>-<8hex sha256(abspath)>/`. Two extensions never invent competing homes for one resource kind. Store secrets in the OS keyring or atomically in a `0600` file.

Match configuration to its scope: work/personal differences are fields in `jardopi/profiles/<name>.json`; global tunables, registries, live selections, and protected data use `jardopi/<domain>.json`; only invariant behavior stays as code constants. Promote plausibly tunable constants instead of hardcoding them shut. Current shared core domains are paths, profiles, permissions, secrets, usage, OAuth, caveman style, rtk, Markdown/width rendering, and the shared UI kit.

## L8. Seed safely and load resources by precedence

Each extension self-seeds bundled, plain-text defaults on `session_start`, independently and idempotently. Write only when absent and set active selections only when unset. Retire or migrate an old seed only when its bytes still exactly match a known old version; preserve user edits. Resolve bundles relative to the extension file. Create tokens, databases, virtual environments, and other runtime artifacts lazily, never by seeding.

Load editable resources in later-wins order: bundled defaults, global `jardopi/<domain>/`, then trust-gated project `.pi/jardopi/<domain>/` (or Pi-native `.pi/agents/`). Skip malformed files and report startup diagnostics rather than failing, except safety registries such as `mysql.json`, which fail closed.

## L9. Keep global agent behavior non-optional

The system prompt always enforces terse caveman-ultra style, including for subagents. A `tool_call` hook always rewrites bash through rtk. Only an explicit `NORTK ` prefix bypasses rewriting, and every bypass is logged.

## L10. Preserve first-party subscription identity exactly

Subscription-OAuth requests must present as the provider's official first-party client, including required client IDs, versions, beta flags, and tool-name shims (`claude-code/...`, `grok-cli/...`, `kimi-code-cli/...`). Never identify those requests as jardopi. Plain API requests may use an honest user agent. These security-sensitive strings and comments explaining them are load-bearing; do not clean them up.

## L11. Persistent state opens as a board

A bare command for standing state opens a titled, centered, wide-frame board over a dimmed transcript using `mountBoard(..., { height: "centered" })`; an argument may take a direct fast path. Use `ctx.ui.select` or `ctx.ui.input` only for linear one-shot flows. Keep live streaming surfaces anchored rather than overlaid. A notification dump never substitutes for a board. Cards, boards, and pickers come only from `core/card.ts`, `core/board.ts`, and `core/picker.ts`; local replicas are banned. Follow the command classification and mechanics in @docs/extensions-map.md.

## L12. Every UI must be clear, responsive, and operable

Use lowercase, domain-prefixed wording without terminal periods. Use active voice and present-tense receipts. State what happened and the remedy as `"<what> - <action>"`; avoid jargon, codes, and blame. Success is one short past-tense `info`; caught `Error` messages surface verbatim as `warning`; usage and validation failures are `error` or `warning`.

Every surface has a useful first-run/empty state and advertises every key it accepts through the shared component. Legends use `key action · key action · q/esc close`; movement is `↑↓`, confirmation is `enter <verb> · q/esc <verb>`, and cancel never has side effects. Keyboard support is mandatory and per-item expansion follows focus. Mouse support is additive: full-height overlays may handle motion, wheel, hover, and selection; centered boards may opt into click-only selection; never route mouse events over the inline transcript.

Each component defines narrow behavior and remains legible and non-throwing at 20 columns. Use `hstack` collapse breakpoints, drop/stack/truncate deliberately, and measure only through `core/tui` helpers—not character counts or fixed-width arithmetic. Mount every custom surface through `tuiComponent`. Review every UI change for wording, legend, empty state, consistency, responsiveness, boundary, and input; explicitly mark an inapplicable item with a reason.

## L13. The green gate defines done

Run `npm run check`: typecheck, lint, format check, and tests must all pass. CI applies the same gate to pull requests and pushes to `master`.

A new extension is complete only when the gate is green, it has a one-paragraph local `README.md`, and `test.ts` uses `test/harness.ts` for a mock-loop assertion of tool/hook behavior. Anything that shells out also needs a CLI smoke test. Tests use a temporary `PI_CODING_AGENT_DIR`, never real user state. Add an extension to `package.json`'s `pi.extensions` manifest only after the gate passes. Distribution stays Pi-native with `pi install git:github.com/jardo5/jardopi` and `pi update --extensions`; chezmoi, not this repository, synchronizes user configuration.

## L14. Make surgical changes

Touch only what the task requires. Do not refactor, rename, or reformat adjacent code. Match local style. Remove only imports and symbols orphaned by your own work; mention unrelated dead code instead of deleting it. Delete commented-out code. Keep work inside one extension/domain unless the task explicitly concerns core.

## L15. Commit only deliberately

Use present-tense Conventional Commits, scoped to one extension where possible, such as `feat(hashline): ...`, `fix(core): ...`, or `docs: ...`. Commit only when asked, never with a red gate, and never include a path banned by L1.

## L16. Keep tests hermetic and deterministic

Tests never depend on real user state, credentials, the network, wall clock, randomness, locale, execution order, or residue from another test. Inject or mock those boundaries, use temporary directories, and restore every environment variable, timer, process hook, and other global changed by a test.

## L17. Justify every dependency

Add, replace, or upgrade a dependency only when the task requires it and existing platform or core APIs cannot do the job. Keep lockfile changes limited to the intended operation. Never add an install script without explicit approval.

## L18. Let repeated failures improve these laws

This list is open-ended. When a class of mistake recurs or reveals a repository-wide risk, flag it and propose a concise, testable law or a refinement to an existing one. Do not turn one-off preferences into laws, duplicate an existing constraint, or amend this file unless asked.
