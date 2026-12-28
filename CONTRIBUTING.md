# Contributing to SyPi

Report vulnerabilities as described in [SECURITY.md](SECURITY.md), not in a public issue.

## Setup

You need a supported Node.js release (see `engines` in `package.json`) and pnpm.

```sh
node scripts/setup.mjs
pnpm run build
```

`setup` runs `pnpm install` from the lockfile and prepares the plugin typecheck dependencies. See [docs/development.md](docs/development.md) for details.

## Develop

```sh
pnpm check:fast            # typecheck, lint, format and affected tests for your changes
pnpm test --files <path>   # one test file; repeat --files for more
```

Plugin tests install built archives. After `node scripts/setup.mjs`, prepare them all with
`pnpm run prepare:plugin-tests`; run it again when SyPi or a plugin changes.

If `pnpm test --files` refuses a plugin test, run
`node_modules/.bin/vitest run -c vitest.base.ts plugins/<id>/test/<name>.test.ts`.

Lint has zero warnings allowed. Fix the cause where you can. A disable comment needs the `oxlint-`
prefix and a reason after `--`:

```ts
// oxlint-disable-next-line no-control-regex -- matching terminal escape bytes is the purpose
```

To try SyPi against a local SyTUI, build a bundle in your SyTUI checkout with
`pnpm run bundle:local <folder>` and run `node scripts/setup.mjs --sytui-bundle <folder>`; see
[development](docs/development.md).

## Pull requests

- Open pull requests against `dev`.
- Use [Conventional Commits](https://www.conventionalcommits.org/) (`fix(runtime): ...`), with a
  subject of 72 characters or fewer.
- Keep a change focused, test the behavior it changes, and update the docs when users can see it.
- Add what users will notice under `Unreleased` in [CHANGELOG.md](CHANGELOG.md).

## Building plugins

Each package in `plugins/<id>` is built on its own, outside the pnpm workspace, against the built
SyPi tarball. From the repository root:

```sh
pnpm run build
node scripts/plugin-deps.mjs <id>
pnpm --dir plugins/<id> run build
pnpm test --files plugins/<id>/test/<name>.test.ts
node scripts/catalog.mjs --package <id>
```

The last command builds the installable archive in `.cache/catalog` and checks it against its pin
in `catalog/packages.json`. A changed package no longer matches its pin; maintainers update pins.
See the [plugin SDK](docs/plugin-sdk.md) and
[plugin installation](docs/plugin-installation.md).
