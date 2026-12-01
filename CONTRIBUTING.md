# Contributing

This checkout contains runtime and client modules plus a SyTUI-backed workspace,
not an end-user application. Candidate implementations and focused fixtures
prove only their selected boundary; do not infer release, existing-user-data,
protected-service, or full-security support from them.

## Set up and checks

Use Node.js 22.23.2 or newer. Install repository development dependencies
without running dependency lifecycle scripts:

```sh
pnpm install --frozen-lockfile --ignore-scripts
```

`pnpm run check` runs the root TypeScript, lint, and format checks. The root
typecheck can lack the public SyTUI SDK/JSX prerequisites used by TUI sources;
an unavailable prerequisite is not a pass or an application qualification.
`pnpm run lint` also covers `plugins`; `plugins/tsconfig.json` resolves `sypi/sdk/*`
to `packages/plugin-sdk/src`, so a fresh checkout needs no build or plugin
install for lint.
Lint also enforces the React hooks rules in `apps/sypi/src`, `no-empty`, switch
exhaustiveness, and a 1000-line cap on `packages/*/src` and `plugins/*/src`
(`apps/sypi/src` keeps 400). Files already over the cap are pinned in
`.oxlintrc.json` just above their current size: they may shrink, never grow, and a
pin comes out when its file drops under the cap. A disable comment must name its
rule and give a reason (`// oxlint-disable-next-line rule -- reason`); an unused
disable fails lint, and `scripts/lint-disables.test.mjs` fails a disable with no reason.
`pnpm run check:fast -- --staged` scopes lint/format to staged files and runs the
tests Vitest relates to them. Use `pnpm run check:fast -- --base <revision>`
instead to scope to a revision range, and add `--plan` to print the
classification as JSON without running anything. Shared, protocol, security,
native, packaging, dependency, configuration, CI, deleted, renamed or
unclassifiable paths, and any change with no related test, are refused with
`broaderQualificationRequired`; run `pnpm run check` and the full gate instead.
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
not closure completeness. Do not substitute `pnpm test` or broad Vitest for a
literal selection or broaden a failed/unavailable selection into a suite run.
Literal files under `tests/integration/` use the shared `vitest.base.ts` lane;
unselected neighbouring files are not discovered.

Plugin management coverage lives in four topic files under
`packages/runtime/src/service/`: `plugin-management.test.ts` (installation,
review and removal), `plugin-update.test.ts` (settlement, migration and state
writers), `plugin-presentation.test.ts` (views and lifecycle publications), and
`plugin-permissions.test.ts` (grants, consent and profile admission).
Select each file separately to stay below the supervisor deadline; their shared
managed fixture is maintained in `tests/helpers/plugin-management-fixture.ts`.

The unfiltered `pnpm run test:unit` runs `plugin-update.test.ts` and
`plugin-permissions.test.ts` afterward in a separate one-worker lane. Their real
plugin processes hold expiring effect leases while replacements drain; sharing
the parallel pool can consume those leases before assertions observe the held
run. The remaining files use `SYPI_UNIT_WORKERS` workers; unset, that is the
machine's cores minus its current one-minute load average, between one and six. Client tests
(`apps/sypi`) always run under the client's own config, which keeps them off your
terminal multiplexer. Explicit arguments run once: client paths alone go to the
client config, anything else runs with `apps/**` excluded, and mixing the two is
refused.

The canonical local full run is two commands, the same two the CI `unit` job runs:

```sh
node scripts/test-unit.mjs         # every Vitest file, default test timeout 5 s
node scripts/test-unit.mjs --node  # every tracked *.test.mjs (node:test) file
```

`--node --list` prints the selection without running it. The selection is
`git ls-files '*.test.mjs'` minus the files in `nodeTestsNeedingPreparedInputs`
(`scripts/test-unit.mjs`), which need archives or manifests only a prepared job
has: `tests/consumer/build-package.test.mjs` (CI package job),
`scripts/test.test.mjs` (CI package job runs its named cases),
`tests/consumer/{missing-native-asset,private-forward-reopen}.test.mjs`
(local qualification with hash-bound archives) and the `bench/` workloads. A new
`*.test.mjs` is therefore run by default and must be listed there, with its
reason, to be left out. The suites need `node scripts/catalog.mjs` and
`pnpm --dir plugins/<id> run pack` first (the runner names what is missing), and
`tests/consumer/rust-peer.test.mjs` needs `rustc`.

CI jobs: `history` (pull request commit policy), `check` (`pnpm run check`,
test-quality lint, tier-routing and MCP `node:test` files), `unit` (the two
commands above on every run, regardless of tier), `package` (staging and master
only: literal supervised selections through `scripts/test.mjs` plus the packed
runtime closure), and `gate`, which requires all of them. Vitest never collects
`.pnpm-store/`, and the default test timeout is 5 s everywhere; a test that
needs longer sets it on the test and says why.

The MCP revision transport matrix uses Node's built-in test runner with real
local stdio and HTTP fixtures, rather than the Vitest lane. CI checks the TAP
summary for at least 22 executed passing cases, no failures or incomplete cases,
and excludes successful file loads from that count:

```sh
set -o pipefail
node --experimental-strip-types --test --test-reporter=tap --test-concurrency=1 \
  tests/integration/mcp-revisions.test.mjs |
  node scripts/ci-test-summary.mjs 22 tests/integration/mcp-revisions.test.mjs
```

Use an outer 120-second deadline for this direct runner too. Each revision and
transport asserts the exact protocol version offered in the initialize request.

Linux qualification prepares the official catalog archives and a reviewed selected-test
closure: public SDK/protocol JS/JSON, required compiler declarations, generated
optional-package modules, manifests and consumed archives. It excludes unrelated
installed application dependencies and native addons. Keep this closure within the
runner's 5000-input bound; native artifacts remain on the named direct runner route.

Runtime child-process tests import checkout `.ts` sources using
`new URL(relativePath, import.meta.url)` and Node's `--experimental-strip-types`,
as in `packages/runtime/src/main.test.ts`. FIFO originals regressions use this
route too; no separately compiled modules or module-path environment variables
are required.

The SDK framing case in `packages/plugin-sdk/src/protocol-peer.test.ts` imports
the source SDK barrel so ordinary tests work without `dist/`. It checks the
shared inert corpus without launching compilers or Python. Packed-package
resolution and type contracts are checked separately with
`tests/fixtures/sdk-consumer` against the archive from `pnpm run build`;
run its `tsconfig.json` with both NodeNext and Bundler resolution, then
`node consumer.mjs`. The separate Python corpus check is
`python3 tests/fixtures/protocol-peer/peer.py tests/fixtures/protocol-peer/control-values.json`.

`pnpm run lint:tests` fails on constant/self-comparison assertions,
production-source spelling checks, and potentially empty universal assertions.
Pass literal test paths with `pnpm run lint:tests -- path/to/example.test.ts`;
without paths it selects tracked and untracked, non-ignored `.test.ts`,
`.test.mjs`, `.native-test.ts`, and `.native-test.mjs` files using
`git ls-files -co --exclude-standard`, excluding dot directories, dependencies,
build output, and fixtures. The summary reports Oxlint's actual linted count;
incomplete input processing is a tool failure.
Findings exit zero, independently of `--deny-warnings`; parser, plugin, config,
and missing-input failures remain blocking. Required `pnpm run lint` is unchanged.
This separate lane uses Oxlint's installed JS-plugin API (currently alpha);
its parsed fixture tests guard compatibility during dependency updates.

For a genuine generated-output/compiler/serializer/text-hygiene contract or
valid empty-set invariant, place `// test-lint-allow <rule>: <specific reason>`
immediately before the flagged assertion/loop. Rule names are
`constant-assertion`, `source-spelling`, and `vacuous-universal`. Non-source
artifacts (`.json`, `.md`) and `dist`/`generated`/`fixtures` output are not
source-spelling findings. Relative paths and `new URL(..., import.meta.url)`
are resolved against the test directory. Templates with source-root segments
and literal `join`/`resolve` segments are recognized. For joined paths, unknown
roots such as `join(tmpDir, ...)` are exempt; supported roots are uninitialized
`root`, `repoRoot`, `repositoryRoot`, `projectRoot`, `process.cwd()`, and resolvable
literal initializers. `__dirname`, `dirname(fileURLToPath(import.meta.url))`, and
`fileURLToPath(new URL("./a.ts", import.meta.url))` resolve against the test file.
`mkdtemp`/`mkdtempSync`/`tmpdir`-derived roots are treated as non-repository paths.
These syntactic review prompts are not proof: aliases/dynamic paths, mutable
tables, and indirect helper preconditions can be missed or misclassified.
Non-empty literal tables (including TypeScript assertions) without spreads
and `Array.from({length: N})` with literal positive N are accepted as non-empty.
Equality against a literal object with at least one explicit property also
establishes non-empty `Object.values`/`Object.keys`/`Object.entries` observations.
Add truth-asserting helper names to each rule's `assertionFunctionNames` in
`scripts/test-lint/config.json`: the first argument is treated as asserted truth,
like `assert.ok`, in all three rules. For example, `verify(true)` is constant
and `verify(xs.every(f))` is universal; a helper taking a message or an expected
failure is not suitable. Helpers guaranteeing their first argument's non-empty
observations belong in `vacuous-universal`'s `nonEmptyAssertionFunctionNames`.
Do not add fake expectations or weaken tests to silence findings.
The root required lint's explicit path list intentionally stays unchanged;
checker maintenance uses
`node node_modules/oxlint/bin/oxlint --type-aware --deny-warnings scripts/test-lint`
and the checker fixture test step in CI.

The supervisor gives its child a private canonical `tmp` subdirectory, separate
from its control files, through `TMPDIR`, `TMP`, and `TEMP`. It uses the canonical
system temp directory when the resulting child path is at most 40 bytes,
otherwise canonical `/tmp`, leaving room for Unix sockets. An unavailable short
temp root fails with the path and writable-directory guidance. The entire root
is removed during bounded teardown on success or failure; `selected-test: temp-root`
records its path and removal. Teardown failures are reported alongside any
primary failure, not in place of it.
Tests need not set `TMPDIR=/tmp` or canonicalize the supervisor-provided root.
This does not shorten arbitrary socket names or change unsupervised runners.

### Supervisor self-tests

`scripts/test.test.mjs` uses Node's built-in runner. Its product-setup cases
require `SYPI_SUPERVISOR_TEST_EXTERNAL_INPUTS`, not just the ordinary runner's
`SYPI_TEST_EXTERNAL_INPUTS`. For the exact isolation case that CI runs, prepare
the installed, lockfile-pinned Vitest test API identity:

```sh
node --input-type=module - <<'NODE'
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
const id = realpathSync("node_modules/vitest/dist/index.js");
writeFileSync("/tmp/sypi-vitest-inputs.json", JSON.stringify([
  { id, sha256: createHash("sha256").update(readFileSync(id)).digest("hex") },
]));
NODE
SYPI_SUPERVISOR_TEST_EXTERNAL_INPUTS=/tmp/sypi-vitest-inputs.json \
  node --test --test-concurrency=1 \
  --test-name-pattern='^runs only the literal selected file and case; lifecycle code stays out$' \
  scripts/test.test.mjs
```

Use an outer 120-second deadline for self-test commands. CI prepares that
manifest in `RUNNER_TEMP`, after preparing the private SDK and installing
dependencies, and runs the literal case above plus
`selected runner supplies a canonical short private temp root and removes it on success and failure`,
which needs no reviewed external inputs—not the entire self-test file.
Other selected product cases may require additional reviewed external inputs
in the manifest.

The named native-tool self-tests additionally require prepared Node **22.23.2**
and both `SYPI_SUPERVISOR_TEST_NATIVE_TOOL_JS_INPUTS` and
`SYPI_SUPERVISOR_TEST_NATIVE_TOOL_INPUTS`. Each is a reviewed JSON array of
`{ "id": "<absolute canonical file path>", "sha256": "<lowercase SHA-256>" }`.
The first must cover the complete external JS/package input closure of the
prepared Vitest tool; the second lists its exact prepared `.node` addons.
These are separate from the product-setup manifest. Hash the actual prepared
files after reviewing their closure; do not infer admission from a failed
load or install/build missing artifacts inside the test command. The named
route checks startup loads, forks, threads, and frozen identities; the
ordinary CI isolation manifest alone cannot qualify these cases. Missing
preparation is a failed prerequisite, not a skip or consolidation regression.

## Continuous integration

Pull requests and `sypi/reworkv2` pushes run the same bounded Linux checks on
Forgejo only; the GitHub source mirror has no active workflow. Manual dispatch
runs private-package qualification after the green gate.

Forgejo needs a private read-only SyTUI bundle configured in repository
settings. The bundle is the single-package SyTUI build named by `PINS` in
`scripts/setup.mjs` (one `sytui` archive). Set the `SYTUI_BUNDLE_URL` repository variable to the versioned
Forgejo generic-package URL
(https://git.jarodschupp.com/api/packages/Synthryn/generic/sytui-sdk/<version>/)
or the exact GitHub release API URL
(https://api.github.com/repos/Synthryn/sytui/releases/tags/<tag>). Set
`SYTUI_BUNDLE_TOKEN` as a repository secret with read access to that bundle. Never
put credentials in the URL or repository. GitHub release asset redirects are
checked and fetched without forwarding the API token.

The root `package.json` is the only place that declares the client's dependencies
(`react`, `smol-toml`, `sytui`, `@types/react`); `apps/sypi` resolves them from the
workspace root. `react-reconciler` has no importer in this repository: it is a runtime
dependency of the pinned `sytui` archive, kept as a direct bundled dependency so the
packed artifact carries it at the top of `node_modules` (`tests/consumer/build-package.test.mjs`
asserts this).

## Native and platform evidence

`*.native-test.mjs` files (for example `tests/consumer/stopped-context.native-test.mjs`)
use Node's built-in `node:test`, not the Vitest runner. Run one with
`node --test --test-concurrency=1 --test-name-pattern <exact name> <file>` after
`pnpm run build`; do not use Vitest's `--import node` path. The client's own tests
(`apps/sypi`, mounted with SyTUI's public testing API) run with
`pnpm --filter sypi-app run test`.

`pnpm run test:unit` (`scripts/test-unit.mjs`) runs every Vitest file once on the
local machine. It sets `TMPDIR` to the canonical `/tmp` (macOS `/private/tmp`):
private runtime sockets must fit the 103-byte path limit, which the per-user
`/var/folders/...` default exceeds, and the private store refuses symlinked
ancestors. It stops with the build command if an official catalog archive is
missing: install each plugin's dependencies (`pnpm --dir plugins/<id> install
--ignore-workspace --ignore-scripts --lockfile=false`) after `pnpm run build`, then run `node scripts/catalog.mjs`, then
`pnpm --dir plugins/<id> run pack` for each plugin (the plugin tests install the
package-local `plugins/<id>/sypi-<id>-<version>.tgz`; both archive sets are gitignored).
The archives bundle the plugin SDK, so a change under `packages/plugin-sdk` or
`packages/protocol` also needs `node scripts/catalog.mjs --update` and the
resulting `catalog/packages.json` pins in the same change.

`tests/platform/` contains host- and artifact-specific synthetic probes. Use
the selected case with its prepared host and reviewed input closure; an
unavailable host or probe is not a pass. These proofs do not establish a
general OS security boundary. Headless TUI fixtures do not establish physical
terminal behavior.

`pnpm run hooks:install` is optional and changes this checkout's local Git hook
setting. Commit subjects use `SYPI-<number>: <imperative summary>`.
