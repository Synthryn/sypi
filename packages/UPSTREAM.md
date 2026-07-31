# Upstream baseline

Vendored from `@earendil-works/pi-coding-agent` (Pi) monorepo, version 0.82.1.

- Source repository: `earendil-works/pi`

- Upstream commit: `027a5847901b5dde30270abaa1041046cd2b4b55`
- Upstream commit date: 2026-07-28 18:51:44 +0200
- Upstream commit subject: feat(ai): add per-request fetch injection
- Excluded on copy: `node_modules/`, `dist/`, `.git/`, and any lockfiles (`package-lock.json`, `*.lock`, `bun.lockb`, `pnpm-lock.yaml`, `yarn.lock`)

This is a mechanical vendor copy, not a merge. No upstream git remote is configured in this repository. Use the commit SHA above as the baseline for future changelog diffing against upstream releases.

## Pruned after vendoring

The tree is no longer byte-identical to upstream 0.82.1. Diffing against a future upstream release will report these paths as deletions; that is expected, not drift.

- `evals/` — unshipped, network- and provider-dependent behavioral evals.
- `coding-agent/npm-shrinkwrap.json` — generated lockfile; its generator was never vendored.
- `coding-agent/scripts/` — one-shot session-format migration shell script, unreferenced.
- `coding-agent/docs/docs.json` — upstream published-docs-site navigation manifest.
- `{agent,ai,tui,server,storage/sqlite-node}/CHANGELOG.md` — upstream release history not read at runtime. `coding-agent/CHANGELOG.md` is kept because `getChangelogPath()` reads it.
- `coding-agent/examples/extensions/{doom-overlay/,snake.ts,space-invaders.ts,tic-tac-toe.ts}` and `coding-agent/docs/images/doom-extension.png` — game examples; `examples/` is copied into `dist/` and the compiled binary.

Their referencing rows in `coding-agent/README.md`, `coding-agent/docs/{extensions,tui}.md`, `coding-agent/examples/extensions/README.md`, `ai/README.md`, and the `files`/`scripts` entries in the affected `package.json` files were updated in the same pass.

## Monorepo wiring and tooling exclusions

Root `package.json` workspaces now resolve this tree (`packages/*`, `packages/storage/*`, and the five example-extension workspaces upstream also lists). Root `tsconfig.base.json` and `vitest.base.ts` were recreated from upstream (they were never vendored because they live at upstream's repo root) with package names adapted to `@synthryn/sypi-*`; `tsconfig.packages.json` is the aggregate no-emit typecheck for this tree (`npm run typecheck:packages`).

This tree is deliberately excluded from the repository gate, per file, until follow-up tickets adopt it progressively:

- `.oxlintrc.json` `ignorePatterns` excludes `packages` — upstream lints with a different toolchain; ~2600 findings are style drift, not defects.
- `.oxfmtrc.json` `ignorePatterns` excludes `packages` — upstream formats with tabs via its own formatter; reformatting 127k lines would destroy diffability against upstream.
- Root `vitest.config.ts` excludes `packages/**` — package suites run only under their own per-package vitest configs.
- `npm run typecheck:packages` runs as part of `npm run check` and passes cleanly. It previously reported 722 errors from one root cause: upstream gitignores the generated model-data JSON under `ai/src/providers/data/`, so the vendor copy omitted it, and `providers/data-json.d.ts` types absent JSON as `unknown` — collapsing every generated model-id union to `never`.

## Vendored model data

`ai/src/providers/data/` was hydrated with `npm --prefix packages/ai run hydrate-model-data` and is committed here, unlike upstream, which gitignores it and rehydrates during CI builds. Hydration needs live provider APIs (models.dev, OpenRouter, Vercel AI Gateway, NVIDIA), so vendoring the artifact is what keeps `typecheck:packages`, and any fresh clone, reproducible offline. `npm --prefix packages/ai run check:model-data` validates the manifest, and `build:offline` runs it as part of the gate.

Because upstream never commits this data, there is no upstream byte sequence to match: each upstream build generates its own from whatever the provider APIs served that day. The committed files are a snapshot of one such generation, taken from this tree at 2026-07-28T21:20:48Z. Refresh them only through `node scripts/model-data.ts --refresh`, which is network-bearing, never invoked by the gate, and reports which model ids the refresh added, dropped, or repriced. Run the same script with no arguments for an offline age report.

Refresh via the `--data-only` hydration, never the package's own `build` or `generate-models`. A full generation also rewrites `ai/src/models.generated.ts` and the 37 `ai/src/providers/*.models.ts` shards, which are upstream's tracked files rather than generated-and-ignored ones.

That rule is enforced rather than trusted, because documentation twice failed to stop it — once before this tree was first committed, and once during an unrelated binary rename, where `coding-agent`'s `build:binary` reached `ai`'s `build` two hops down and regenerated everything it could fetch. Two changes close it. `ai`'s `build` no longer generates; it is `build:offline`, so no build, publish, or gate path reaches the generator at all. And `generate-models.ts` refuses, at argument parsing and before its first fetch, to write into the tree unless `--allow-refresh` is passed. Only `hydrate-model-data` passes it, and only `node scripts/model-data.ts --refresh` invokes that. A build with a live network now exits non-zero rather than rewriting a committed byte. `test/model-data.test.ts` expands every workspace script across `npm run` hops and fails if any build-, check-, test-, or publish-named script can reach the generator.

One further fix was needed in `ai/test/openai-responses-compat.test.ts`: upstream pins `@types/node` 24.12.4, but this repository runs Node 26 with `@types/node` 26, where undici's `HeaderRecord` makes every header value optional. The test's local `CapturedHeaders` alias now derives from `RequestInit["headers"]` and handles the `undefined` value rather than restating a narrower shape.
