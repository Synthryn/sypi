# Check what is broken

`/doctor` reads this machine and names what is failing quietly: credentials, MCP servers, profile files, the filesystem sandbox, and the scratch tree.

```
/doctor
```

The health check opens a board with one row per group. The worst result inside a group sets the group's word.

```
Runtime - ok               4 checks
Connectivity - warning     no credentials in the active profile (run the provider OAuth logins on this box); no cheap provider authed — offline capture/dream passes will no-op
Workspace - warning        no index built yet
Optional features - ok     2 checks
```

Press `enter` on a group to read the checks inside it.

## What the health check costs

Nothing. Every check reads and none writes. No check calls a model, so a run costs no tokens. Run it as often as you want.

The checks are bounded. The scratch walk stops at 100,000 entries. A binary lookup searches `PATH` and starts no process.

## Move around the board

| Key                       | What it does                            |
| ------------------------- | --------------------------------------- |
| `up` `down`, or the wheel | move between groups                     |
| `enter`, or a click       | open the selected group                 |
| `esc`                     | close the board, or return from a group |
| `pgup` `pgdn`             | scroll a long group                     |

The first row is `recheck diagnostics`. Select it to read the facts again without closing the board. Its description says what it does: `read current runtime facts again; no configuration is changed`.

The board legend repeats the keys: `↑↓/wheel move  enter/click inspect  esc close`.

## Read one group

Open `Connectivity`:

```
warning: provider auth
  no credentials in the active profile (run the provider OAuth logins on this box)
warning: background LLM (capture/dream)
  no cheap provider authed — offline capture/dream passes will no-op
  tried: kimi-coding, minimax, xai, openrouter
  next: sign in to one listed provider or leave background passes disabled
ok: background LLM failures
  none recorded this session
ok: MCP servers
  none configured in the active profile
```

A line that starts with `next:` is the action. Do that one first.

## What each check reads

| Check                            | Group             | What it reads                                                          | It warns when                                                                                     |
| -------------------------------- | ----------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `runtime`                        | Runtime           | product name, version, current directory, active profile, state path   | never — it always reports `ok`                                                                    |
| `profile / state parse`          | Runtime           | `~/.sypi/state.json` and every `~/.sypi/profiles/*.json`               | it fails when `state.json` or a profile file does not parse                                       |
| `profile config`                 | Runtime           | the active profile file, as written                                    | a value is invalid, or a name points at nothing on disk                                           |
| `filesystem sandbox`             | Runtime           | the platform's sandbox support and the profile `sandbox` block         | the profile asks for a sandbox this platform does not provide                                     |
| `provider auth`                  | Connectivity      | `~/.sypi/profiles/<name>/auth.json` and the active profile model store | the profile holds no credential; it fails when every credential is invalid or the file is corrupt |
| `background LLM (capture/dream)` | Connectivity      | the active profile auth store against the cheapest-first provider list | no listed provider has a valid credential                                                         |
| `background LLM failures`        | Connectivity      | the failure ring this session recorded in memory                       | one or more background calls failed                                                               |
| `MCP servers`                    | Connectivity      | the `mcp` block of the active profile                                  | a stdio server's command is not on `PATH`, or an entry is malformed                               |
| `verification gate`              | Workspace         | the check command discovered for the current directory                 | no gate is found                                                                                  |
| `scratch dir`                    | Workspace         | `~/.sypi/profiles/<name>/scratch/`                                     | the tree is larger than 512 MB                                                                    |
| `codegraph index`                | Workspace         | `~/.sypi/codegraph/<project-slug>.json`                                | no index exists, or the index is older than 24 hours                                              |
| `agent roster`                   | Workspace         | agent definitions, and the live tool names the session registered      | a roster file names a tool or profile that does not exist                                         |
| `extension packages`             | Optional features | the installed extension package directories                            | the directory cannot be read                                                                      |
| `rtk proxy binary`               | Optional features | the profile's `rtk.binary`, default `rtk`, on `PATH`                   | the binary is not found, so `bash` runs unproxied                                                 |

## The text report

Without a board — a headless run, or a host with no interactive surface — `/doctor` prints one block instead:

```
sypi doctor — WARN
provider auth: no credentials in the active profile (run the provider OAuth logins on this box)
background LLM (capture/dream): no cheap provider authed — offline capture/dream passes will no-op
    tried: kimi-coding, minimax, xai, openrouter
    next: sign in to one listed provider or leave background passes disabled
codegraph index: no index built yet
    next: run codegraph once, or enable profile codegraph.autoIndex
runtime: sypi 0.4.0 · cwd ~/project · profile work · state ~/.sypi/state.json · 5 profile(s) parse cleanly · all settings valid · off — bash writes run with no kernel boundary (no `sandbox` block, or mode off)
capabilities: sypi-doctor loaded · 52 extension packages installed · rtk on PATH · none configured in the active profile · 14 agent definitions · 32 live tools
providers: none recorded this session
workspace: npm run check · 0 B across 0 session dir(s)
```

Healthy checks collapse into the four lines `runtime`, `capabilities`, `providers`, and `workspace`. A warning or a failure keeps its own line and its detail lines.

The first word after `sypi doctor` is the worst result across every check: `OK`, `WARN`, or `FAIL`. Each line starts with a status glyph from a Nerd Font. The blocks on this page leave the glyphs out.

## What the `profile config` check reports

This check reads the active profile file directly, so a bad value inside a block still shows.

Five values are checked against the set they accept:

| Field                 | Accepted                          | Value used when yours is invalid |
| --------------------- | --------------------------------- | -------------------------------- |
| `approval.posture`    | `suggest`, `copilot`, `autopilot` | `"suggest"`                      |
| `sandbox.mode`        | `off`, `shadow`, `enforce`        | `"off"`                          |
| `loopguard.budgetUsd` | a positive number of US dollars   | off, no spend cap                |
| `plan.minSteps`       | a whole number, zero or more      | `3`                              |
| `scratch.ttlDays`     | a positive number of days         | `7`                              |

Three names are checked against what is on disk. A name with no match reads like this:

```
permissions ruleset "team" not found (sypi/permissions/team.jsonl) — commands fall through to ask
theme "solarized" not found (sypi/themes/solarized.json) — statusline uses the default theme
extensions.enabled "sypi-scop" — no such extension (typo? it never loads)
```

An unknown top-level key is reported and never fails the check. Unknown keys stay legal so a profile written for a newer build still loads.

## If provider auth reports no credentials

The check reads the active profile's credential store, normally
`~/.sypi/profiles/<name>/auth.json`, and its model configuration. It does not
fall back to another profile or to the legacy root `auth.json`. Sign in again
after switching profiles if the selected profile has no credentials.

Confirm a sign-in from the command line instead:

```bash
sypi auth list
```

```
No stored credentials
```

A machine with a sign-in prints one line per provider. If it prints the line above and you expected a provider, read [Connect a model provider](../start/connect-a-model.md).

## If a check names a binary that is not on PATH

Both `rtk proxy binary` and `MCP servers` test a command by looking for it on `PATH`. Confirm the same answer in your shell:

```bash
command -v rtk
```

A found binary prints its path. A missing one prints nothing and exits non-zero.

Install the binary, or remove what asks for it. For an MCP server, set `enabled` to `false` in the profile's `mcp` block.

## If codegraph reports no index

The code graph is optional. The check reports `no index built yet` on any project that has never been indexed. Ignore it unless you use the `codegraph` extension.

## If /doctor is not a command

The health check is a core extension, so no install is needed. A profile can still gate it out. Read [A command or extension is missing](an-extension-or-command-is-missing.md).

## Next

- [SyPi will not start](sypi-will-not-start.md) — read a failed start, and get a log out of it.
- [The model will not answer](the-model-will-not-answer.md) — credentials, rate limits, and slow turns.
- [A command or extension is missing](an-extension-or-command-is-missing.md) — why a slash command or a tool is not there.
