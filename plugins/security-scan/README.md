# Security scan (security-scan)

Scans the workspace locally and offline. Nothing is downloaded and nothing leaves the machine.

- **Tool** `security.scan` (read-only consent): findings ordered by severity, each a snippet at its own line with the rule and a suggested fix. Optional `path` (a folder or file inside the workspace) and `categories` (`secrets`, `code`, `dependencies`).
- **`/security`**: scans the workspace and shows a panel grouped by severity, then by finding, with a Scan again button.

## What it finds

- **Secrets**: the key shapes SyPi already redacts from transcripts (cloud, Git host, chat, payment and AI-provider keys, `.env` style assignments), private key blocks, passwords inside URLs, hard-coded password literals, and quoted strings that look random (`entropyScan`, `entropyThreshold`). The matched secret is masked in every snippet, so a leaked value is never copied into the conversation.
- **Risky code** per language: `eval`/`exec`, shell commands built from strings, disabled TLS verification, SQL built by concatenation or formatting (JavaScript/TypeScript, Python, Go, Ruby, PHP, Java/Kotlin, shell). Comment-only lines are skipped.
- **Dependencies**: only when an offline advisory file is configured. Without it the result says so and names the audit to run (`npm audit`, `pip-audit -r requirements.txt`); run it with the command tool, which asks for your approval. Only exact pins are checked (`package.json` exact versions, `package-lock.json`, `requirements*.txt` `==` pins); ranges need the audit tool.

## Package settings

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
| `advisoriesFile`   | JSON file of advisories for the dependency check                                                                                                                    | unset                                                                                       |

An advisory file is `{ "advisories": [ { "id", "ecosystem": "npm" | "pypi", "package", "introduced"?, "fixed", "severity", "summary" } ] }` (a bare list also works). A pin is flagged when it is below `fixed` and not below `introduced`; versions compare as dotted numbers.

## Limits

Pattern matching reads one line at a time: it finds the common mistakes, not data flow. Expect false positives; put paths in `ignore`.
