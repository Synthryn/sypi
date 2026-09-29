# Contributing

A change is ready when `npm run check` is green and the change is focused on
one domain.

## Set up a checkout

You need Node.js 22.19.0 or later.

```bash
npm ci
npm run hooks:install
npm run check:fast
```

Hook installation is opt-in because it changes this checkout's local Git
configuration. `npm start` only launches the last built CLI; run `npm run
build` explicitly after a clean checkout or source change.

`npm run check:fast` is the short iteration loop: changed-file lint and format,
plus changed tests. It deliberately does not claim full typecheck or suite
coverage. `npm run check` builds the packages, then runs the whole gate:
typecheck, lint, format check, import-boundary check, command-budget check,
spec check, and the test suites. GitHub Actions runs the same full gate. The [full contributor
guide](https://synthryn.com/sypi/build/contribute/) has the phase breakdown and
single-suite commands.

## Send a change

Work on a feature or fix branch and open a pull request into `dev`; `dev` is
where work lands first. A green PR merges to `dev`, and releases flow
`dev` → `master`. `master` is production — releases come from master, and
nothing is committed there directly. One release is one version bump and one
workflow dispatch; see [README.md](README.md) for the exact steps.

## Run the CI gate on Linux before you push

Run the CI `check` job in a Linux container instead of pushing and waiting for
the result:

```bash
npm run ci:local
```

The full [contributor guide](https://synthryn.com/sypi/build/contribute/)
covers Docker and [act](https://nektosact.com) setup, architecture choices,
resource requirements, and failure modes. Repo-level defaults live in
[.actrc](.actrc), and the command builds
[scripts/local-ci-runner.Dockerfile](scripts/local-ci-runner.Dockerfile).

## What a change must satisfy

- Keep the change focused. Do not reformat, rename, or refactor code the change
  does not target.
- Add deterministic tests for changed behavior. A test must not touch real
  state, credentials, the network, or the clock.
- Keep credentials, personal configuration, generated state, and benchmark
  results out of commits.
- Put required behavior in the package that owns it. An optional package
  imports the documented public SDK only. It must not reach into
  repository-root internals or into a sibling optional package.
- Preserve the MIT attribution in [LICENSE](LICENSE) and
  [THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES).

`npm run check` enforces the import boundary and the attribution check. A human
reviewer judges focus and test quality.

## Next

- [Full contributor guide](https://synthryn.com/sypi/build/contribute/) — the
  detailed checkout, gate, test, CI, and pull-request workflow.
- [Design principles](site/docs/about/philosophy.md) — the values behind the
  product and its boundaries.
- [spec/README.md](spec/README.md) — what counts as a contract, and how to
  change one.
- [Command and tool design](site/docs/build/command-bar.md) — the bar a new command or tool
  must clear.
- [Extension architecture](site/docs/build/extension-architecture.md) — the
  package tiers, catalog, and install chain.
