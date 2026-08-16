# Approve or deny a tool call

SyPi asks before it runs a tool call your permission rules leave undecided, and each answer you give lasts a different length of time.

The prompt titles itself with the action, such as ``Allow `npm test --watch`?``.
It offers four answers in this order:

- `allow once`
- `deny once`
- `always allow`
- `always deny`

`↑↓` moves, `enter` chooses, `esc` or `ctrl+c` dismisses. When the command guard flags the action, the title carries the danger first: ``DANGEROUS - rm -rf on a home directory "~/Projects". Allow `rm -rf ~/Projects`?``

## What each answer does

| Answer         | What happens now     | What SyPi saves                                                               | How long it lasts                                             |
| -------------- | -------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `allow once`   | The call runs.       | Nothing.                                                                      | This call only. The next identical call asks again.           |
| `deny once`    | The call is refused. | A counter in `~/.sypi/profiles/<profile>/permissions/<ruleset>.learned.json`. | This call only, until you deny the same action a second time. |
| `always allow` | The call runs.       | An allow rule appended to the active ruleset file.                            | Until you remove the rule.                                    |
| `always deny`  | The call is refused. | A deny rule appended to the active ruleset file.                              | Until you remove the rule.                                    |

Dismissing the prompt with `esc` records nothing. SyPi refuses the call and asks again the next time the agent tries it.

`always allow` also clears the session's recorded rejections, so an earlier refusal of the same action stops replaying.

Two `deny once` answers for the same action write a standing deny rule. SyPi then refuses that action for the rest of the session and every later session, and stops asking. See [Write a permission rule](../configure/write-a-permission-rule.md) to remove one.

## Why SyPi does not ask you

A fresh install selects the `trusted` profile and its `trusted` ruleset:

```bash
cat ~/.sypi/profiles/trusted/permissions/trusted.jsonl
```

```
# sypi seed: Personal profile (`trusted`) — unfamiliar actions still ask; the safety floor always applies.
{"action":"allow","tool":"read"}
```

Every tool call matches that rule, so no call reaches the prompt. The safety floor, the quarantine, and standing denies still apply. To get prompts back, switch the active profile to a ruleset that leaves actions at `ask`, or add deny rules.

Two more paths skip the prompt when no rule decides the call:

- `read`, `grep`, `find`, and `ls` run without asking when the target sits inside your working directory.
- The approval posture fast-paths edits, writes, and a fixed list of local shell commands. See [Choose what the agent may do](../configure/choose-what-the-agent-may-do.md).

## Why a call is refused without asking

| Cause                                           | What you see in the refusal                                                                                      |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| A deny rule in the active ruleset               | ``Denied by the user's "work" approval policy: `git push`.``                                                     |
| A standing deny SyPi learned from you           | ``Denied by learned permission policy: `git push`.``                                                             |
| The safety floor                                | `Blocked by mandatory command safety floor: git push --force (remote history overwrite)`                         |
| The untrusted-content quarantine                | `Blocked by sypi untrusted-content quarantine: …`                                                                |
| Plan mode                                       | ``plan mode: `bash` denied - exit plan mode with Shift+Tab to allow mutations``                                  |
| A subagent asking for a tool it was not granted | ``sypi authority: this subagent was not granted the `bash` tool``                                                |
| No interactive session to ask in                | ``sypi approvals: `npm test` was not approved - ask the user to approve it when prompted, or add an allow rule`` |

SyPi replays a refusal from the safety floor, a deny rule, a learned deny, and the quarantine for the rest of the session. The agent asking again gets the same answer and no new prompt.

## Reads that still ask

A read inside your working directory does not prompt. Three read targets still do, because reading them puts their contents into the model's context:

- A credential-shaped file: `.env`, `.env.*`, `*.pem`, `*.key`, `id_rsa*`, `id_ed25519*`, `credentials`, `.npmrc`, `.netrc`, `service-account*.json`, `secrets.*`, `.htpasswd`, and any path under `.ssh/`, `.aws/credentials`, or `.git/config`.
- Anything inside `~/.sypi/`, which holds your credentials and the permission rules the decision is made from.
- Anything outside your working directory.

The prompt title names the reason, for example ``DANGEROUS - reads a credential file. Allow `.env`?``

## The safety floor

SyPi runs a semantic guard over every bash command an allow rule passes. A floor hit becomes a refusal that no rule and no posture can lift.

| Pattern                    | What it catches                                                                                                                     |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `rm-recursive-force`       | `rm -rf` on `/`, `~`, `.`, `..`, a glob, a one-level system path; `rm --no-preserve-root`; `rm -rf` with targets piped from `xargs` |
| `sensitive-write-redirect` | A write redirected into `/etc/`, `~/.ssh/`, `~/.aws/`, `~/.gnupg/`, a launch agent, a crontab, or a shell startup file              |
| `git-force-push`           | `git push --force`                                                                                                                  |
| `git-push-remote-delete`   | `git push --delete`, `-d`, `--mirror`, and `git push :ref`                                                                          |
| `git-hard-reset`           | `git reset --hard`                                                                                                                  |
| `git-clean-force`          | `git clean -f` without `-n`                                                                                                         |
| `git-history-rewrite`      | `git filter-branch`, `git filter-repo`, `git-filter-repo`, `git reflog expire`                                                      |
| `chmod-recursive`          | `chmod -R`                                                                                                                          |
| `chown-recursive`          | `chown -R`, `chgrp -R`                                                                                                              |
| `disk-destroy`             | `mkfs*`, `wipefs`, `dd of=/dev/…`, `diskutil erasedisk` and siblings, `shred` on a raw device                                       |
| `curl-pipe-shell`          | A downloader piped into `sh`, `bash`, `python`, `perl`, `ruby`, or `node`                                                           |
| `download-exec`            | `$(curl …)` used as the command name                                                                                                |
| `unresolved-command`       | Wrapper or quoting nesting the guard cannot read to the end                                                                         |

Two more patterns raise the `DANGEROUS` banner on a prompt but do not deny on their own: `dynamic-command` (the command name comes from a variable or a substitution) and `rm-recursive-home` (`rm -rf` on a top-level folder in your home directory).

The guard reads the command line, not the files it runs. It splits `&&`, `||`, `;`, `|`, and `&` chains, unwraps `sudo`, `env`, `xargs`, `timeout`, `nice`, `eval`, and `bash -c "…"`, decodes `$'\x72\x6d'` quoting, and pulls out `$(…)` and `<(…)` bodies. It cannot see inside `./deploy.sh`, a shell function, or a binary someone copied under a new name.

## The quarantine on untrusted content

Once content nobody vouched for reaches the model's context, SyPi gates actions that could send data back out.

Three things arm the quarantine:

- A result from the `web` tool.
- Any result from the `mcp` tool, including a Model Context Protocol (MCP) server listing or a tool schema.
- The first file read in a project you have not trusted.

While it is armed, SyPi refuses any bash command whose binary is not on the safe local list, every `git` verb that contacts a remote, an inline script run such as `node -e` or `python -c`, and every MCP call whose target does not read. An unrecognised binary counts as egress, so a tool the list has never heard of is refused rather than assumed harmless. Reads, edits, and recognised local commands keep working.

The refusal says so:

```
Blocked by sypi untrusted-content quarantine: this session ingested untrusted web/MCP content
(via mcp:github), so high-risk external actions are gated — attempted network egress via `curl`.
```

The quarantine lives in memory for one session. Start a new session, or run `/reload`, and it clears.

## What SyPi does not check

- **Extension code.** An extension runs in the same process at your user id. It reaches `node:fs`, `node:child_process`, and the network without asking anyone. No approval prompt sees it.
- **MCP server processes.** SyPi gates the call it makes to a server. What the server then does on your machine is outside the gate.
- **A running process.** The decision covers tool calls the agent asks for. It is not a sandbox and does not confine a process once it starts. For an operating-system boundary, see [the filesystem sandbox](../about/security.md#the-filesystem-sandbox).
- **The posture fast path and the floor.** SyPi runs the floor on every bash command an allow rule passes. On the posture fast path it instead requires the command guard to report nothing at all, and a guard pattern you disabled in `<ruleset>.guard.json` reports nothing.

## Read the record of what was allowed

SyPi appends every authority decision to `~/.sypi/audit/audit.jsonl`, which it writes readable only by you. List the refusals:

```bash
jq -r 'select(.kind=="gate" and .verdict!="allow") | "\(.at) \(.verdict) \(.tool) \(.detail // "")"' ~/.sypi/audit/audit.jsonl | tail -5
```

```
2026-08-03T17:48:53.907Z reject bash echo mcp-permission-check
2026-08-03T17:52:18.506Z reject bash echo mcp-permission-check
2026-08-03T17:56:32.476Z reject bash echo mcp-permission-check
2026-08-03T18:04:41.585Z reject bash echo mcp-permission-check
2026-08-03T18:19:29.761Z reject bash echo mcp-permission-check
```

One decision looks like this:

```bash
grep '"verdict":"reject"' ~/.sypi/audit/audit.jsonl | head -1
```

```json
{
  "at": "2026-08-03T15:31:46.130Z",
  "extension": "sypi-permissions-core",
  "kind": "gate",
  "tool": "bash",
  "call": "mcp-bash",
  "verdict": "reject",
  "gate": "security",
  "detail": "echo mcp-permission-check",
  "reason": "sypi approvals: `echo mcp-permission-check` was not approved - ask the user to approve it when prompted, or add an allow rule"
}
```

A `gate` record carries one of five verdicts: `allow`, `reject`, `replay` (a refusal repeated from the session record), `override` (a person lifted a refusal), and `bypass`. The `detail` field holds the command or path, with credential-shaped arguments masked as `<redacted>`.

The same file records what no gate sees: every `api.exec` call an extension made and how it exited, every model provider an extension registered and its base URL, and every extension that subscribed to the provider-traffic hooks. Each record names the extension that acted. Credential values are never written.

## If the prompt never appears

`sypi --print` and a subagent have no interactive session. SyPi refuses the call rather than assuming consent, and says where it can succeed:

```
sypi approvals: `npm test` was not approved - ask the user to approve it when prompted, or add an allow rule
```

Add an allow rule for the action, or run the work interactively.

## If the same refusal keeps coming back

SyPi replays a settled refusal for the rest of the session instead of asking twice. Answering `always allow` on a later prompt for the same action clears the recorded refusals. Starting a new session clears them too.

## Next

- [Choose what the agent may do](../configure/choose-what-the-agent-may-do.md): set how much SyPi decides before it asks
- [Write a permission rule](../configure/write-a-permission-rule.md): allow or deny one exact pattern and stop the prompt returning
- [Security](../about/security.md): project trust, the filesystem sandbox, and what leaves the machine
