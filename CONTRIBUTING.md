# Contributing to SyPi

By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Report vulnerabilities as
described in [SECURITY.md](SECURITY.md), not in a public issue.

## Setup

You need a supported Node.js release (see `engines` in `package.json`), pnpm, and the pinned SyTUI
archive bundle that the client depends on.

```sh
node scripts/setup.mjs --sytui-bundle /path/to/sytui-bundle
pnpm run build
```

`setup` verifies the bundle and runs `pnpm install` from the lockfile, so run it before any other
pnpm command. See [docs/development.md](docs/development.md) for details.

## Develop

```sh
pnpm check:fast            # typecheck, lint, format and affected tests for your changes
pnpm test --files <path>   # one test file; repeat --files for more
```

If `pnpm test --files` refuses a plugin test, run
`node_modules/.bin/vitest run -c vitest.base.ts plugins/<id>/test/<name>.test.ts`.

Lint has zero warnings allowed. Fix the cause where you can. A disable comment needs the `oxlint-`
prefix and a reason after `--`:

```ts
// oxlint-disable-next-line no-control-regex -- matching terminal escape bytes is the purpose
```

## Pull requests

- Open pull requests against `dev`.
- Use [Conventional Commits](https://www.conventionalcommits.org/) (`fix(runtime): ...`), with a
  subject of 72 characters or fewer. The changelog is generated from them.
- Keep a change focused, test the behavior it changes, and update the docs when users can see it.

## Building plugins

Each package in `plugins/<id>` is built on its own, outside the pnpm workspace, against the built
SyPi tarball. From the repository root:

```sh
pnpm run build
pnpm --dir plugins/<id> install --ignore-workspace --ignore-scripts --lockfile=false
pnpm --dir plugins/<id> run build
pnpm test --files plugins/<id>/test/<name>.test.ts
node scripts/catalog.mjs --package <id>
```

The last command builds the installable archive in `.cache/catalog` and checks it against its pin
in `catalog/packages.json`. A changed package no longer matches its pin; maintainers update pins.
See the [plugin SDK](docs/plugin-sdk.md) and
[plugin installation](docs/plugin-installation.md).
