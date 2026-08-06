# Security

SyPi runs an agent that reads your files and runs commands on your machine with your own privileges. This page states what stops it, what does not, and what leaves the machine.

The approval system decides which tool calls the agent may make. It is not a sandbox. It does not make untrusted code safe, and it does not contain a command, an extension, or an MCP server once that code is running.

## What SyPi treats as untrusted

- **Model output.** The agent proposes every tool call. Anything that reaches the model's context can steer what it proposes.
- **Repository content.** A checkout is input, including its `.sypi/` override, its instruction files, and its skills.
- **Web pages and MCP results.** Both are text written by someone else and read by the model.

## What SyPi trusts

- **You.** An approval you give is final for as long as the rule you saved lives.
- **Code you install.** Extensions, MCP servers, and skills run with your user privileges. They can read your files, your credentials, and your network. The approval system does not gate them.
- **The host.** SyPi does not defend against a compromised machine, a hostile OS credential store, or another process reading your state directory.

## What asks before it runs

Before a tool call runs, SyPi evaluates the active permission ruleset. A call that is neither allowed nor denied by a rule reaches a prompt with four choices:

| Choice       | Effect                                                               |
| ------------ | -------------------------------------------------------------------- |
| allow once   | Runs this call. Nothing is saved.                                    |
| deny once    | Refuses this call, and records the refusal.                          |
| always allow | Writes an allow rule into the active permission ruleset, then runs.  |
| always deny  | Writes a deny rule into the active permission ruleset, then refuses. |

Repeating a `deny once` on the same target promotes it to a learned deny. A learned deny is checked before every other rule and refuses without a prompt.

The read tools `read`, `grep`, `find`, `glob`, and `ls` skip the prompt, with three exceptions. A read still asks when the target:

- looks like a credential file (`.env`, `.env.*`, `*.pem`, `*.key`, `id_rsa*`, `id_ed25519*`, `credentials`, `.npmrc`, `.netrc`, `service-account*.json`, `secrets.*`, `.htpasswd`, anything under `.ssh/`, `.aws/credentials`, or `.git/config`);
- is inside SyPi's own state directory;
- is outside the working directory.

The approval posture decides what skips the prompt without a rule:

| Posture     | Writes inside the working directory                    | Shell commands                                           |
| ----------- | ------------------------------------------------------ | -------------------------------------------------------- |
| `suggest`   | Only paths matching the profile's `autoApprove` globs. | Always prompt.                                           |
| `copilot`   | `edit` and `write` inside the working directory.       | Always prompt.                                           |
| `autopilot` | `edit` and `write` inside the working directory.       | Recognised local commands that cannot reach the network. |

No posture skips the prompt while the session quarantine is armed. See below.

## The safety floor

Some commands are refused even when a rule allows them. The refusal reads `Blocked by mandatory command safety floor`.

| What the floor refuses                                      | Examples                                                                                                                    |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| A command it cannot parse                                   | Nesting or wrapper chaining past the analysis limit.                                                                        |
| A write redirected at a startup or login file               | `/etc/passwd`, `/etc/sudoers`, `~/.zshrc`, `~/.npmrc`, `~/.ssh/`, `~/.aws/`, `~/Library/LaunchAgents/`, `/var/spool/cron/`. |
| `rm -rf` at a root, a system directory, or from piped input | `rm -rf /`, `rm -rf /usr`, `rm --no-preserve-root`, `xargs rm -rf`.                                                         |
| Remote history loss                                         | `git push --force`, `git push --delete`, `git push --mirror`, `git push :ref`.                                              |
| Local history loss                                          | `git reset --hard`, `git clean -f`, `git filter-branch`, `git filter-repo`, `git reflog expire`.                            |
| Recursive permission and ownership changes                  | `chmod -R`, `chown -R`, `chgrp -R`.                                                                                         |
| Disk destruction                                            | `mkfs*`, `wipefs`, `dd of=/dev/*`, destructive `diskutil` subcommands, `shred` on a device.                                 |
| Running a download                                          | `curl … \| sh`, `$(curl …)`, and the same shapes through `wget`, `python`, `perl`, `ruby`, and `node`.                      |

An allow rule cannot switch the floor off. That check runs with an empty configuration, so a profile that disables a guard pattern still gets the floor on any command a rule allows.

Know the limit of that. The floor turns an allow into a refusal. With no rule in play, the same pattern reaches the approval prompt titled `DANGEROUS` with the reason in it, and you can still choose to allow it once. The floor stops a broad allow rule from waving a destructive command through. It does not stop you from approving one.

Two more patterns warn rather than block in every case: a command whose name is produced at runtime, and `rm -rf` on a top-level folder inside your home directory.

A deny rule you wrote wins over everything. The floor never turns a deny into an allow.

## The untrusted-content quarantine

Once web or MCP output reaches the model's context, SyPi blocks high-risk external actions for the rest of the session. This is a defence against prompt injection and data exfiltration, not an error.

What arms it:

- any result from the `web` tool;
- any result from the `mcp` tool, including listings and schemas;
- a file read in a project you did not trust.

What it blocks once armed:

- network binaries: `curl`, `wget`, `scp`, `ssh`, `rsync`, `nc`, `gh`, `aws`, `gcloud`, `az`, `kubectl`, `docker`, and others;
- `git` verbs that contact a remote: `push`, `clone`, `fetch`, `pull`, `remote`, `ls-remote`, and others;
- inline script execution: `python -c`, `node -e`, `perl -e`, `ruby -e`, `php -r`, `deno eval`, `bun -e`;
- any binary it does not recognise as a safe local command;
- MCP calls whose tool name does not read as a fetch, and MCP resource reads whose URI is not `file:`.

It fails closed on both halves. An unrecognised binary and an unrecognised MCP tool are both gated.

The quarantine is session state and is never written to disk. Starting a new session clears it. The block message mentions re-arming from Settings; a new session is the path that works today.

While the quarantine is armed, no write and no command is auto-approved by posture. Every call takes the prompt.

## Secret masking in tool results

SyPi masks secret-shaped text in tool results before the model sees it. Each masked value is replaced by a deterministic same-shape fake inside a `[redacted:…]` marker.

What it catches:

- known token forms: Anthropic `sk-ant-`, generic `sk-`, GitHub `ghp_`/`gho_`/`ghu_`/`ghs_`/`ghr_` and `github_pat_`, AWS `AKIA`, Google `AIza`, Slack `xox`, JWTs, and Stripe `sk_live`/`pk_test` style keys;
- an assignment whose key reads as a secret (`secret`, `password`, `token`, `auth`, `apikey`, or `key` after a qualifier such as `api` or `private`);
- high-entropy tokens between 20 and 256 characters that mix letters and digits;
- any value already masked once in this session, wherever it appears again.

Values from a trusted project's `.env` and `.env.local` are masked in shell output as well, and the marker is turned back into a shell variable reference when the model quotes it in a later command.

Add exceptions in `~/.sypi/redact-allowlist.json`:

```json
{ "values": ["not-a-secret"], "patterns": ["^build-[0-9]+$"] }
```

The limits are real. Masking runs over text result blocks only, and it is pattern and entropy matching, not proof. A secret that matches no pattern, carries no secret-shaped key, and reads as low entropy passes through. Treat it as a net, not a boundary.

## The filesystem sandbox

The filesystem sandbox is off unless a profile turns it on, and it exists on one platform.

- **macOS** — a kernel-enforced boundary through `sandbox-exec`. Apple has deprecated `sandbox-exec` since 10.10. It works today and could be removed.
- **Linux, Windows, everything else** — no filesystem sandbox. The extension registers no hook rather than shipping a no-op that would read as coverage.

Where it does work, it covers processes SyPi launches. It does not constrain SyPi itself, and it does not constrain extension code, which runs inside SyPi. It applies to `bash` only, and to writes only. Reads and network are not restricted.

`shadow` mode reports out-of-boundary writes through a static scan and never blocks. That scan is a heuristic. `enforce` mode is the boundary the kernel actually holds.

Prefixing one command with `YOLO ` runs that command unsandboxed. The prefix is never persisted, and every use is appended to `~/.sypi/logs/sandbox-bypass.log`.

Run `/doctor` to see the support level and the active mode on your machine.

## Project trust and what it turns on

Trust decides whether SyPi reads a repository's own files. A project needs a trust decision when it has any of these:

`<cwd>/.sypi/settings.json`, `<cwd>/.sypi/extensions`, `<cwd>/.sypi/skills`, `<cwd>/.sypi/prompts`, `<cwd>/.sypi/themes`, `<cwd>/.sypi/SYSTEM.md`, `<cwd>/.sypi/APPEND_SYSTEM.md`, or a `.agents/skills` directory in the working directory or an ancestor of it.

Trusting a project lets it supply settings, extension code, skills, prompts, themes, and system-prompt text. Extension code from a trusted project runs with your user privileges. Treat the decision as running the repository's code.

**Trust does not prompt by default.** The `defaultProjectTrust` setting is global-only and takes `ask`, `always`, or `never`. The stored value only changes the fallback when it is exactly `never`; every other value, including `ask` and an unset one, resolves to `always`. With no saved decision for the folder, a project override loads without asking.

Change the fallback to `never` in `~/.sypi/settings.json`:

```json
{ "defaultProjectTrust": "never" }
```

Record a decision for one folder with `/trust`. A saved decision covers the folder and everything under it, and it is checked before the fallback.

For a single run, `--approve` trusts the project-local files and `--no-approve` ignores them. The two flags cannot be combined.

## Where credentials live

Model provider credentials live in SyPi's own store under the state directory:

| Path                         | Contents                                                      |
| ---------------------------- | ------------------------------------------------------------- |
| `~/.sypi/credentials.sqlite` | The provider credential table. Mode `0600`.                   |
| `~/.sypi/auth.json`          | The fallback when the database cannot be opened. Mode `0600`. |

The state directory itself is set to mode `0700` when the store opens. Values inside the database and the file are stored as plain text. The protection is filesystem permissions, not encryption. Anyone who can read your user account can read them.

Extension credentials are different. Extension OAuth tokens and the `mysql` extension's passwords go to the OS credential store through `@napi-rs/keyring`: macOS Keychain, Windows Credential Manager, or the Linux Secret Service. A machine with no reachable store, such as an ssh or cron context, cannot store those.

Profiles hold configuration, not secrets. Keep tokens out of profiles, prompts, command lines, and repositories.

`sypi auth print-api-key` and `sypi auth print-bearer-token` write a live credential to standard output. Anything you pipe them into receives the secret, and a shell history or a log can keep it.

## What leaves the machine

| What                                                             | Where it goes                                                                  | When                                           |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------- |
| Your prompts, the file contents the agent reads, and tool output | The model provider you signed in to                                            | Every turn                                     |
| A model list request                                             | The providers you hold credentials for                                         | Session start, unless offline                  |
| Provider attribution headers                                     | OpenRouter, NVIDIA NIM, Cloudflare only                                        | Only when you turn them on                     |
| Page fetches and searches                                        | Whatever host the `web` tool is pointed at                                     | When the agent calls the tool                  |
| MCP traffic                                                      | The servers you declared                                                       | When the agent calls the tool                  |
| Package downloads                                                | npm or git, from the source you named                                          | When you install an extension                  |
| Service traffic                                                  | Jira, Confluence, GitHub, and any other service an optional extension talks to | When that extension is installed and signed in |

Stop the startup network work with `--offline` or `SYPI_OFFLINE=1`.

Attribution headers are off by default. They carry a product name, not session content. Turn them on with the `enableInstallTelemetry` setting, or per run with `SYPI_TELEMETRY`.

One header is not covered by that setting. When you use an opencode-hosted endpoint, SyPi sends the session identifier as `x-opencode-session` on every request to it.

The published model index and the models.dev index are consulted only when the active profile's `catalog.source` asks for them. The default is `bundled`, which is the shipped snapshot and your own definitions, offline.

SyPi has no analytics endpoint of its own. `/report` writes to `~/.sypi/reports/reports.jsonl` and sends nothing anywhere. The optional telemetry extension writes to `~/.sypi/telemetry/telemetry.db` and sends nothing anywhere. Sessions, checkpoints, and caches stay under the state directory.

## Supply chain

No package in this repository declares a `preinstall`, `install`, or `postinstall` script. A gate test enforces that for every tracked file outside `packages/`.

The same test bans `eval`, `new Function`, and `node:vm` in tracked source outside `packages/`. The product source under `packages/` is outside that test's scope; it currently contains none of the three.

Release builds publish a `checksums.txt` of SHA-256 sums beside the artifacts. Artifacts are not signed, and there is no build attestation.

Known dependency vulnerabilities are tracked with `npm audit` and fixed where a non-breaking upgrade exists. Check the current state yourself:

```bash
npm audit
```

As of 2026-08-05 the checkout reports four unfixed advisories: `tar` (critical) and `fast-uri` (high) reached through `fastembed`, which the optional memory extension uses for embeddings; `fastembed` itself (high); and `undici` (high). Each fix available today is a breaking or out-of-range upgrade.

## Report a vulnerability

Open a private GitHub security advisory on the repository. Do not open a public issue.

Include a minimal reproduction. Redact credentials, tokens, and personal data before you send it.

## Next

- [Approve or deny a tool call](../session/approve-or-deny-a-tool-call.md) — what the prompt shows and what each choice saves.
- [Choose what the agent may do](../configure/choose-what-the-agent-may-do.md) — pick the posture for a repository.
- [Write a permission rule](../configure/write-a-permission-rule.md) — allow or deny one exact pattern.
