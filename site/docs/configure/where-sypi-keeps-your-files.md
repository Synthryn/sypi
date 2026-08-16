# Where SyPi keeps your files

Every file SyPi owns lives under one directory. This page names each path and says what it holds.

```bash
ls ~/.sypi/
```

```
profiles  settings.json  state.json
```

A new install holds less than that. SyPi creates a path the first time it needs it.

## Move the state directory

Set `SYPI_CODING_AGENT_DIR` to a path of your own:

```bash
export SYPI_CODING_AGENT_DIR=~/work/sypi-state
sypi
```

Everything on this page moves with it. Read the current path from the health check:

```
/doctor
```

The `runtime` line reports `state ~/.sypi/state.json`.

SyPi creates the directory with mode `0700`, so only your account can read it.

## Nothing is written into your repository

SyPi writes only under the state directory. The one path it reads inside a repository is
`<project>/.sypi/`. The project owner creates this path, and SyPi opens it only while the project
is trusted.

## The files you edit

| Path                           | Holds                                                 |
| ------------------------------ | ----------------------------------------------------- |
| `settings.json`                | machine and terminal preferences shared by profiles   |
| `profiles/<name>.json`         | one profile's authority and working defaults          |
| `profiles/<name>/auth.json`    | that profile's provider credentials, mode `0600`      |
| `profiles/<name>/models.json`  | that profile's model overrides                        |
| `profiles/<name>/permissions/` | that profile's rulesets, learned state, and guards    |
| `keybindings.json`             | your key rebindings; SyPi never creates this file     |
| `compaction.json`              | per-model compaction cut points                       |
| `redact-allowlist.json`        | values and patterns secret masking should leave alone |
| `themes/<name>.json`           | a theme you wrote                                     |
| `skills/<name>/SKILL.md`       | a skill you wrote or installed                        |
| `subagents/roster/<name>.md`   | a subagent definition                                 |
| `ext/index.json`               | your copy of the installed extension catalog          |

## The files SyPi owns

Change these only when a page tells you to.

| Path                                      | Holds                                                               |
| ----------------------------------------- | ------------------------------------------------------------------- |
| `state.json`                              | the global active-profile pointer and migration flags               |
| `skill-origins.json`                      | where each installed skill came from                                |
| `audit/audit.jsonl`                       | every authority decision, and what each extension did               |
| `logs/sandbox-bypass.log`                 | every command run with the `YOLO ` prefix                           |
| `cache/sessions.json`                     | derived summaries for session listing                               |
| an explicitly supplied legacy `auth.json` | caller-owned compatibility credentials, not the normal profile path |

## The directories that grow

| Path                                           | Holds                                                                       |
| ---------------------------------------------- | --------------------------------------------------------------------------- |
| `profiles/<name>/sessions/--<project path>--/` | one JSONL file per session in that folder                                   |
| `compaction/segments/<id>/`                    | detail compaction dropped, when `compaction.segments` is on                 |
| `profiles/<name>/scratch/`                     | per-session throwaway workspaces                                            |
| `npm/node_modules/`                            | extensions installed from npm                                               |
| `git/<host>/<path>/`                           | extensions installed from git                                               |
| `bundled-extensions/`                          | the core extension set, written out on the first start of a compiled binary |
| `tmp/`                                         | short-lived working files                                                   |

A session directory name is the project's absolute path with the leading separator removed, every
`/`, `\`, and `:` replaced by `-`, and `--` wrapped around it. Two checkouts of one repository at
different paths get different directories.

## Where an extension keeps its state

An extension gets one directory named after itself, created `0700`:

```
~/.sypi/<domain>/
```

State an extension scopes to one project goes one level deeper:

```
~/.sypi/<domain>/<project-slug>/
```

`<project-slug>` is the folder's own name, a hyphen, and the first eight hex digits of the SHA-256
of its absolute path, such as `app-3f2a91c7`. Two checkouts of one repository never share state.

Domains in the shipped set include `memory`, `checkpoints`, `subagents`, `reports`, `atlassian`,
`tasks`, `web`, `survey`, `slop`, `swagger`, `scheduler`, `openrouter`, `plumber`, and `mysql`.

## Back up your data

Copy the whole directory:

```bash
cp -R ~/.sypi ~/.sypi.backup
```

That is one copy of your profiles, profile permission rulesets, profile
sessions, checkpoints, subagent roster, and profile credentials.

**The copy holds live credentials.** Profile `auth.json` files store values as
plain text, and file permissions are the only protection. Do not put the copy
somewhere other people can read.

## Delete the data

```bash
rm -rf ~/.sypi
```

That deletes everything on this page. There is no undo. Delete one profile's
stored credentials with:

```bash
rm ~/.sypi/profiles/trusted/auth.json ~/.sypi/profiles/trusted/models.json
```

Environment credentials and credentials held by an external keyring are not
removed by this command.

## If a file will not parse

SyPi skips a malformed file and reports it as a startup diagnostic rather than failing the session.
A seeded file is written again on the next start once you delete it, so deleting a broken
`profiles/work.json` is a valid repair.

A malformed permission ruleset is the exception. SyPi refuses tool calls rather than deciding on a
ruleset it cannot read.

## Next

- [Change a setting](change-a-setting.md): what belongs in `settings.json` and what belongs in a profile
- [Update or remove SyPi](../start/update-and-remove.md): what an update does to these files
- [Security](../about/security.md): what protects the credential store, and what does not
