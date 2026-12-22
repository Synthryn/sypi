# Security scan

Scans the workspace locally and offline. Nothing is downloaded and nothing leaves the machine.

- **Tool** `security.scan` (read-only consent): findings ordered by severity, each a snippet at its own line with the rule and a suggested fix. Optional `path` (a folder or file inside the workspace) and `categories` (`secrets`, `code`).
- **Tool** `security.validate` (read-only consent; optional `scan` id, default `latest`): rechecks a stored scan's findings against the current files, each with its own rule at its own file. Every finding becomes `still-present`, `moved` (the rule now matches at another line; the stored line is updated), `fixed` (the rule no longer matches in the file) `file-gone`, or `unchecked` (the file is now a symlink, not a regular file or over the size limit, so it was not rechecked and nothing is claimed about it). The statuses are saved into the stored scan, shown in its summary and in `/findings/<fid>`; the scan's original counts are kept. The rules and limits are the ones the scan used.
- **`/security`**: scans the workspace and shows a panel grouped by severity, then by finding, with a Scan again button.
- **Address kind** `@security-scan` (read-only tool `address`): every `/security` run and `security.scan` call is kept in the package's state folder (the newest 20 scans, up to 5000 findings each; the folder is outside the workspace). `@security-scan/scans` lists them, `/scans/<id>` (or `/scans/latest`) is one scan's summary, `/scans/<id>/findings[?severity=&category=&limit=]` and `/findings/<fid>` read the findings, `/scans/<id>/coverage` says which files, rules and limits applied and what is not covered, `/scans/<id>/report` is a Markdown report and `/scans/<id>/sarif` is SARIF 2.1.0. Snippets are masked as in the card.

## Install

```sh
sypi --plugin install security-scan
```

Or open `/plugins` in a session, choose **Security scan**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it finds

- **Secrets**: the key shapes SyPi already redacts from transcripts (cloud, Git host, chat, payment and AI-provider keys, `.env` style assignments), private key blocks, passwords inside URLs, hard-coded password literals, and quoted strings that look random (`entropyScan`, `entropyThreshold`). The matched secret is masked in every snippet, so a leaked value is never copied into the conversation.
- **Risky code** per language: `eval`/`exec`, shell commands built from strings, disabled TLS verification, SQL built by concatenation or formatting (JavaScript/TypeScript, Python, Go, Ruby, PHP, Java/Kotlin, shell). Comment-only lines are skipped.
- **Dependencies**: not checked here. Known-vulnerable packages are the [dep-updates](../dep-updates/README.md) plugin's job: `/vulns` (and its read-only `vulns_check` tool) looks up the locked dependencies in OSV.

## Package settings

Settings > Plugins tab > Package settings > Security scan settings. `ignore` (a list) and `entropyThreshold` (fractional) are not supported by the settings form: set them in `<state>/security-scan.json` (the package settings file). The other fields are in the form.

| Setting            | Meaning                                                                                                                                                             | Default                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `ignore`           | Paths never scanned. No `/`: a file or folder name anywhere (`node_modules`, `*.min.js`); with `/`: from the workspace root (`docs/**`). Replaces the default list. | `.git`, `node_modules`, `dist`, `build`, `coverage`, `.cache`, `.sypi`, `*.min.js`, `*.map` |
| `minSeverity`      | Lowest severity reported: `critical`, `high`, `medium`, `low`                                                                                                       | `low`                                                                                       |
| `maxFindings`      | Findings in the result (1-100); the card says how many more there are                                                                                               | 50                                                                                          |
| `maxFiles`         | Files read per scan                                                                                                                                                 | 5000                                                                                        |
| `maxFileBytes`     | Larger files are skipped                                                                                                                                            | 524288                                                                                      |
| `snippetChars`     | Characters of the line shown                                                                                                                                        | 160                                                                                         |
| `entropyScan`      | Report random-looking quoted strings                                                                                                                                | true                                                                                        |
| `entropyThreshold` | Bits per character (3-6) a string needs                                                                                                                             | 4.5                                                                                         |
| `validateOnScan`   | Recheck the newest stored scan (as `security.validate` does) before each new scan is saved                                                                          | false                                                                                       |

## Limits

Pattern matching reads one line at a time: it finds the common mistakes, not data flow. Expect false positives; put paths in `ignore`. Lines over 4000 characters are not scanned; the results say how many.
