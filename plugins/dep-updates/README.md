# Dependency updates

The plugin shows which of a
project's dependencies are behind, how big each step is, where to read what changed and whether the audit
knows a security problem, and it upgrades one with the project's own package manager, after you approve it.

## Install

```sh
sypi --plugin install dep-updates
```

Or open `/plugins` in a session, choose **Dependency updates**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface                                             | What it does                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/deps [filter]`                                    | A panel: patch / minor / major / security counts as chips, choices for the size of the jump, the ecosystem and security only, a name filter, then the packages grouped by package manager. Each row shows `current → wanted → latest`, chips, the advisory and the changelog page, with **Ask the agent** and **Upgrade** buttons that fill the message box (nothing is sent). |
| `/vulns [filter]`                                   | The vulnerability panel: severity counts as chips, a severity floor, a name filter, then packages (worst first) with each advisory's id and aliases, summary, fixed versions, a severity chip (and the exploited one) and **Open advisory**.                                                                                                                                   |
| `vulns_check` (read-only)                           | A table of package, installed version, advisory, severity, fixed in, exploited (see below).                                                                                                                                                                                                                                                                                    |
| `/deps upgrade <package> [latest\|wanted\|version]` | Hands the upgrade to `deps.upgrade` as a run of its own (no model turn): the tool's approval prompt, limits and Jobs-tray entry apply.                                                                                                                                                                                                                                         |
| `deps.outdated`                                     | A table: package id (`ecosystem:name`), current, wanted, latest, jump, security, changelog; `ecosystem`, `filter`, `jump`, `security`, `limit` narrow it; `refresh` scans again. Notes say which tool was missing or failed.                                                                                                                                                   |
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

## Known vulnerabilities (OSV, optionally CISA KEV)

`/vulns [filter]` (also **Vulnerabilities** in the `/deps` panel) and the read-only `vulns_check` tool look the
workspace's **locked releases** up on [OSV.dev](https://osv.dev). Lockfiles at the workspace root: `package-lock.json`,
`pnpm-lock.yaml`, `yarn.lock` (classic and Berry), `Cargo.lock`, `poetry.lock`, `uv.lock`, `go.sum`. Workspace
members, links, git and path entries and editable installs are left out; a lockfile that cannot be read is a note.

- One `POST <osvUrl>querybatch` per 200 releases (each package's `next_page_token` is followed), then one
  `GET <osvUrl>vulns/<id>` per advisory, four at a time, at most `vulnDetails` of them; the rest show only their id.
  At most `vulnPackages` releases are asked about. Only ecosystem, package name and version leave the machine.
- Severity is the CVSS 3.0/3.1 base score computed from OSV's vector (`critical 9.8`); an advisory without one uses its
  database's label (GHSA `MODERATE`, ...), else `unknown` (never hidden by the severity floor). CVSS 2 and 4 vectors are not scored.
- Fixed versions are the `fixed` events OSV lists for that package; aliases (CVE, GHSA) come with the id.
- **Open advisory** sends a `url.open` effect for `https://osv.dev/vulnerability/<id>` (the host asks once per origin;
  the address is rebuilt from an id in the report, never taken from the button).
- The result is kept for the session per lockfile digest and the settings that shape it (no timer): a new lockfile,
  **Look up again** or `refresh: true` asks again. A failed lookup is not kept.
- With `kev` on (default off) the CISA known-exploited feed is read once per lookup and the CVEs on it are marked
  `exploited`. The feed is large (about 1 MB): it is read as text and only its `cveID` entries are used. If the host
  cut it at the destination's `maxResponseBytes`, the leading entries still mark and a note says later ones do not;
  raise the cap of that destination to mark them all. A feed that is not connected or fails is a note, never an error.
  Likewise a `querybatch` answer cut at the cap is an error naming the cap (lower `vulnPackages` or raise it).

Network follows the host's consented destinations: run **Connect an HTTP API** for `https://api.osv.dev/v1/` (it
creates the `GET` and `POST` entries; no token), and for `https://www.cisa.gov/sites/default/files/feeds/` when `kev`
is on. Without them nothing is sent and the panel and tool say which one to connect. `osvUrl` and `kevUrl` point at a
mirror instead (the destination must cover it). `vulns_check` returns package, installed, advisory (id and aliases),
severity, fixed in and exploited; `severity` is the lowest level listed, `filter` narrows by name.

## Consent

`deps.outdated` runs the outdated and audit commands, which contact the package registries and, for Gradle and
Maven, run the project's own build scripts and wrapper, so it asks on every call. The `/deps` panel is yours and runs
the same commands. `deps.upgrade` changes the manifest and lockfile and may run install scripts, so it is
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

Settings > Plugins tab > Package settings > Dependency updates settings; every field is optional.

| Setting                                 | Default                                                                    | Meaning                                                                                                                                                                                                  |
| --------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`                               | `true`                                                                     | Turn the tools and panel off without removing the plugin.                                                                                                                                                |
| `ecosystems`                            | all four                                                                   | Which ecosystems are looked at (`node`, `cargo`, `python`, `go`).                                                                                                                                        |
| `packageManager`                        | `auto`                                                                     | `npm`, `pnpm` or `yarn` for `package.json` projects.                                                                                                                                                     |
| `path`                                  | `[]`                                                                       | Absolute folders searched for programs first.                                                                                                                                                            |
| `ignore`                                | `[]`                                                                       | Package names (`*` patterns) never listed.                                                                                                                                                               |
| `minJump`                               | `patch`                                                                    | The smallest jump listed (`patch`, `minor`, `major`).                                                                                                                                                    |
| `directOnly`                            | `true`                                                                     | Leave out Go modules needed only indirectly.                                                                                                                                                             |
| `audit`                                 | `true`                                                                     | Run the audit next to the outdated check.                                                                                                                                                                |
| `registryLookups` / `registryLimit`     | `true` / 30                                                                | Ask crates.io when `cargo outdated` is missing, for at most this many crates.                                                                                                                            |
| `destinations`                          | `[]`                                                                       | Consented GET destinations (written by the guided setup).                                                                                                                                                |
| `timeoutSeconds` / `cacheSeconds`       | 120 / 120                                                                  | Per command; how long a scan is reused.                                                                                                                                                                  |
| `upgradeTo`                             | `latest`                                                                   | What an upgrade moves to: `latest` or `wanted`.                                                                                                                                                          |
| `waitSeconds` / `upgradeTimeoutSeconds` | 60 / 600                                                                   | How long `deps.upgrade` waits; when an upgrade is stopped.                                                                                                                                               |
| `maxRunning` / `outputBytes`            | 2 / 12000                                                                  | Upgrades at once; output kept (the end).                                                                                                                                                                 |
| `hostJobs`                              | `true`                                                                     | List upgrades in the host's Jobs tray.                                                                                                                                                                   |
| `rowsShown` / `toolRows`                | 10 / 100                                                                   | Packages per panel page (at most 12: a panel holds 128 nodes); rows `deps.outdated` returns.                                                                                                             |
| `showLinks`                             | `true`                                                                     | Show the changelog page of each package.                                                                                                                                                                 |
| `askLabel` / `upgradeLabel`             | `Ask the agent` / `Upgrade`                                                | Button labels.                                                                                                                                                                                           |
| `askPrompt` / `advisoryPrompt`          | see below                                                                  | Messages the ask buttons fill in (`{name} {current} {wanted} {latest} {ecosystem} {jump}`; the advisory one has `{name} {ecosystem} {advisory}`). A node id holds 250 bytes, so a longer message is cut. |
| `kev`                                   | `false`                                                                    | Mark CVEs on CISA's known-exploited list (one large download per lookup).                                                                                                                                |
| `vulnPackages`                          | `1500`                                                                     | Locked releases asked of OSV at most per lookup (1 to 5000).                                                                                                                                             |
| `vulnDetails`                           | `100`                                                                      | Advisories read in full (severity, fixed versions) at most per lookup (1 to 300).                                                                                                                        |
| `osvUrl` / `kevUrl`                     | `https://api.osv.dev/v1/` / CISA's feed                                    | Where OSV and the KEV feed are read; `osvUrl` ends in `/`.                                                                                                                                               |
| `vulnTones`                             | critical, high `danger`; moderate `warning`; low `info`; unknown `neutral` | Severity chip colours.                                                                                                                                                                                   |
| `jumpTones` / `securityTone`            | major `danger`, minor `warning`, patch `info` / `danger`                   | Chip colours (`neutral`, `info`, `success`, `warning`, `danger`).                                                                                                                                        |

Default `askPrompt`: `Upgrade {name} ({ecosystem}) from {current} to {latest}: read its changelog, make the {jump} upgrade, fix what breaks and run the tests.`

## Tests

Tests run from the repository root with `pnpm test --files plugins/dep-updates/test/<file>.test.ts`; see CONTRIBUTING.md.
