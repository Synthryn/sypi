# Licenses (optional)

`@sypi/licenses` is separately installed; core neither imports nor bundles it. It answers "what licenses are in
my dependencies, and does any of them break our policy?" without leaving the chat. It reads what is **already
installed** on this machine, offline: nothing is downloaded, no registry is asked. Reading is the only thing the
tool does; a file is written only when you press an export button and approve the diff.

## What it adds

| Surface                               | What it does                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/licenses [filter]`                  | A panel: badges with the counts (packages, denied, copyleft, unknown, per ecosystem), a table of how many packages use each license, ecosystem / verdict / license filters, the packages that match (offenders first), a button per row that shows its detail, and **Write a file** buttons. `/licenses npm all gpl` filters by ecosystem, verdict and name. |
| `/licenses export notices\|csv\|json` | Writes the same files as the panel's buttons.                                                                                                                                                                                                                                                                                                                |
| `licenses.report` (read-only)         | The same inventory for the model: `ecosystem`, `status`, `license`, `query`, `direct`, `limit`, `rescan`. Returns counts per license and the packages that match, worst first, each with the reason it was flagged.                                                                                                                                          |

A row's detail shows the license, why it was flagged, where the package sits, **Open license file**, **Ask the agent
about this** (puts a question in the message box) and **Copy name**.

## Where licenses come from

| Ecosystem | Packages read                                                                                                                     | License read from                                                                                          |
| --------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `npm`     | every `node_modules` below the workspace (npm, pnpm store and yarn layouts, nested modules; linked workspace members are skipped) | `package.json` `license` (text or `{type}`) or the old `licenses` list, else the LICENSE file's text       |
| `python`  | every `site-packages` / `dist-packages` below the workspace (virtual environments)                                                | `License-Expression`, `License ::` classifiers, `License`, else the license file in the `dist-info` folder |
| `cargo`   | the crates of the workspace's `Cargo.lock` that are in the cargo registry (`$CARGO_HOME`) or `./vendor`                           | `license` of the crate's `Cargo.toml`, else `license-file` or a LICENSE file                               |
| `go`      | the modules of the workspace's `go.sum` that are in `./vendor` or the Go module cache (`$GOMODCACHE`)                             | the module's LICENSE file text (Go has no license field)                                                   |

Names are normalized to [SPDX](https://spdx.org/licenses/): `GPL-3.0` is `GPL-3.0-only`, `MIT/Apache-2.0` is
`MIT OR Apache-2.0`, `Apache Software License` is `Apache-2.0`. A license that is only a name the plugin does not
know (`Custom Corp License`, `UNLICENSED`) stays as written and counts as **unknown** until you allow it by that
name. When the metadata names nothing, the text of the LICENSE file is recognized (MIT, Apache, BSD, ISC, GPL
family, MPL, EPL, Unlicense, CC0 and others); the panel says "read from its license file".

Crates and modules that are in the lock file but were never downloaded cannot be read: they are not listed, and
a note says how many (`cargo fetch`, `go mod download`).

## The policy

Every package gets a verdict:

| Verdict    | Meaning                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------ |
| `ok`       | Fine.                                                                                                        |
| `copyleft` | The license matches `copyleftLicenses` and `copyleftAction` is `warn` (the default).                         |
| `unknown`  | No license found or not recognized, and `unknownAction` is `warn` (the default).                             |
| `denied`   | On the `deny` list, not on a non-empty `allow` list, or a copyleft / unknown license whose action is `deny`. |

Order: `exceptions` first (the package is exempt), then `deny`, then `allow`, then unknown, then copyleft. In an
expression `A OR B` the best alternative counts (you may choose it); `A AND B` needs both, so the worst counts.
A `WITH exception` is judged as its base license. `allow`, `deny`, `exceptions` and `copyleftLicenses` take
case-insensitive patterns where `*` stands for any text: `GPL-*`, `@types/*`, `left-pad@1.3.0`.

## Exports

Each export is written through the host's `workspace.write` and **you approve every change as a diff**:

| File                     | Content                                                                                                               |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `THIRD_PARTY_NOTICES.md` | Packages grouped by license with their copyright lines, and each distinct license text once.                          |
| `licenses.csv`           | One row per package: name, version, ecosystem, license, declared text, verdict, direct, reason.                       |
| `licenses.json`          | An SBOM-like inventory: one component per package with a package URL (`pkg:npm/%40scope/name@1.0.0`) and its verdict. |

The host takes about 24 KiB of text per write, so a long file is written in several approved changes: the first
creates (or replaces) the file, each next one replaces a `<<licenses:more>>` line the previous one left. If you
deny one, the panel says how many were written and the file ends with that line. At most `exportParts` writes are
made; anything that did not fit is counted in the panel and in the file (`omitted` in the JSON).

## Settings

Profile editor, Plugins, Review package settings; every field is optional.

| Setting                                                | Default                                                 | Meaning                                                                                         |
| ------------------------------------------------------ | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `enabled`                                              | `true`                                                  | Turn the tool and the panel off without removing the plugin.                                    |
| `allow` / `deny` / `exceptions`                        | `[]`                                                    | The policy lists above (up to 128 / 128 / 256 patterns).                                        |
| `copyleftLicenses`                                     | `GPL-* AGPL-* LGPL-* MPL-* EPL-* ...`                   | Patterns that count as copyleft.                                                                |
| `copyleftAction` / `unknownAction`                     | `warn` / `warn`                                         | `warn`, `deny` or `allow`.                                                                      |
| `ecosystems`                                           | `npm python cargo go`                                   | What to read.                                                                                   |
| `excludeFolders` / `maxDepth`                          | `.git dist build target .cache` / `5`                   | Folder names a scan never enters; how deep it looks for `node_modules` and `site-packages`.     |
| `maxPackages` / `timeoutSeconds` / `cacheSeconds`      | `5000` / `30` / `60`                                    | Bounds of one scan, and how long a finished scan is reused (`0`: every call rescans).           |
| `cargoHome` / `goModCache`                             | empty                                                   | Absolute folders; empty means `$CARGO_HOME` (`~/.cargo`) and `$GOMODCACHE` (`$GOPATH/pkg/mod`). |
| `limit` / `outputBytes`                                | `50` / `24000`                                          | Rows and bytes of a tool result.                                                                |
| `panelRows` / `licenseRows`                            | `15` / `10`                                             | Rows of the packages table and of the licenses table (and license buttons).                     |
| `noticesFile` / `csvFile` / `jsonFile`                 | `THIRD_PARTY_NOTICES.md` `licenses.csv` `licenses.json` | Export files, relative to the workspace.                                                        |
| `noticesTexts` / `noticeTextBytes`                     | `true` / `3000`                                         | Whether the notices file carries license texts, and how many bytes of each.                     |
| `exportPartBytes` / `exportParts`                      | `20000` / `6`                                           | Bytes of one approved write; writes one export may take.                                        |
| `okGlyph` `copyleftGlyph` `unknownGlyph` `deniedGlyph` | `● ▲ ? ✕`                                               | The glyph before a verdict in the tables.                                                       |
| `askTemplate`                                          | `Replace {name}@{version} ({license}) ...`              | The message the ask button inserts; `{name} {version} {license} {why}` are replaced.            |

To keep the panel beside the conversation, name `licenses` under _Plugins > Panels docked in a sidebar_
(`pluginViews.dockedPanels`) in the client settings.

## Limits

- Only installed packages are read. A project that has not run `npm install`, `pip install`, `cargo fetch` or
  `go mod download` shows nothing for that ecosystem.
- Only the workspace's own `Cargo.lock` and `go.sum` (not nested ones) are read; `node_modules` and `site-packages`
  are found up to `maxDepth` levels down.
- A license field is the package's claim; the plugin does not verify it against the code. Recognizing a text by its
  characteristic sentences is a best effort: check anything that matters before shipping.
