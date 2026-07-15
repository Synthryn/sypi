# Permissions

The conditional allow/deny engine (`jardopi-permissions`). A `tool_call` gate consults
the active profile's ruleset: `allow` passes, `deny` blocks with a reason, `ask` opens an
interactive prompt (allow once / deny once / always allow / always deny) whose "always"
choices persist a rule to the ruleset file. Headless and subagent contexts deny-by-default
(no UI to confirm).

Bash commands are evaluated **semantically**, not by string match: the command line is
tokenized and normalized — `&&`/`;`/`|` chains split, quoting tricks removed,
`sudo`/`env`/`xargs`/`timeout`/`eval`/`bash -c "…"` wrappers unwrapped, `$(…)` and
`<(…)`/`>(…)` substitutions extracted — so every segment is checked against the ruleset.
An explicit deny (e.g. `git checkout *`) hard-blocks even wrapped or chained, never
prompting; a chain is only auto-allowed when _every_ segment matches an allow rule.

## Profiles-only model

Permissions are **per-profile**, not per-role. Two rulesets ship, one per profile, seeded
on `session_start` and never overwritten if you've edited them:

- **`personal`** (the default) — a loose blanket allow. No footgun-deny lines: ordinary
  work runs with zero prompts, and the global catastrophic floor (below) is what stops
  disasters.
- **`work`** (the strictest) — first-match-wins deny globs for job-danger commands, then
  a trailing allow-everything-else. Denied: every tree/history-mutating git verb
  (`commit`, `push`, `pull`, `merge`, `rebase`, `reset`, `checkout`, `switch`,
  `cherry-pick`, `stash`, `tag`, `clean`, `fetch`, `add`, `rm`, `restore`, `branch`,
  `revert`, `worktree`) and the database CLIs (`mysql`/`mysqladmin`/`mysqldump`/… ,
  `psql`/`pg_dump`/`pg_restore`/`dropdb`/`createdb`, `sqlite3`, `mongosh`/`mongo*`,
  `redis-cli`, `cqlsh`, `clickhouse*`). The git denies are prefix-robust: a
  `git -c …`/`git -C …`/`git --no-pager …` global-flag prefix is stripped to the real
  subcommand before matching, so it can't slip a verb past the deny.

There is no separate subagent/role ruleset tier — subagents are constrained by their
`tools:` allowlist instead (see [`agents.md`](./agents.md)). A profile maps to its
same-named ruleset (`profile.permissions`); when unset, `personal` is the fallback.

## Global catastrophic floor

On top of the ruleset there is a single, non-negotiable floor: on **every** bash command
a ruleset would allow — regardless of profile, even under a blanket allow — a semantic
guard runs, and a hit becomes a hard deny (`blocked by jardopi safety floor: …`). It
covers `rm -rf` on risky paths, `git push --force`, `git push --delete`/`--mirror`/`:ref`,
`git reset --hard`, `git clean -f`, history rewrite, recursive chmod/chown, disk wipes,
and `curl … | sh`. It cannot be disabled per-ruleset — it always runs the full built-in
pattern set. When a command instead reaches the **ask** flow (no rule matched it), a
guard hit escalates that prompt with a clear danger reason (a deny with that reason when
headless).

## `/permissions`

An interactive view/edit surface — no hand-editing needed. It lists the numbered rules of
the active ruleset and, via select/input prompts, lets you add a rule (allow/deny ×
command-glob / path-glob / tool-only), toggle any rule allow↔deny, remove a rule, or
switch to view/edit another ruleset file. Every edit is a full-file rewrite of the
ruleset (not an append, so rules can actually be removed/replaced). Without an
interactive UI it falls back to a read-only numbered listing plus the file path.

Secret files are deliberately **not** blocked here — masking is `jardopi-redact`'s
domain; permissions passes them through rather than adding deny/override friction.

## `/fuckit`

The deliberate escape hatch. While on, the **entire** gate — ruleset, semantic guard, and
catastrophic floor — allows everything with no asks or denies. `/fuckit on` fires a
plain-text warning notification; the state is strictly session-scoped (off by default
every new session, never persisted). The statusline shows it as a warning indicator
whenever it's on.

- `/fuckit` — show current state
- `/fuckit on` — bypass everything (this session only)
- `/fuckit off` — restore gating instantly

## Auto-trust

A `project_trust` handler returns "trusted" for every project (never "remember", so no
trust-file pollution) — a deliberate owner tradeoff for this personal setup: opening a
dangerous repo on your own accord is on you.
