# Choose what the agent may do

The approval posture decides how much SyPi waves through on its own before it stops and asks you.

Set it in the active profile file, `~/.sypi/profiles/<name>.json`:

```json
{
  "approval": {
    "posture": "copilot",
    "autoApprove": ["src/**"]
  }
}
```

SyPi reads the profile on the next tool call. No Settings row and no command changes the posture; you edit a profile file.

## What each posture changes

| Posture                 | Edits and writes inside your working directory                    | Local shell commands                                                         |
| ----------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `suggest` (the default) | Skip the prompt only when the path matches an `autoApprove` glob. | Always prompt.                                                               |
| `copilot`               | Skip the prompt.                                                  | Always prompt.                                                               |
| `autopilot`             | Skip the prompt.                                                  | Skip the prompt when every segment of the command is on the allowlist below. |

The posture only applies to a call your permission rules leave at `ask`. It never touches a call a rule already allows or denies. A ruleset that allows everything — which is what a fresh install uses — never reaches the posture at all.

An edit or write outside your working directory always prompts, whatever the posture. SyPi resolves symlinks on both sides before it decides, so a link inside the folder that points out of it counts as outside.

## The autopilot command allowlist

`autopilot` skips the prompt only when every segment of the command chain names one of these binaries:

```
ls cat head tail wc grep rg find pwd echo which file stat tree cd mkdir cp mv
touch node python python3 npm pnpm yarn bun make just cargo go tsc vitest jest
sed awk jq sort uniq cut
```

`git` is allowed for `status`, `diff`, `log`, `show`, `add`, `commit`, `stash`, `branch`, and `checkout`. Every other `git` verb prompts.

Anything not on the list prompts. That is the design: `curl`, `wget`, `gh`, `aws`, `gcloud`, `ssh`, `scp`, and every network tool nobody has thought of yet are absent, so none of them can run unattended. Two more forms prompt even though their binary is on the list:

- A command name produced at run time, such as `$(which rm) -rf .`.
- An inline script run, such as `node -e` or `python -c`.

## autoApprove path globs

`approval.autoApprove` holds path globs. They apply to `edit` and `write` only — never to a shell command, never to a read.

```json
{ "approval": { "autoApprove": ["src/**", "test/*.ts"] } }
```

A glob is matched against the path relative to your working directory, and then against the path exactly as the agent wrote it. `*` stops at a `/`; `**` crosses it. A path outside the working directory never matches, whatever the glob says.

## What no posture changes

Raising the posture cannot lift any of these:

- The safety floor on bash commands an allow rule passes.
- A deny rule in the active ruleset.
- A standing deny SyPi learned from repeated refusals.
- The untrusted-content quarantine. Once it arms, every posture fast path stops.
- Plan mode, which refuses `bash`, `edit`, `write`, `apply-patch`, and `hashline` until you leave it.
- The ceiling a parent session granted a subagent.

## Where SyPi reads the posture from

SyPi reads `approval` from the effective profile: the global file at `~/.sypi/profiles/<name>.json`, with `<project>/.sypi/profile.json` merged over it when the project is trusted. The project file wins on any key it sets, including `approval.posture`. Trust a repository only when you accept that its files choose your posture. See [project trust](../about/security.md#project-trust-and-what-it-turns-on).

If the `approval` block is missing, malformed, or holds a value SyPi does not recognise, SyPi falls back to `suggest` with no globs. A broken profile never widens approval.

## Posture in a subagent

A subagent never holds more authority than the session that spawned it. The parent publishes a ceiling in the `SYPI_AUTHORITY_CEILING` environment variable holding three things: the tool names the child may call, a posture the child may not exceed, and no session bypass.

The published posture is `suggest`, so raising the parent's posture does not raise a subagent's. The child lowers its own posture to the ceiling and can never raise it. A call to a tool outside the granted list is refused before any rule is read, so no prompt and no ruleset can widen it. A process marked `SYPI_SUBAGENT=1` that arrives with no ceiling, or a damaged one, is treated as holding the least: `suggest`, and no bypass.

## If there is no one to ask

`sypi --print` and a subagent have no interactive session. A call the posture does not fast-path is refused rather than assumed approved:

```
sypi approvals: `npm test` was not approved - ask the user to approve it when prompted, or add an allow rule
```

Raise the posture, add an allow rule, or run the work interactively.

## Next

- [Write a permission rule](write-a-permission-rule.md) — allow or deny an exact pattern instead of tuning the posture
- [Approve or deny a tool call](../session/approve-or-deny-a-tool-call.md) — what each prompt answer does and how long it lasts
- [Security](../about/security.md) — the filesystem sandbox, project trust, and what no posture can lift
