# sypi-slop

Scans a repo, diff, or explicit path list for recognizable low-quality generated-code tells and reports them so the agent can fix them. The `slop` tool returns flagged locations and fix guidance. `/slop` opens the shared centered board; non-UI contexts receive a text readout. The scanner never edits project files.

The ruleset is **seeded, hand-editable JSON** under `~/.sypi/slop/` (bundled `rules/` copied out idempotently on `session_start`, never clobbering a hand-edit). Rules load in three scopes — bundled → user (`~/.sypi/slop/`) → project (`<cwd>/.sypi/slop/`) — later winning on `id`, so you tune, override, or `enabled:false`-disable a trope with a file edit, no code change. Rules are a discriminated union on `engine` (`regex` | `heuristic` | `agent`; an `agent` rule carries no `regex`). Bundled rules: the 59 consolidated tropes (`tropes.json`), plus authored `backend-smells.json` (over-commenting, defensive noise, needless abstraction) and `commit-tells.json` (formulaic commit-message tropes). The ~30 CSS/frontend tropes (`scope:'frontend'`) fire only on frontend files/repos, so a backend TS repo trips none of them. The scanner (`scan.ts`) is pure and injectable — offset→line via a precomputed line-start index + bisect — scans only code + docs files (an extension allowlist: `.ts/.tsx/.js/.jsx/.mjs/.cjs/.py/.go/.rs/.java/.rb/.php/.sh/.css/.scss/.html/.vue/.svelte/.md/.mdx`) and skips `node_modules`/`dist`/`build`/`*.min.*` plus non-code assets (images, `package.json` and other `.json`, binaries).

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
