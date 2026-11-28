# Dependency updates (optional)

`@sypi/dep-updates` is separately installed; core neither imports nor bundles it. It shows which of a
project's dependencies are behind, how big each step is, where to read what changed and whether the audit
knows a security problem, and it upgrades one with the project's own package manager, after you approve it.

## What it adds

| Surface                                             | What it does                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/deps [filter]`                                    | A panel: patch / minor / major / security counts as chips, choices for the size of the jump, the ecosystem and security only, a name filter, then the packages grouped by package manager. Each row shows `current → wanted → latest`, chips, the advisory and the changelog page, with **Ask the agent** and **Upgrade** buttons that fill the message box (nothing is sent). |
| `/deps upgrade <package> [latest\|wanted\|version]` | Hands the upgrade to `deps.upgrade` as a run of its own (no model turn): the tool's approval prompt, limits and Jobs-tray entry apply.                                                                                                                                                                                                                                         |
| `deps.outdated` (read-only)                         | A table: package id (`ecosystem:name`), current, wanted, latest, jump, security, changelog; `ecosystem`, `filter`, `jump`, `security`, `limit` narrow it; `refresh` scans again. Notes say which tool was missing or failed.                                                                                                                                                   |
| `deps.upgrade`                                      | Upgrades one package from the list. `to` is `latest`, `wanted` or an exact version (default: the `upgradeTo` setting). Waits up to `waitSeconds`, then keeps running as a background job.                                                                                                                                                                                      |

## Where the data comes from

Only tools installed here are used; a missing one is a note, never an error. Nothing is installed.

| Ecosystem | Detected by                                                                   | Outdated                                                                     | Advisories                                                   | Upgrade runs                                          |
| --------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------- |
| `node`    | `package.json`; npm, pnpm or yarn (setting, `packageManager` field, lockfile) | `npm outdated --json`, `pnpm outdated --format json`, `yarn outdated --json` | `npm audit --json`, `pnpm audit --json`, `yarn audit --json` | `npm install [-D] name@v`, `pnpm add`, `yarn add`     |
| `cargo`   | `Cargo.toml`                                                                  | `cargo outdated`; else crates.io (below)                                     | `cargo audit --json` when installed                          | `cargo update -p name` (wanted) or `cargo add name@v` |
| `python`  | `requirements*.txt`, `pyproject.toml`, `Pipfile`, ...                         | `pip list --outdated --format json` (or `python3 -m pip`)                    | none                                                         | `pip install name==v`                                 |
| `go`      | `go.mod`                                                                      | `go list -u -m -json all`                                                    | none                                                         | `go get name@v`                                       |

The jump is the biggest of major, minor and patch that moved between current and latest. `wanted` is what
the manifest's range allows (npm, pnpm, yarn, cargo outdated); pip and Go have no such notion.
Packages that are not installed are skipped. Python's list is the interpreter's whole environment, not just the project.

Changelog links: the repository's releases page when an installed npm package names one, a GitHub Go module's
tag, otherwise the registry page of the newest version (npm, crates.io, PyPI, pkg.go.dev). A link the tool itself
gives (yarn) wins.

### crates.io without `cargo outdated`

When `cargo outdated` is not installed the declared crates (`Cargo.toml`, versions pinned by `Cargo.lock`) are
asked of crates.io: one `GET https://crates.io/api/v1/crates/<name>` each, at most `registryLimit`, four at a time.
Network follows the host's consented destinations: run the palette action **Connect an HTTP API** for
`https://crates.io/api/v1/crates/` once (the package settings then list it under `destinations`). Without it the
note says so and nothing is sent. Only the crate name is in the request. The answer is read as text (the host cuts it
at the destination's size cap) for its newest stable version; path and git dependencies are not asked about.

## Consent

`deps.outdated` and the panel only read: they run the outdated and audit commands (which contact the package
registries themselves). `deps.upgrade` changes the manifest and lockfile and may run install scripts, so it is
not read-only: the host asks for each call until you grant it for the session, and `/deps upgrade` reaches it
the same way. The **Upgrade** button does not run anything: it puts `/deps upgrade ecosystem:name latest` in
the message box, so every upgrade goes through that approval. The package name comes from the scan and is
checked again; a version must look like one (letters, digits, `.`, `+`, `~`, `-`), so no option can be smuggled in.

## Limits worth knowing

- Commands run inside the plugin process without a shell, in the workspace, with a fixed environment (not the
  runtime's variables; `PATH` has `path`, then the usual install folders) and end when SyPi stops.
- A scan is kept for `cacheSeconds` (an upgrade, Rescan or a changed setting drops it). A scan slower than the
  panel waits (20 s) draws a note and carries on in the background; press Rescan in a moment.
- Monorepos: only the workspace root is scanned (`pnpm outdated` without `--recursive`).
- Yarn Berry has no `outdated` command: it shows as a failed tool with yarn's own message.
- An upgrade is registered with the host (`job.register`): it shows in the Jobs tray and `/jobs` with its output,
  and the tray's stop reaches it. A host that refuses the registration leaves it as before.

## Settings

Profile editor, Plugins, Review package settings; every field is optional.

| Setting                                 | Default                                                  | Meaning                                                                                                                                                                                                  |
| --------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`                               | `true`                                                   | Turn the tools and panel off without removing the plugin.                                                                                                                                                |
| `ecosystems`                            | all four                                                 | Which ecosystems are looked at (`node`, `cargo`, `python`, `go`).                                                                                                                                        |
| `packageManager`                        | `auto`                                                   | `npm`, `pnpm` or `yarn` for `package.json` projects.                                                                                                                                                     |
| `path`                                  | `[]`                                                     | Absolute folders searched for programs first.                                                                                                                                                            |
| `ignore`                                | `[]`                                                     | Package names (`*` patterns) never listed.                                                                                                                                                               |
| `minJump`                               | `patch`                                                  | The smallest jump listed (`patch`, `minor`, `major`).                                                                                                                                                    |
| `directOnly`                            | `true`                                                   | Leave out Go modules needed only indirectly.                                                                                                                                                             |
| `audit`                                 | `true`                                                   | Run the audit next to the outdated check.                                                                                                                                                                |
| `registryLookups` / `registryLimit`     | `true` / 30                                              | Ask crates.io when `cargo outdated` is missing, for at most this many crates.                                                                                                                            |
| `destinations`                          | `[]`                                                     | Consented GET destinations (written by the guided setup).                                                                                                                                                |
| `timeoutSeconds` / `cacheSeconds`       | 120 / 120                                                | Per command; how long a scan is reused.                                                                                                                                                                  |
| `upgradeTo`                             | `latest`                                                 | What an upgrade moves to: `latest` or `wanted`.                                                                                                                                                          |
| `waitSeconds` / `upgradeTimeoutSeconds` | 60 / 600                                                 | How long `deps.upgrade` waits; when an upgrade is stopped.                                                                                                                                               |
| `maxRunning` / `outputBytes`            | 2 / 12000                                                | Upgrades at once; output kept (the end).                                                                                                                                                                 |
| `hostJobs`                              | `true`                                                   | List upgrades in the host's Jobs tray.                                                                                                                                                                   |
| `rowsShown` / `toolRows`                | 10 / 100                                                 | Packages per panel page (at most 12: a panel holds 128 nodes); rows `deps.outdated` returns.                                                                                                             |
| `showLinks`                             | `true`                                                   | Show the changelog page of each package.                                                                                                                                                                 |
| `askLabel` / `upgradeLabel`             | `Ask the agent` / `Upgrade`                              | Button labels.                                                                                                                                                                                           |
| `askPrompt` / `advisoryPrompt`          | see below                                                | Messages the ask buttons fill in (`{name} {current} {wanted} {latest} {ecosystem} {jump}`; the advisory one has `{name} {ecosystem} {advisory}`). A node id holds 250 bytes, so a longer message is cut. |
| `jumpTones` / `securityTone`            | major `danger`, minor `warning`, patch `info` / `danger` | Chip colours (`neutral`, `info`, `success`, `warning`, `danger`).                                                                                                                                        |

Default `askPrompt`: `Upgrade {name} ({ecosystem}) from {current} to {latest}: read its changelog, make the {jump} upgrade, fix what breaks and run the tests.`

## Build and test

```sh
pnpm install --force && rm -f pnpm-lock.yaml && pnpm run build && pnpm run pack
TMPDIR=/private/tmp pnpm exec vitest run --config vitest.base.ts --exclude ".cache/**" plugins/dep-updates   # from the repository root
node scripts/qualify/run.mjs dep-updates
```
