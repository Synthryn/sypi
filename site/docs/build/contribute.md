# Contribute to SyPi

Set up a source checkout, run the gate that decides whether a change is finished, and open a pull request against `dev`.

```bash
npm ci
npm run hooks:install # optional; configures this checkout's local Git hooks
npm run check:fast
```

Hook installation is opt-in because it changes local Git configuration. The
pre-commit hook runs bounded lint and format checks on staged files without
rewriting unstaged work; Markdown hard breaks pass. It excludes local agent
guides, and the commit-message hook requires a concise SyPi ticket subject.

Use `npm run check:fast` while iterating. It checks only changed files and runs
changed test files. Use `npm run check` before opening a pull request: it is
the whole gate, and green means done.

## What you need before you start

- Node.js 22.19.0 or newer. Every workspace package declares `"node": ">=22.19.0"`. CI runs Node 26.
- Git.
- Bun 1.3.14, only for `npm run acceptance:natives` and the binary builds. The Node gate does not need it.
- Docker and [act](https://nektosact.com), only for `npm run ci:local`.

CI also installs `fd` and `ripgrep` on the runner. Those are coverage, not prerequisites. The find and grep tools fall back to an in-process search, and the suite is green on a machine with neither binary.

## Set up the checkout

```bash
git clone https://github.com/Synthryn/sypi.git
cd sypi
npm ci
npm run build
npm start
```

`npm run build` refreshes extension runtimes and builds the workspace packages.
`npm start` only launches the last build with its core extensions loaded. Pass
arguments after `--`:

```bash
npm start -- --model provider/model
```

## What the gate checks

### The fast local check

`npm run check:fast` is intentionally narrower than the release gate. It runs
oxlint and oxfmt on changed files, then runs changed test files under the
nearest package configuration. When a source change has no changed test file,
the command says so rather than pretending that a full suite ran:

```bash
npm run check:fast
npm run check:fast -- --staged
```

Run the affected package suite explicitly when behavior coverage is needed,
then run `npm run check` before pushing.

`npm run check` runs four phases in order. Each phase must pass before the next one starts.

| Phase | Command                    | What it does                                                                          |
| ----- | -------------------------- | ------------------------------------------------------------------------------------- |
| 1     | `npm run build:packages`   | Builds each workspace package whose outputs are not provably fresh.                   |
| 2     | `npm run check:extensions` | Rebuilds every extension and fails when a committed runtime file comes out different. |
| 3     | `npm run check:static`     | Ten static checks, run in parallel.                                                   |
| 4     | `npm run check:tests`      | Three test suites, two at a time.                                                     |

Phases 1 and 2 on an unchanged tree:

```
build-packages: all packages built or fresh
extensions-fresh: 32 package(s) fresh — inputs unchanged since the last verified run — in 0.4s
```

### The ten static checks

| Script                | What it checks                                                                                                                                                              |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `typecheck`           | The root TypeScript project, `--noEmit`.                                                                                                                                    |
| `typecheck:packages`  | The workspace packages, through `tsconfig.packages.json`.                                                                                                                   |
| `lint`                | `oxlint --type-aware --deny-warnings`. A warning fails the run.                                                                                                             |
| `format:check`        | `oxfmt --check .`. It covers Markdown as well as source.                                                                                                                    |
| `boundaries`          | Extension packages import only the public API surface. It also bans direct OS keyring and credential-store access, checks the workspace globs, and warns on oversize files. |
| `commands`            | Every command and model-facing tool the tree registers matches `tooling/commands/registry.json`, and the counted surfaces stay inside their budgets.                        |
| `spec:check`          | The spec manifest against the tree, the product version, the runtime constants, and package lockstep.                                                                       |
| `profile:readers`     | Every profile field declared under `providers` in `profile.schema.json` is read somewhere in the code.                                                                      |
| `package-gate-policy` | `packages/UPSTREAM.md` and the linter and formatter configuration agree about which package roots the gate covers.                                                          |
| `color-literals`      | No hex colour, CSS colour function, or raw SGR escape in shipped source outside a theme file.                                                                               |

Each check reports its own receipt line, so a failure names itself:

```
run-parallel: boundaries ok in 1.4s
run-parallel: package-gate-policy ok in 1.6s
run-parallel: color-literals ok in 1.7s
run-parallel: commands ok in 5.2s
run-parallel: typecheck ok in 5.4s
run-parallel: spec:check ok in 6.0s
run-parallel: format:check failed (exit 1) in 6.5s
run-parallel: typecheck:packages ok in 7.6s
run-parallel: lint ok in 8.3s
run-parallel: profile:readers ok in 13.0s
run-parallel: 1 of 10 phase(s) failed: format:check
```

### The three test suites

| Script                   | What it runs                                              |
| ------------------------ | --------------------------------------------------------- |
| `test`                   | The root suite: every `**/*.test.ts` outside `packages/`. |
| `test:packages`          | Each workspace package's own suite.                       |
| `test:optional-packages` | The optional extension suites.                            |

The lane is shorter than a monorepo gate usually is. `npm run check:tests` took 4m49s on an Apple Silicon laptop with the packages already built. The three suites run two at a time, so the root suite (131.5s) and the optional-extension suite (103.4s) finish inside the packages lane (288.8s), and `test:pkg:coding-agent` is the whole critical path. Run it before you push.

## Run one test file

Root suites run through the root vitest config:

```bash
npx vitest run test/git-hooks.test.ts
```

```
 RUN  v4.1.10 /Users/dev/Projects/sypi

 Test Files  1 passed (1)
      Tests  12 passed (12)
```

A package suite runs from its own package:

```bash
npm --prefix packages/coding-agent test -- test/credentials.test.ts
```

```
 RUN  v4.1.9 /Users/dev/Projects/sypi/packages/coding-agent

 Test Files  1 passed (1)
      Tests  4 passed (4)
```

The root config sets `SYPI_OFFLINE=1` and `SYPI_CREDENTIAL_STORE=file` for every run. `SYPI_OFFLINE` keeps startup network work switched off. `SYPI_CREDENTIAL_STORE=file` keeps the health check's keyring probe off the platform store, so a suite cannot raise a password prompt through it. Nothing else reads that variable: code that calls `keyringStore()` directly still reaches the real store, so inject a store in a test instead of calling it.

Write new tests against `test/harness.ts` and a temporary state directory. Never point a test at real user state.

## Run the Linux gate before you push

CI runs the gate on Linux, and several past failures were Linux-only. Run the same job in a container instead of waiting for the runner:

```bash
npm run ci:local
```

This builds a local runner image from `scripts/local-ci-runner.Dockerfile`, then runs the `check` job from `.github/workflows/ci.yml` through act. Repository defaults live in `.actrc`.

Give the Docker virtual machine real resources. With `colima start --cpu 4 --memory 8` the full job takes about nine minutes on an Apple Silicon host.

## Rebuild an extension you changed

Extension packages commit their compiled `.js` beside the `.ts` source, and nothing else rebuilds them. After editing extension source, rebuild the package and commit the result:

```bash
npm --prefix packages/extensions/core/sypi-doctor run build
```

`npm run check:extensions` prints the exact command for the package that drifted.

## Regenerate a generated file

Several committed files are generated, and a test or gate fails when one falls out of sync with its source.

| File                                         | Command                                                                             |
| -------------------------------------------- | ----------------------------------------------------------------------------------- |
| `profile.schema.json`                        | `npm run gen:schema`                                                                |
| The derived theme files and the theme schema | `npm run gen:themes`                                                                |
| `extend/extension-api-surface.md`            | `npm run api-surface -- --markdown --out site/docs/extend/extension-api-surface.md` |

Do not hand-edit generated files. Change the source, run the command, and commit the generated output with its source.

To start a new extension package, run `npm run ext:create`.

## Write a commit message

Subject lines follow [Conventional Commits](https://www.conventionalcommits.org/). The `commit-msg` hook enforces the format:

```
commit-msg: subject line is not Conventional Commits format:
  add the thing
expected: <type>(<scope>)?: <description>, e.g. feat(hashline): add board
  types: feat fix docs style refactor perf test chore build ci revert
```

The hook also rejects a subject that carries an internal tracker id. Say what changed in your own words.

Merge, revert, `fixup!`, and `squash!` subjects pass through unchanged.

The `pre-commit` hook runs `oxlint --deny-warnings` and `oxfmt --check .` across the repository. It stays under a second; `npm run check` is the full gate.

Keep a commit focused, preferably on one extension or on core. Keep credentials, personal configuration, generated state, and benchmark results out of it.

## Open a pull request

Base the branch on `dev`. `master` is the repository default branch but receives releases only, so GitHub preselects the wrong base.

Both `dev` and `master` require a pull request, require the `green gate` check, require the branch to be up to date, and apply to administrators.

The pull request template asks you to confirm each of these:

- The pull request is based on `dev`, not `master`.
- `npm run check` is green locally.
- The change is surgical: no refactors, renames, or reformatting beyond what the task needs.
- The change is scoped to one extension or to core where possible, and commit subjects follow Conventional Commits.
- New or changed behaviour is covered by tests that use `test/harness.ts` and a temporary state directory.
- The vendored tree under `packages/` is untouched unless the task targets it, and its copyright notices are intact.
- Any code you did not write yourself is identified, with its source and licence.
- Docs are updated where user-visible behaviour changed.

Preserve the MIT attribution in `LICENSE` and `THIRD-PARTY-NOTICES`.

## Build the documentation site

The site is built by zensical from `site/`:

```bash
pip install zensical
cd site && zensical build --clean
```

The `Docs` workflow runs the same two commands and publishes `site/site` to GitHub Pages on a push to `master`.

## If the gate fails

If `format:check` fails, run `npm run format` and commit the result.

If `check:extensions` reports stale committed runtime, run the build command it prints and commit the rebuilt files.

If `typecheck:packages` dies with exit 137 under `npm run ci:local`, the Docker virtual machine ran out of memory. Give it 4 CPUs and 8 GB and run it again. It is not a test failure.

If act warns about a missing `--container-architecture` on an Apple Silicon host, ignore it. The container runs on the host architecture on purpose. Pass `--container-architecture linux/amd64` only when you need exact runner parity.

If the first `npm run ci:local` run is slow, that is the base runner image downloading, about 1.5 GB. Later runs reuse it.

## Next

- [Write an extension](write-an-extension.md): the extension API, the manifest, and what the boundary check enforces.
- [Authoring built-in providers](../reference/authoring-providers.md): adding a model provider to the host, which is not an extension API.
- [Install SyPi](../start/install.md): the source checkout as a user runs it.
