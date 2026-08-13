# Security

SyPi runs an agent that reads files and runs commands on the host with the
current user's privileges. This page states what stops it, what does not, and
what leaves the machine.

The approval system decides which tool calls the agent may make. It is not a sandbox. It does not make untrusted code safe, and it does not contain a command, an extension, or an MCP server once that code is running.

## What SyPi treats as untrusted

- **Model output.** The agent proposes every tool call. Anything that reaches the model's context can steer what it proposes.
- **Repository content.** A checkout is input, including its `.sypi/` override, its instruction files, and its skills.
- **Web pages and MCP results.** Both are text written by someone else and read by the model.

## What SyPi trusts

- **The approver.** An approval is final for as long as its saved rule exists.
- **Installed code.** Extensions, MCP servers, and skills run with the user's privileges. They can read files, credentials, and the network. The approval system does not gate them.
- **The host.** SyPi does not defend against a compromised machine, a hostile OS credential store, or another process reading your state directory.

Extension code runs in this process at the current user's id. It reaches
`node:child_process` and the network directly. A gate in front of it would
stop nothing. SyPi records its activity instead. `~/.sypi/audit/audit.jsonl`
gets one line for every `api.exec` call and its exit status, every provider
registration with its base URL, and every subscription to hooks that see
provider traffic. Each line names the extension that acted. The same log
records every decision made by the tool-call authority. Argument values that
look like credentials are masked before the line is written. No output is
recorded. The log is evidence after the fact, not enforcement.

A tool call the model makes is a different path. Extension hooks that rewrite a command run before the authority sees it, and the authority decides on a frozen copy of the arguments it was shown. That copy is what executes, so a hook cannot rewrite a command into something else after the approval.

## What asks before it runs

Before a tool call runs, SyPi evaluates the active permission ruleset. SyPi seeds four, and they differ in what they allow, what they refuse, and what they ask about:

- `Personal` (`trusted`) is the default: broad personal access to shell, edits, network, and git history; unfamiliar actions ask.
- `Work` (`focused`) provides work-safe local access to project edits, builds, and staged changes; network, history rewrites, and home/system writes are blocked.
- `Research` (`cautious`) provides local read, edit, build, and test access; network, history changes, and unfamiliar actions ask.
- `Locked down` (`locked`) provides strict local-only access to project edits and builds/tests; network, history changes, home/system writes, and unknown actions are refused.

Only Personal (`trusted`) ends in a blanket allow. Work (`focused`) and
Research (`cautious`) ask about unfamiliar operations, while Locked down
(`locked`) refuses them.

So on a fresh install the prompt below is not what stops a tool call. What stops one is the safety floor, a learned deny, or the quarantine. To be asked, use a ruleset that does not end in a blanket allow.

A call that is neither allowed nor denied by a rule reaches a prompt with four choices:

| Choice       | Effect                                                               |
| ------------ | -------------------------------------------------------------------- |
| allow once   | Runs this call. Nothing is saved.                                    |
| deny once    | Refuses this call, and records the refusal.                          |
| always allow | Writes an allow rule into the active permission ruleset, then runs.  |
| always deny  | Writes a deny rule into the active permission ruleset, then refuses. |

Repeating a `deny once` on the same target promotes it to a learned deny. A learned deny is checked before every other rule and refuses without a prompt.

An allow rule grants the command it names and nothing else. `npm test` allows `npm test`. It does not allow `npm test && curl evil.example`, because a longer command is a different command and gets its own prompt. Write the `*` yourself to widen a grant: `npm *` allows anything that starts with `npm`, including what follows a `&&`.

Deny rules read the other way. A deny matches the command it names and anything that starts with it, so a narrow deny cannot be stepped around by appending to the command.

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

A posture never widens a call the guard flagged, a rule denied, or the quarantine blocked. Those are decided first. See below for what the quarantine still lets a posture approve.

## The safety floor

Some commands are refused even when a rule allows them. The refusal reads `Blocked by mandatory command safety floor`.

| What the floor refuses                                      | Examples                                                                                                                    |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| A command it cannot parse                                   | Nesting or wrapper chaining past the analysis limit.                                                                        |
| A write into a startup, login, or credential file           | `/etc/passwd`, `/etc/sudoers`, `~/.zshrc`, `~/.npmrc`, `~/.ssh/`, `~/.aws/`, `~/Library/LaunchAgents/`, `/var/spool/cron/`. |
| `rm -rf` at a root, a system directory, or from piped input | `rm -rf /`, `rm -rf /usr`, `rm --no-preserve-root`, `xargs rm -rf`.                                                         |
| Remote history loss                                         | `git push --force`, `git push --delete`, `git push --mirror`, `git push :ref`.                                              |
| Local history loss                                          | `git reset --hard`, `git clean -f`, `git filter-branch`, `git filter-repo`, `git reflog expire`.                            |
| Recursive permission and ownership changes                  | `chmod -R`, `chown -R`, `chgrp -R`.                                                                                         |
| Disk destruction                                            | `mkfs*`, `wipefs`, `dd of=/dev/*`, destructive `diskutil` subcommands, `shred` on a device.                                 |
| Running a download                                          | `curl … \| sh`, `$(curl …)`, and the same shapes through `wget`, `python`, `perl`, `ruby`, and `node`.                      |

The write floor reads the destination out of the command, whichever way the command spells it. A shell redirect (`>`, `>>`) counts. So does a destination named as an argument: `tee`, `sponge`, `truncate`, the last operand of `cp`, `mv`, `install`, `ln`, and `rsync`, a `-t` target directory, `dd of=`, `sed -i`, `curl -o`, and `wget -O`. Appending a key to `~/.ssh/authorized_keys` gets the same answer through `tee -a` as through `>>`.

One shape stays invisible to it. A destination that arrives on standard input, such as a path piped into `xargs`, is not in the command text and is not read.

An allow rule cannot switch the floor off. That check runs with an empty configuration, so a profile that disables a guard pattern still gets the floor on any command a rule allows.

The limit is precise. The floor turns an allow into a refusal. With no rule in
play, the same pattern reaches the approval prompt titled `DANGEROUS` with the
reason in it. An operator can still allow it once. The floor stops a broad
allow rule from waving a destructive command through. It does not stop a
one-time approval.

Two more patterns warn rather than block in every case: a command whose name is produced at runtime, and `rm -rf` on a top-level folder inside your home directory.

A deny rule wins over everything. The floor never turns a deny into an allow.

## The untrusted-content quarantine

Once web or MCP output reaches the model's context, SyPi blocks high-risk external actions for the rest of the session. This is a defence against prompt injection and data exfiltration, not an error.

What arms it:

- any result from the `web` tool;
- any result from the `mcp` tool, including listings and schemas;
- a file read in an untrusted project.

What it blocks once armed:

- network binaries: `curl`, `wget`, `scp`, `ssh`, `rsync`, `nc`, `gh`, `aws`, `gcloud`, `az`, `kubectl`, `docker`, and others;
- `git` verbs that contact a remote: `push`, `clone`, `fetch`, `pull`, `remote`, `ls-remote`, and others;
- inline script execution: `python -c`, `node -e`, `perl -e`, `ruby -e`, `php -r`, `deno eval`, `bun -e`;
- any binary it does not recognise as a safe local command;
- MCP calls whose tool name does not read as a fetch, and MCP resource reads whose URI is not `file:`.

It fails closed on both halves. An unrecognised binary and an unrecognised MCP tool are both gated.

The quarantine is session state and is never written to disk. Starting a new session clears it. The block message mentions re-arming from Settings; a new session is the path that works today.

The quarantine does not switch the posture fast-path off. After a session is tainted, `copilot` and `autopilot` still auto-approve a write inside the working directory, and `autopilot` still auto-approves an allowlisted local command such as `npm test`, `make`, or `node app.js`. Gating those would stop a tainted session doing any work at all.

Two gaps follow from that, and neither is closed. Those interpreters run project code that can open a socket. A script the model wrote and then ran under one of them is the same gap with an extra step, and reading the command text cannot see it.

## The guard on fetched URLs

The `web` tool fetches through one guarded request path, and the extension API offers extensions the same one. It fails closed: anything it cannot classify is refused. An extension is not held to it. Extension code can call `fetch` itself, and nothing in SyPi stops that.

What it refuses:

- a scheme other than `http:` or `https:`;
- `localhost`, any `*.localhost` name, and an empty host;
- a literal address that is loopback, private (`10/8`, `172.16/12`, `192.168/16`), link-local (`169.254/16`, which carries the cloud metadata service), unspecified, multicast, unique-local, or an IPv6-mapped form of any of those;
- a hostname that resolves to any of those addresses, or that resolves to nothing;
- more than five redirects, with the whole check repeated at every hop;
- a body over the byte cap the caller set, measured against the declared length and again while reading.

`Authorization`, `Cookie`, and `Proxy-Authorization` are dropped when a redirect crosses to another origin.

The DNS check has a defined limit. SyPi resolves the hostname, refuses if any
answer is a blocked address, and then connects by hostname. The connection
resolves the name a second time, and SyPi does not pin the checked address. A
name that answers with a public address for the check and a private one for the
connection is not stopped. The guard raises the cost of reaching the local
loopback and metadata service. It does not close the race.

Three legs sit outside it, by design:

- the provider-native search backend, whose base URL comes from the model registry and never from the model;
- a self-hosted SearXNG instance, whose URL is configured in the profile;
- the optional headless-browser tier, which is checked once before the URL is handed over. Redirects are then followed inside the browser, where they cannot be checked again.

## Secret masking in tool results

SyPi masks secret-shaped text in tool results before the model sees it. Each masked value is replaced by a deterministic same-shape fake inside a `[redacted:…]` marker.

What it catches:

- known token forms: Anthropic `sk-ant-`, generic `sk-`, GitHub `ghp_`/`gho_`/`ghu_`/`ghs_`/`ghr_` and `github_pat_`, AWS `AKIA`, Google `AIza`, Slack `xox`, JWTs, and Stripe `sk_live`/`pk_test` style keys;
- an assignment whose key reads as a secret (`secret`, `password`, `token`, `auth`, `apikey`, or `key` after a qualifier such as `api` or `private`);
- high-entropy tokens between 20 and 256 characters that mix letters and digits;
- any value already masked once in this session, wherever it appears again.

Values from a trusted project's `.env` and `.env.local` are masked in shell
output as well. When the model quotes a marker in a later command, SyPi turns
it back into a shell variable reference. That substitution happens after the
approval. The approved command and the executed command differ only because a
`[redacted:…]` marker becomes `${NAME}` and the value reaches the shell through
the environment.

Add exceptions in `~/.sypi/redact-allowlist.json`:

```json
{ "values": ["not-a-secret"], "patterns": ["^build-[0-9]+$"] }
```

The limits are real. Masking runs over text result blocks only, and it is pattern and entropy matching, not proof. A secret that matches no pattern, carries no secret-shaped key, and reads as low entropy passes through. Treat it as a net, not a boundary.

## The filesystem sandbox

The filesystem sandbox is off unless a profile turns it on, and it exists on one platform.

- **macOS:** a kernel-enforced boundary through `sandbox-exec`. Apple has deprecated `sandbox-exec` since 10.10. It works today and could be removed.
- **Linux, Windows, everything else:** no filesystem sandbox. The extension registers no hook rather than shipping a no-op that would read as coverage.

Where it does work, it covers processes SyPi launches. It does not constrain SyPi itself, and it does not constrain extension code, which runs inside SyPi. It applies to `bash` only, and to writes only. Reads and network are not restricted.

`shadow` mode reports out-of-boundary writes through a static scan and never blocks. That scan is a heuristic. `enforce` mode is the boundary the kernel actually holds.

Prefixing one command with `YOLO ` runs that command unsandboxed. The prefix is never persisted, and every use is appended to `~/.sypi/logs/sandbox-bypass.log`.

Run `/doctor` to see the support level and the active mode on your machine.

## Project trust and what it turns on

Trust decides whether SyPi reads a repository's own files. A project needs a trust decision when it has any of these:

`<cwd>/.sypi/settings.json`, `<cwd>/.sypi/extensions`, `<cwd>/.sypi/skills`, `<cwd>/.sypi/prompts`, `<cwd>/.sypi/themes`, `<cwd>/.sypi/SYSTEM.md`, `<cwd>/.sypi/APPEND_SYSTEM.md`, or a `.agents/skills` directory in the working directory or an ancestor of it.

Trusting a project lets it supply settings, extension code, skills, prompts,
themes, and system-prompt text. Extension code from a trusted project runs
with the user's privileges. Treat the decision as running the repository's
code.

**Trust prompts by default.** The `defaultProjectTrust` setting is global-only and takes `ask`, `always`, or `never`. An unset or invalid value resolves to `ask`; project resources require an explicit trust decision unless the user chooses `always`.

Change the fallback to `never` in `~/.sypi/settings.json`:

```json
{ "defaultProjectTrust": "never" }
```

Record a decision for one folder with `/trust`. A saved decision covers the folder and everything under it, and it is checked before the fallback.

For a single run, `--approve` trusts the project-local files and `--no-approve` ignores them. The two flags cannot be combined.

## Where credentials live

Model provider credentials live in SyPi's own store under the state directory:

| Path                                  | Contents                                                  |
| ------------------------------------- | --------------------------------------------------------- |
| `~/.sypi/profiles/<name>/auth.json`   | The active profile's provider credentials. Mode `0600`.   |
| `~/.sypi/profiles/<name>/models.json` | The active profile's model configuration.                 |
| `~/.sypi/auth.json`                   | Legacy caller-owned auth path, only when explicitly used. |

The state directory and profile credential directory are set to mode `0700`.
Credential values are stored as plain text in the profile file; the protection
is filesystem permissions, not encryption. Anyone who can read your user
account can read them. Environment credentials and external keyring entries
remain outside profile storage.

`SYPI_CODING_AGENT_DIR` moves the state directory, and both credential files move with it. No environment variable and no setting moves provider credentials out of that pair today. `SYPI_CREDENTIAL_STORE=file` is read by the health check's keyring probe only, and it does not change where a provider credential is written.

Extension credentials are different. Extension OAuth tokens and the `mysql` extension's passwords go to the OS credential store through `@napi-rs/keyring`: macOS Keychain, Windows Credential Manager, or the Linux Secret Service. A machine with no reachable store, such as an ssh or cron context, cannot store those.

Profiles hold configuration, not secrets. Keep tokens out of profiles, prompts, command lines, and repositories.

`sypi auth print-api-key` and `sypi auth print-bearer-token` write a live credential to standard output. Anything you pipe them into receives the secret, and a shell history or a log can keep it.

## What leaves the machine

| What                                                             | Where it goes                                                                  | When                                                           |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| User prompts, the file contents the agent reads, and tool output | The configured model provider                                                  | Every turn                                                     |
| A model list request                                             | The providers you hold credentials for                                         | Session start, unless offline                                  |
| Provider attribution headers                                     | OpenRouter, NVIDIA NIM, Cloudflare only                                        | OpenRouter always; NVIDIA NIM and Cloudflare only when enabled |
| Page fetches and searches                                        | Whatever host the `web` tool is pointed at                                     | When the agent calls the tool                                  |
| MCP traffic                                                      | The servers you declared                                                       | When the agent calls the tool                                  |
| Package downloads                                                | npm or git, from the source you named                                          | When you install an extension                                  |
| Service traffic                                                  | Jira, Confluence, GitHub, and any other service an optional extension talks to | When that extension is installed and signed in                 |
| Product telemetry events                                         | `https://us.i.posthog.com/batch/`                                              | Only when you opt in                                           |

Stop the startup network work with `--offline` or `SYPI_OFFLINE=1`.

OpenRouter app attribution is always sent and carries only the SyPi product name and public product URL, not session content. The `enableInstallTelemetry` setting, or `SYPI_TELEMETRY` per run, controls the optional NVIDIA NIM and Cloudflare headers.

Two headers are not covered by that setting. When you use an opencode-hosted endpoint, SyPi sends the session identifier as `x-opencode-session` and the product name as `x-opencode-client` on every request to it. Both go only to that endpoint.

The published model index and the models.dev index are consulted only when the active profile's `catalog.source` asks for them. The default is `bundled`, which is the shipped snapshot and your own definitions, offline.

## Product telemetry

"SyPi sends nothing unless telemetry is enabled" is enforced in code, not by
policy. SyPi ships with a default PostHog project key. It is a public ingest
key, not a credential. Product telemetry stays inert until opt-in: no event is
queued, no timer starts, and no network request is made. When `SYPI_OFFLINE` is
set, telemetry does nothing regardless of configuration.

The shipped project key sends to the SyPi PostHog project; set the `SYPI_TELEMETRY_KEY` environment variable to use your own project instead. To turn it on, set `enableAnalytics` to `true` in `~/.sypi/settings.json` (the first-run setup asks the same question). The opt-in is the only gate: a key alone sends nothing, and without opt-in nothing is sent. This is separate from the provider attribution headers above, which `enableInstallTelemetry` and `SYPI_TELEMETRY` control.

Events are held in memory only and never written to disk. They are sent to a
bounded queue of 512 events. The oldest event is dropped when the queue
overflows. The queue is sent in batches to the PostHog batch endpoint at
`https://us.i.posthog.com/batch/` every 10 seconds while events are queued. A
final batch is attempted before the process exits on an uncaught exception. A
telemetry failure, such as a network error, refusal, or timeout, is silent. It
does not surface to the user or fail a command.

Every event carries exactly these fields:

| Field         | Value                                                                                                              |
| ------------- | ------------------------------------------------------------------------------------------------------------------ |
| `event`       | `sypi.command`, `sypi.tool`, `sypi.feature`, or `sypi.error`                                                       |
| `timestamp`   | ISO 8601 UTC time of the event                                                                                     |
| `version`     | the product version                                                                                                |
| `platform`    | the platform (`darwin`, `linux`, `win32`, ...)                                                                     |
| `arch`        | the architecture (`arm64`, `x64`, ...)                                                                             |
| `count`       | 1, for command, tool, and feature events                                                                           |
| `name`        | the allowlisted command, tool, or extension name, for usage events                                                 |
| `distinct_id` | a random UUID generated fresh in each process; derived from nothing about the machine or user, and never persisted |
| `code`        | the allowlisted error code, for error events                                                                       |
| `message`     | the error type and the error's own message, scrubbed, for error events                                             |
| `stack`       | up to 8 frames projected to the product's own source files, for error events                                       |

Never included, in any event: source code, file contents, file paths, prompts, model output, command text, environment variables, credentials, or anything derived from a credential. The payload is built from a fixed allowlist of names shipped in the product; anything not on the list is dropped before it reaches the transport. Error messages are scrubbed of path-like and credential-like text, and a message that is nothing but such text is dropped entirely.

The events:

- **command invoked:** the command name only, never arguments. Built-in slash commands and extension commands are reported.
- **extension activated:** the extension package name, only for the product's known bundled and optional packages.
- **tool invoked:** the tool name only, never arguments. Built-in tools and the well-known extension tools are reported.
- **unhandled error and crash:** when the interactive session's last-resort handler catches an uncaught exception: the error type and the error's own message (scrubbed), plus the projected stack above. Caught and surfaced errors are never reported.

`/report` writes to `~/.sypi/reports/reports.jsonl` and sends nothing anywhere. When the core `enableTelemetry` setting is on, local telemetry writes to `~/.sypi/telemetry/telemetry.db` and sends nothing anywhere. Sessions, checkpoints, and caches stay under the state directory.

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

- [Approve or deny a tool call](../session/approve-or-deny-a-tool-call.md): what the prompt shows and what each choice saves.
- [Choose what the agent may do](../configure/choose-what-the-agent-may-do.md): pick the posture for a repository.
- [Write a permission rule](../configure/write-a-permission-rule.md): allow or deny one exact pattern.
