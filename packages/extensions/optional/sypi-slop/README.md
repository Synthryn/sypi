# sypi-slop

Scans a repo, diff, or explicit path list for recognizable low-quality generated-code tells and reports contextual evidence so the agent can review and fix them. The `slop` tool groups repeated matches per file and rule, assigns high or medium confidence, and returns a cwd-relative path, occurrence count, evidence, up to three exact source samples, and fix guidance. `/slop` opens the shared centered board; non-UI contexts receive a text readout. The scanner never edits project files.

Detection is deliberately precision-first. Type-dependent smells are inspection guidance rather than regex verdicts. Generic frontend patterns require a second independent frontend signal in the same file, density rules enforce their stated thresholds, generated output and test fixtures are skipped, and a frontend dependency does not make every TypeScript file a UI surface. Pass `judgment:true` to the agent-facing tool when semantic model review is wanted in addition to machine findings.

Rules compile once per scan and are reused across every file. The scanner prefers editable TypeScript over a tracked JavaScript twin, skips files over 500,000 characters, and stops admitting files after a 25,000,000-character aggregate budget. The report states every limit-induced omission instead of pretending the scan was complete. Agent tool calls may raise `maxFileChars` (up to 5,000,000) or `maxTotalChars` (up to 100,000,000); narrower `paths` or `diff:true` remain the faster choice.

The board dispatches selected candidates to the current session or a background subagent. Its task asks the agent to inspect context, preserve legitimate product-specific choices, make the smallest justified edit, rescan the affected paths, and report skipped false positives separately. Detection remains report-only.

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
a precomputed line-start index and bisect. It scans code, documentation, and
text-based frontend assets from an allowlist, including Astro, Less, Sass, and
SVG. It skips generated/build/vendor trees and headers, minified or generated
filenames, changelogs, test-fixture presentation copy, data files, binaries,
and non-source assets.

## Requirements

- SyPi extension API `>=0.5 <0.6`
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
