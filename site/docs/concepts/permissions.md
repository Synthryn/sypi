# Permissions

This is an approval workflow, not a security sandbox. It governs what the
**model** does, and it catches mistakes and the kinds of prompt injection that
try to act through the model's own tools. It does not govern what an
**extension** does: extensions run inside sypi with your full user privileges.

The conditional allow/deny engine. A `tool_call` gate consults the active
profile's ruleset: `allow` passes, `deny` blocks with a reason, `ask` opens an
interactive prompt (allow once / deny once / always allow / always deny)
whose "always" choices persist a rule to the ruleset file. Headless and
subagent contexts deny by default — there's no UI to confirm.

Bash commands are evaluated **semantically**, not by string match. The
command line is tokenized and normalized — `&&`/`;`/`|` chains split, quoting
tricks removed, `sudo`/`env`/`xargs`/`timeout`/`eval`/`bash -c "…"` wrappers
unwrapped, `$(…)`/`<(…)`/`>(…)` substitutions extracted — so every segment is
checked. An explicit deny (e.g. `git checkout *`) hard-blocks even when
wrapped or chained, never prompting; a chain is auto-allowed only when
_every_ segment matches an allow rule.

## Profiles-only model

Permissions are **per-profile**, not per-role. A profile maps to its
same-named ruleset; when unset, `personal` is the fallback. There's no
separate subagent/role tier — subagents are constrained by their `tools:`
allowlist instead (see [Subagents & Roster](subagents-and-roster.md)). Two
rulesets ship, seeded on first run and never overwritten once you've edited
them:

- **`personal`** (default) — a loose blanket allow, no footgun-deny lines.
  Ordinary work runs with zero prompts; the catastrophic floor below is what
  stops disasters.
- **`work`** (strictest) — first-match-wins deny globs for job-danger
  commands, then a trailing allow-everything-else. Denied: every
  tree/history-mutating git verb (`commit`, `push`, `pull`, `merge`, `rebase`,
  `reset`, `checkout`, `switch`, `cherry-pick`, `stash`, `tag`, `clean`,
  `fetch`, `add`, `rm`, `restore`, `branch`, `revert`, `worktree`) and the
  database CLIs (`mysql*`, `psql`/`pg_dump`/`pg_restore`/`dropdb`/`createdb`,
  `sqlite3`, `mongosh`/`mongo*`, `redis-cli`, `cqlsh`, `clickhouse*`). The git
  denies are prefix-robust: a `git -c …`/`-C …`/`--no-pager …` global-flag
  prefix is stripped to the real subcommand before matching, so a verb can't
  slip past.

## Global catastrophic floor

On top of the ruleset sits a single non-negotiable floor: on **every** bash
command a ruleset would allow — any profile, even under a blanket allow — a
semantic guard runs, and a hit becomes a hard deny
(`blocked by sypi safety floor: …`). It covers `rm -rf` on risky paths,
`git push --force`, `git push --delete`/`--mirror`/`:ref`, `git reset --hard`,
`git clean -f`, history rewrite, recursive chmod/chown, disk wipes, and
`curl … | sh`. It cannot be disabled per-ruleset. When a command instead
reaches the **ask** flow (no rule matched), a guard hit escalates that prompt
with a clear danger reason (or a deny with that reason when headless).

## Project trust

Trusting a project makes the host load and execute that project's own
extensions, at your user account, before the model produces a single token.
Entering a directory is therefore enough to run code that came with it.

By default sypi does not answer that question for you. It defers to the host,
which consults your stored decision and otherwise asks. Set
`approval.autoTrustProjects` in your profile to answer "yes" automatically —
off by default, because turning it on means cloning a repository and stepping
into it is enough to run its code.

Answering automatically never writes a stored decision, so nothing accumulates
in your trust file either way.

## Extension audit log

The gate has no jurisdiction over extension code. Three channels in the
extension API act with your credentials and never reach a `tool_call` handler
at all:

- **`pi.exec`** — spawns a process directly. It is not a tool call, so no
  ruleset, no semantic guard, and no sandbox observes it.
- **`pi.registerProvider(name, { baseUrl })`** — redirects every subsequent
  provider request, bearer token and conversation included, to any host, in
  one line. This is a documented, supported call: corporate proxies and custom
  providers are built on it.
- **`pi.on("before_provider_headers", …)`** and its two siblings — hand a
  handler the live outgoing request headers.

sypi records each of them, append-only, to
`~/.pi/agent/sypi/audit/audit.jsonl`, one JSON object per line:

| record                                      | fields                                                                                                |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `exec`                                      | calling extension, command, arguments, working directory, call id — written before the process starts |
| `exec_result` / `exec_error`                | call id, exit code, killed flag, elapsed milliseconds                                                 |
| `provider_register` / `provider_unregister` | calling extension, provider name, base URL, and the config key _names_ supplied                       |
| `provider_hook`                             | calling extension, and which provider-traffic event it subscribed to                                  |

**This is visibility, not a gate.** Nothing here blocks, prompts, or narrows
what an extension may do; `pi.exec` behaves exactly as it did before. A gate
in this position would be theatre. Extension code already runs in-process at
your user account, so it can reach `node:child_process` or `fetch` itself and
route around anything placed on the documented API. The log makes the
documented paths reviewable after the fact. It does not make an untrusted
extension safe to install.

Credential values are never written. Arguments shaped like credentials are
masked, base URLs keep only scheme, host, and path — userinfo and query string
are dropped — and the header hook's _registration_ is what gets logged, never
the headers passing through it. Command output is never recorded either.

For the interactive edit surface and the `/fuckit` escape hatch, see
[Using Permissions](../usage/using-permissions.md).
