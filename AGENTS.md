# AGENTS.md — SyPi repository laws

Laws bind every human and agent working here. Another instruction conflicts — these win. SyPi is a hard fork of an upstream MIT-licensed coding-agent monorepo, vendored at 0.82.1 into `packages/` with no upstream remote, plus this project's original extensions and shared core. Upstream is credited in `LICENSE` and the third-party notice file, never described in prose (L1, L2). Laws marked PROVISIONAL depend on core-absorption decisions not made yet — they state direction, not invented precision, and get revised when that work lands. Every law states its mechanical check or says plainly that review carries it.

## L1. Credit what we inherited, own what we add

Inherited core under `packages/` stays a third party's MIT-licensed work, credited in `LICENSE`, the third-party notice file, and the built binary's attribution surface — legal condition of distribution, never removed. Never claim or imply all code here is ours. Only our extensions, additions, and modifications layered onto the fork are original work, MIT under this project's own copyright — a separate grant from the inherited one, carrying a different copyright holder, never merged or deduplicated into it. Common idioms open to any implementation — standard error-handling shapes, well-known algorithms, idiomatic public-API use — reusable without attribution; anything distinctive enough to trace to a specific source is not. Mechanical check: gate verifies attribution files exist and carry the notice verbatim. Copied code not catchable mechanically — review carries that.

## L2. Ship only names we own

Every user-facing surface names this project, the organization publishing it, nothing else in that role. User-facing surface = shipped source with its comments and JSDoc, published docs and site content, configuration keys and profile fields, command and tool names, CLI output, log lines, error text, every string a terminal renders. Withheld: harnesses this project competes with, projects read for design while building it — including the fork source, credited under its license, never described as influence. Names we own are never restricted. Dependencies are never restricted: binary we invoke, package we depend on, protocol we speak, backend we integrate with — all named plainly; software that cannot say what it runs cannot be documented.

Carve-outs are enumerated, not argued. `tooling/naming/registry.json` holds the withheld roster and the permitted roster, each entry with its category and permitted surfaces. Green gate scans in-scope surfaces against it; those two rosters are the only files exempt as data. New permitted entry needs a category from @docs/naming-carveouts.md plus a stated reason; fits no category — not a carve-out, an edit. Unshipped planning material — gitignored task tracker, working notes, commit bodies, PR text, review comments — out of scope, never scanned. Gate is a floor, not the law: catches literal names, cannot catch paraphrase; judgment still binds. This law states no withheld name, so it passes its own gate. Uncertain — stop and flag.

## L3. Keep the repository pure

Never create agent configuration, state, sessions, memory, scratch files, or tool dotdirs here — not tracked, untracked, or temporary. Hostile-path roster is enumerated as data, never in this file's prose: `.gitignore` carries it today, naming registry's hostile-path data inherits it, so this file stays clean under its own naming gate. Only hand-directed `AGENTS.md` and a local gitignored `CLAUDE.md` are allowed. Ordna's gitignored `tasks/` and `.ordna/` are the sole local project-management exception. Working files live outside the repository; `.gitignore` is a backstop, not permission. Mechanical check: gate scans the working tree against the roster.

## L4. Never require a user-supplied third-party API key

Only credentials a user ever supplies to SyPi are their model and provider credentials. No feature may require the user to obtain, configure, or paste any other third-party API key, token, or account. A feature's only path depends on one — redesign to drop the dependency, or do not ship; never gate a feature behind a key the user must supply. Baked-in, write-only telemetry or reporting endpoint this project itself owns, collecting no credential from the user, is not a user-supplied key — permitted. Not fully mechanical: gate greps key-shaped configuration fields; review catches new credential prompts.

## L5. Versions state spec sets

`major.minor` names exactly one immutable spec set; `patch` names a build of it. `spec/` holds one normative file per externally observable contract — anything whose change can break an extension author, a user's on-disk state, a script driving the CLI, or a downstream package. `spec/manifest.json` records each file's revision and hash. Release changing no spec revision = patch; compatible revision change = minor; breaking = major. Gate checks both directions against the previous release tag, plus manifest-to-version agreement and hash freshness, with an auditable editorial re-lock for typo-only edits. Publishable packages version in lockstep with exact internal pins; private packages stay unpublished at `0.0.0`. Extension API is its own two-part line, declared in the manifest, exported at runtime, coupled one way: its major or minor bump forces the product's, never the converse. Extensions declare a range checked at load; missing range refuses to load with the remedy. Migration code branches on the recorded spec set and per-artifact on-disk integers, never the product version — checkable by grepping the migrator. During `0.x`, breaking spec changes may land at a minor; `1.0.0` is the deliberate release freezing the extension API with every spec active. PROVISIONAL: initial spec-file list derives from tickets, not a built system; second pass after core absorption.

## L6. Use maximally strict TypeScript

Honor every `tsconfig.json` strictness flag: unchecked indexes, exact optionals, explicit overrides and returns, switch fallthrough, index-signature access, unused symbols, unreachable code, isolated modules, verbatim module syntax. Banned: `any`, unjustified `@ts-ignore` or `@ts-expect-error`, non-null assertions. Narrow `unknown`, handle `undefined`, prefer type aliases and discriminated unions, validate external/tool input with Typebox. Every exported function has an explicit return type. Throw informative `Error` subclasses; never swallow errors or leave an empty `catch`. Mechanical check: typechecker and linter in the gate. PROVISIONAL: inherited files under `packages/` keep upstream's compiler and lint configuration until deliberately absorbed; absorption boundary is a core-absorption decision — scope line redrawn then.

## L7. Comments must earn their space

Never comment out code, narrate an edit, restate the next line, or cite these laws at the call site. Comments explain only a non-obvious algorithm, workaround, protocol/security constraint, or gotcha — shorter than the code they document. File headers within six lines. State each fact once. Values get comments only when the choice is non-obvious. JSDoc for purpose, parameters, returns where an exported API genuinely benefits — not reflexively, never on an individual test. Preserve licenses, justified suppressions, functional directives, shebangs, and section dividers used for navigation in files over 250 lines. Comment density near or below 15% except genuinely security- or protocol-heavy modules. Mechanical check: density only; rest is review.

## L8. Let the repository tools decide style

Lint with `oxlint --deny-warnings`; never weaken rules inline to pass. Fix explicit `any`, non-null assertions, unused values, floating promises, equality, console use, type-import consistency. Use the project logger or `ctx.ui`, never `console`. Format with `oxfmt`; run after Markdown edits too. Vendored tree under `packages/` keeps its own formatter until absorbed (PROVISIONAL, same boundary as L6); never reformat it in passing. Terminal UI may use Nerd Font glyphs; never emoji, dingbats, or geometric symbols. GitHub-facing Markdown uses ASCII, not private-use glyphs; typographic punctuation and box drawing stay legal. Mechanical check: lint and format steps in the gate.

## L9. One model-facing tool per domain

PROVISIONAL — codified before measurement. Each domain registers at most one model-facing tool, behavior selected by a discriminated `op` parameter. Sole exception: re-registering an inherited built-in under its existing name solely to restyle it. Default, not verdict: stands until measured on the cheap test model; revisited if the union costs more tokens or causes more wrong-kind calls than sibling tools would. Mechanical check: gate can count registered tools per domain; revisit requires the measurement.

## L10. Domains stay independent

PROVISIONAL until core absorption lands. A domain imports the shared core, never a sibling domain. Logic moves into core only when a second domain needs it; otherwise stays local. Which former extensions become core subsystems, where package boundaries sit, how extensions load — decisions owned by the core-absorption epic and the extension-API spec. This law states dependency direction, not the module map; second pass required. Mechanical check: import-boundary lint once boundaries exist.

## L11. Write no state into a user's repository

Session state belongs in the session log; global and cross-session state under the product's own state directory. No new dotdir in the user's home beyond it. Runtime-required loader files (`auth.json`, `settings.json`, `themes/`, `agents/`) are documented exceptions. Only project-local state honored: a user-created, trust-gated project override directory. SyPi leaves user repositories and this repository free of generated state. PROVISIONAL: exact paths and precedence belong to the state-layout spec; until it exists, current paths stand and change only through it. Not mechanical; review carries it.

## L12. Give every resource one canonical home

Use `core/paths`. Singleton configuration at `<state>/<domain>.json`; resource collections at `<state>/<domain>/`; project data at `<state>/<domain>/<basename>-<8hex sha256(abspath)>/`. Two domains never invent competing homes for one resource kind. Secrets in the OS keyring or atomically in a `0600` file. Match configuration to its scope: work/personal differences are profile fields; global tunables, registries, live selections, and protected data use `<state>/<domain>.json`; only invariant behavior stays code constants. Promote plausibly tunable constants; never hardcode them shut. Not mechanical; review carries it.

## L13. Seed safely and load resources by precedence

Each domain self-seeds bundled plain-text defaults on session start, independently and idempotently. Write only when absent; set active selections only when unset. Retire or migrate an old seed only when its bytes still exactly match a known old version; preserve user edits. Resolve bundles relative to the owning module. Tokens, databases, virtual environments, and other runtime artifacts: created lazily, never by seeding. Load editable resources later-wins: bundled defaults, global state directory, trust-gated project override. Skip malformed files and report startup diagnostics rather than failing — except safety registries such as `mysql.json`, which fail closed. Mechanical check: tests assert seeding idempotence.

## L14. Marked literals are load-bearing

Some string literals and the comments beside them are wire contracts: an external service requires those exact bytes. They live in registry modules, are allowlisted as wire-literal carve-outs in the naming registry (L2), and each carries a comment marking it load-bearing. Never edit, normalize, dedupe, or "clean up" a literal or comment carrying that marker — one changed byte breaks the integration it serves. Mechanical check: conformance tests assert the exact strings.

## L15. Persistent state opens as a board

Bare command for standing state opens a titled, centered, wide-frame board over a dimmed transcript via `mountBoard(..., { height: "centered" })`; an argument may take a direct fast path. `ctx.ui.select` or `ctx.ui.input` only for linear one-shot flows. Live streaming surfaces stay anchored, never overlaid. A notification dump never substitutes for a board. Cards, boards, and pickers come only from `core/card.ts`, `core/board.ts`, and `core/picker.ts`; local replicas banned. Follow command classification and mechanics in @docs/extensions-map.md. Not mechanical; UI review carries it.

## L16. Every UI must be clear, responsive, and operable

Lowercase, domain-prefixed wording, no terminal periods. Active voice, present-tense receipts. State what happened and the remedy as `"<what> - <action>"`; no jargon, codes, or blame. Success = one short past-tense `info`; caught `Error` messages surface verbatim as `warning`; usage and validation failures are `error` or `warning`.

Every surface has a useful first-run/empty state and advertises every key it accepts through the shared component. Legends: `key action · key action · q/esc close`; movement `↑↓`; confirmation `enter <verb> · q/esc <verb>`; cancel never has side effects. Keyboard and mouse are equal first-class inputs: every surface is fully operable by either, and neither is a fallback for the other. Per-item expansion follows focus, whichever input moved it. Full-height overlays handle motion, wheel, hover, and selection; centered boards handle click selection; never route mouse events over the inline transcript. A surface that works only one way is incomplete, not simplified.

Each component defines narrow behavior, stays legible and non-throwing at 20 columns. Use `hstack` collapse breakpoints; drop/stack/truncate deliberately; measure only through `core/tui` helpers, never character counts or fixed-width arithmetic. Mount every custom surface through `tuiComponent`. Review every UI change for wording, legend, empty state, consistency, responsiveness, boundary, and input; mark an inapplicable item with a reason. Not mechanical; the review checklist carries it.

## L17. The green gate defines done

Run `npm run check`: typecheck, lint, format check, and tests all pass; naming scan (L2), attribution check (L1), and spec checks (L5) join the gate as they land. CI applies the same gate to pull requests and pushes to the default branch. New domain complete only when the gate is green, it has a one-paragraph local `README.md`, and its `test.ts` uses `test/harness.ts` for a mock-loop assertion of tool/hook behavior. Anything shelling out also needs a CLI smoke test. Tests use a temporary state directory, never real user state. Register a domain in the runtime manifest only after the gate passes.

## L18. Make surgical changes

Touch only what the task requires. No refactor, rename, or reformat of adjacent code. Match local style. Never restyle, reformat, or "clean up" inherited files under `packages/` in passing; the vendored tree changes only when a task targets it. Remove only imports and symbols orphaned by your own work; mention unrelated dead code, don't delete it. Delete commented-out code. Keep work inside one domain unless the task explicitly concerns core. Not mechanical; review carries it.

## L19. Commit only deliberately

Present-tense Conventional Commits, scoped to one domain where possible: `feat(hashline): ...`, `fix(core): ...`, `docs: ...`. Commit only when asked, never with a red gate, never a path banned by L3. Commit bodies sit outside the naming gate's scope and may name what removal rationale requires. Not mechanical; review carries it.

## L20. Keep tests hermetic and deterministic

Tests never depend on real user state, credentials, the network, wall clock, randomness, locale, execution order, or residue from another test. Inject or mock those boundaries, use temporary directories, and restore every environment variable, timer, process hook, and other global changed by a test. Mechanical check: the suite runs in CI with no credentials and no network.

## L21. Justify every dependency

Add, replace, or upgrade a dependency only when the task requires it and existing platform or core APIs cannot do the job. Lockfile changes limited to the intended operation. Never add an install script without explicit approval. A dependency added is a name permitted; removal revokes both — the naming registry's dependency carve-outs regenerate from the package manifests. Mechanical check: lockfile diff review plus that regeneration.

## L22. Let repeated failures improve these laws

List is open-ended. A class of mistake recurs or reveals a repository-wide risk — flag it, propose a concise testable law or a refinement to an existing one. Never turn one-off preferences into laws, duplicate an existing constraint, or amend this file unless asked. Not mechanical; review carries it.
