# Contributing

This checkout contains the maintained protocol foundation, not a complete
application. Keep changes within the implemented source graph; do not restore
removed package trees or describe planned runtime behavior as available.

## Set up

Use Node.js 22.23.2 or newer. Install the repository's development tools without
running dependency lifecycle scripts:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run check
```

`npm run check` type-checks retained TypeScript, lints the core source graph,
and checks formatting. `npm run check:fast` checks changed core files and runs
tests only for a changed supported test/source pair. Pass `--staged` or
`--base <revision>` to scope its input. If it selects tests, provide the
prepared Vitest input closure through `SYPI_TEST_EXTERNAL_INPUTS`.

Use the maintained test runner directly for worker or focused test runs. Select
one literal `.test.ts` file, optionally one full test name, and a reviewed
external-input closure:

```sh
node scripts/test.mjs \
  --files packages/protocol/src/session-contract.test.ts \
  --process-scope group \
  --deadline-ms 120000 \
  --external-inputs /path/to/prepared-inputs.json
```

The runner rejects missing or ambiguous selections and does not invoke npm
lifecycle commands. Do not substitute `npm test` or a broad Vitest command for a
worker's literal selection.

`npm run hooks:install` is optional and updates this checkout's local Git hook
setting. The pre-commit hook checks only staged files and does not modify them.
Commit subjects use `SYPI-<number>: <imperative summary>`.

## Evidence boundaries

- `tests/consumer/` requires a separately prepared public SyTUI package and
  matching native artifact; it is not a core build or default test.
- `tests/platform/` is retained outside the default lint/test selection. A
  skipped or unavailable platform check is not a pass.
- There is no application build, startup command, installer, release workflow,
  or product security boundary in this checkout.

Record the exact command, environment, selected cases, and unavailable evidence
when reporting validation. See [README.md](README.md) for the current source
inventory.
