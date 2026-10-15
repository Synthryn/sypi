# Contributing

This checkout contains runtime and client modules plus a SyTUI-backed workspace,
not an end-user application. Candidate implementations and focused fixtures
prove only their selected boundary; do not infer release, existing-user-data,
protected-service, or full-security support from them.

## Set up and checks

Use Node.js 22.23.2 or newer. Install repository development dependencies
without running dependency lifecycle scripts:

```sh
npm ci --ignore-scripts --no-audit --no-fund
```

`npm run check` runs the root TypeScript, lint, and format checks. The root
typecheck can lack the public SyTUI SDK/JSX prerequisites used by TUI sources;
an unavailable prerequisite is not a pass or an application qualification.
`npm run check:fast -- --staged` scopes lint/format to staged files and selects
the supported test file for changed source/test pairs. Use
`npm run check:fast -- --base <revision>` instead to scope to a revision range.
If a selected case imports externally prepared compiled inputs, set
`SYPI_TEST_EXTERNAL_INPUTS` to its reviewed closure manifest; ordinary
in-repository TypeScript selections need no external-inputs manifest.
For direct `scripts/test.mjs` calls, supply the same file with
`--external-inputs <manifest>`.

For a direct worker or focused TypeScript test selection, use the maintained
runner with one or more literal `.test.ts` files:

```sh
node scripts/test.mjs \
  --files packages/runtime/src/profiles/drafts.test.ts \
  --process-scope group \
  --deadline-ms 120000
```

Add `--case "<exact fully qualified test name>"` to select one test case. The
runner rejects empty, globby, or unsupported selections, supervises one
Vitest process, and does not invoke npm lifecycle commands. Group process scope
is unavailable on Windows. External closures verify reviewed input identities,
not closure completeness. Do not substitute `npm test` or broad Vitest for a
literal selection or broaden a failed/unavailable selection into a suite run.

## Continuous integration

Pull requests and `sypi/reworkv2` pushes run the same bounded Linux checks on
Forgejo only; the GitHub source mirror has no active workflow. Manual dispatch
runs private-package and Linux native qualification after the green gate.

Forgejo needs a private read-only SyTUI bundle configured in repository
settings. Set the `SYTUI_BUNDLE_URL` repository variable to the versioned
Forgejo generic-package URL
(https://git.jarodschupp.com/api/packages/Synthryn/generic/sytui-sdk/<version>/)
or the exact GitHub release API URL
(https://api.github.com/repos/Synthryn/sytui/releases/tags/<tag>). Set
`SYTUI_BUNDLE_TOKEN` as a repository secret with read access to that bundle. Never
put credentials in the URL or repository. GitHub release asset redirects are
checked and fetched without forwarding the API token.

## Native and platform evidence

`apps/tui/src/**/*.native-test.ts` uses Node's built-in `node:test`, not the
Vitest runner. Emit only the selected TypeScript/TSX as ESM outside this
checkout against a prepared public SyTUI SDK, then run one emitted case with
Node's built-in `node --test --test-concurrency=1 --test-name-pattern` route
selecting one exact test name. Do not use Vitest's `--import node` path. See
[`tests/consumer/README.md`](tests/consumer/README.md) for the public consumer
fixture's exact route and artifact limits.

`tests/platform/` contains host- and artifact-specific synthetic probes. Use
the selected case with its prepared host and reviewed input closure; an
unavailable host or probe is not a pass. These proofs do not establish a
general OS security boundary. Headless TUI fixtures do not establish physical
terminal behavior.

`npm run hooks:install` is optional and changes this checkout's local Git hook
setting. Commit subjects use `SYPI-<number>: <imperative summary>`.
