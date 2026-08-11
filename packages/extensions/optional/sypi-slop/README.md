# sypi-slop

Scans a repo, diff, or explicit path list for recognizable low-quality generated-code tells and reports them so the agent can fix them. The `slop` tool returns flagged locations and fix guidance. `/slop` opens the shared centered board; non-UI contexts receive a text readout. The scanner never edits project files.

The ruleset is seeded, hand-editable JSON under `~/.sypi/slop/`. Bundled
`rules/` is copied there idempotently at `session_start` and never overwrites a
hand edit. Rules load in this order: bundled, user
(`~/.sypi/slop/`), then project (`<cwd>/.sypi/slop/`). Later scopes replace
matching `id` values. A file edit can tune, override, or disable a trope with
`enabled:false`; no code change is required.

Rules use a discriminated union on `engine` (`regex` | `heuristic` | `agent`).
An `agent` rule has no `regex`. Bundled rules include 59 consolidated tropes in
`tropes.json`, authored `backend-smells.json` rules for over-commenting,
defensive noise, and needless abstraction, and `commit-tells.json` rules for
formulaic commit-message tropes. About 30 CSS/frontend tropes with
`scope:'frontend'` apply only to frontend files and repositories. A backend
TypeScript repository does not trigger them.

The scanner in `scan.ts` is pure and injectable. It maps offsets to lines with
a precomputed line-start index and bisect. It scans only code and documentation
files from the extension allowlist: `.ts/.tsx/.js/.jsx/.mjs/.cjs/.py/.go/.rs`,
`.java/.rb/.php/.sh/.css/.scss/.html/.vue/.svelte/.md/.mdx`. It skips
`node_modules`, `dist`, `build`, `*.min.*`, and non-code assets such as images,
`package.json`, other `.json` files, and binaries.

## Requirements

- SyPi extension API `>=0.3 <0.4`
- `git` on `PATH`
- npm for catalog installation

## Build

`npm run build` compiles `src/*.ts` into `runtime/` and also copies
`src/rules/*.json` into `runtime/rules/` (`bundledRulesDir()` resolves
`rules/` relative to its own compiled file, so the shipped rules must live
beside `runtime/index.js`, not only under `src/`). The copy is committed like
the compiled `.js` is - this repo commits generated extension runtime rather
than requiring a build step to run one from a checkout - and
`scripts/check-extensions-fresh.mjs` rebuilds and diffs it on every run to
catch drift.
