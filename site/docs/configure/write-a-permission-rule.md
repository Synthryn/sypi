# Write a permission rule

A permission rule allows, denies, or asks about one pattern, so SyPi stops putting the same question to you.

Rules live one per line in the active ruleset file:

```bash
echo '{"action":"deny","tool":"bash","command":"git push**"}' >> ~/.sypi/permissions/personal.jsonl
```

SyPi re-reads the file on the next tool call. Nothing needs a restart.

## Where permission rules are stored

Every ruleset is a JSON Lines file in `~/.sypi/permissions/`, which SyPi creates owner-only:

```bash
ls ~/.sypi/permissions/
```

```
personal.jsonl
work.jsonl
```

Only a `.jsonl` file is a ruleset. Three other file types share the directory:

| File                     | What it holds                                                      |
| ------------------------ | ------------------------------------------------------------------ |
| `<ruleset>.learned.json` | Standing denies SyPi wrote after you refused the same action twice |
| `<ruleset>.guard.json`   | Which command-guard patterns raise the danger banner on a prompt   |
| `.seed-hashes.json`      | How SyPi tells a ruleset you edited from one it seeded             |

A ruleset name uses letters, digits, dots, dashes, and underscores, starts with a letter or digit, and is at most 48 characters.

## Which ruleset is active

The active profile picks it with the `permissions` profile field:

```json
{ "permissions": "work" }
```

With the field unset, SyPi uses `personal`. The name is validated against the pattern above, and a value that does not match is ignored: SyPi falls back to `personal` without a warning. Check the spelling when a profile seems to be using the wrong rules.

## What one rule looks like

A rule is one JSON object with an `action` and up to three ways to narrow it. No other keys are allowed.

| Key       | Required | What it matches                                                                            |
| --------- | -------- | ------------------------------------------------------------------------------------------ |
| `action`  | yes      | `allow`, `deny`, or `ask`                                                                  |
| `tool`    | no       | The tool name, or `*` for any tool. Omit it to match any tool.                             |
| `command` | no       | A glob matched against the bash command. Only a call that carries a command can match.     |
| `path`    | no       | A glob matched against the path the call names. Only a call that carries a path can match. |

```json
{"action":"allow","tool":"bash","command":"npm test*"}
{"action":"deny","tool":"write","path":"**/*.lock"}
{"action":"ask","tool":"bash","command":"docker*"}
{"action":"allow"}
```

Blank lines and lines starting with `#` are ignored, so you can annotate a ruleset.

## How SyPi picks a rule

The first rule that matches wins. Put the narrow rules above the broad ones. When no rule matches, SyPi asks you.

Command globs are not path-aware: `*` and `**` both cross `/`. A command glob also matches as a prefix — `"command":"npm test"` matches `npm test`, `npm test --watch`, and `npm testfoo`. Write the pattern you mean.

Path globs are anchored at both ends. `*` stops at a `/`; `**` crosses it. The glob is matched against the path text the agent wrote, not against a resolved absolute path, so a rule for `src/**` does not match a call that names `/home/me/project/src/app.ts`.

SyPi strips git's global flags before it matches, so `git -C /tmp push` and `git -c core.editor=x push` both match a `git push**` rule.

## How a bash chain is judged

SyPi splits a command into segments at `&&`, `||`, `;`, `|`, and `&`, unwraps `sudo`, `env`, `xargs`, `timeout`, `nice`, `eval`, and `bash -c "…"`, and pulls out `$(…)` and `<(…)` bodies. Then:

- One segment matching a deny rule denies the whole command, and names that segment in the refusal.
- A chain runs without a prompt only when every segment matches an allow rule.
- Anything else asks.

A deny rule for `rm*` therefore still fires on `cd /tmp && rm -rf .`.

## The two rulesets SyPi seeds

SyPi writes both on the first session and never overwrites a file you have edited.

`personal` is a blanket allow. Ordinary work runs with no prompts, and the safety floor is what stops disasters.

`work` is the strict one. It denies every history-changing or tree-changing `git` verb — `commit`, `push`, `pull`, `merge`, `rebase`, `reset`, `checkout`, `switch`, `cherry-pick`, `stash`, `tag`, `clean`, `fetch`, `add`, `rm`, `restore`, `branch`, `revert`, `worktree` — and the database clients `mysql*`, `psql`, `pg_dump`, `pg_restore`, `dropdb`, `createdb`, `sqlite3`, `mongo*`, `redis-cli`, `cqlsh`, and `clickhouse*`. A trailing allow lets everything else through with no prompt.

To use it, point a profile at it with `"permissions": "work"`.

## Add a rule from a prompt

Answering `always allow` or `always deny` appends a rule for you. SyPi writes the tool name and the exact command or path the call carried:

```json
{ "action": "allow", "tool": "bash", "command": "npm test --watch" }
```

Because a command rule also matches as a prefix, that line allows `npm test --watch --reporter=dot` as well. Edit the file if you want it tighter.

## Add or remove a rule in the terminal interface

Open the permissions category:

```
/settings permissions
```

Each ruleset gets a row showing its rule count. Open one and you can cycle a rule between `allow`, `deny`, and `ask`, or remove it — removal asks you to confirm, because it weakens the ruleset. The `add permission rule` row creates rules scoped to a path glob; a command rule has to be typed into the file.

## Standing denies SyPi writes for you

Refuse the same action twice with `deny once` and SyPi records a deny rule in `~/.sypi/permissions/<ruleset>.learned.json`. From then on the action is refused with no prompt, in this session and every later one.

Learned rules only ever deny. They cannot re-approve anything, and they are read before your ruleset, so they sit above an allow rule.

Delete the file to clear them:

```bash
rm ~/.sypi/permissions/personal.learned.json
```

There is no Settings row and no command for this today. Some refusal messages point at `/settings → Permissions`; the action is not there.

## Tune the danger banner

`~/.sypi/permissions/<ruleset>.guard.json` changes which command-guard patterns raise `DANGEROUS` on a prompt:

```json
{
  "disabled": ["rm-recursive-home"],
  "custom": [{ "id": "no-terraform", "pattern": "terraform apply*" }]
}
```

A `custom` pattern is a command glob, and a hit on one denies the command outright — you wrote it down, so SyPi treats it as a decision.

A `disabled` id only quietens the prompt. It cannot switch off the safety floor on a command an allow rule passes. It does affect the approval posture's fast path, which requires the guard to report nothing, so disabling an id can let a command through unattended under `autopilot`. Leave the built-in ids enabled.

## If a ruleset file is malformed

SyPi refuses tool calls rather than running on a ruleset it cannot read. The refusal names the file and the line:

```
sypi permissions: permission ruleset "/Users/me/.sypi/permissions/work.jsonl" line 4 is invalid:
expected valid JSON - fix or remove the line - fix or remove the malformed permission policy, then retry
```

Fix or delete the line. Deleting the whole file makes the ruleset empty, which means every call asks — it does not mean every call is allowed.

## Next

- [Choose what the agent may do](choose-what-the-agent-may-do.md) — set the approval posture that decides what never reaches a rule
- [Approve or deny a tool call](../session/approve-or-deny-a-tool-call.md) — what each prompt answer saves, and the safety floor a rule cannot lift
- [Extension catalog](../reference/extension-catalog.md) — the tool each extension registers, which is what a rule's `tool` key names
