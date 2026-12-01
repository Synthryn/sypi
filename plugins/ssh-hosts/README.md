# Remote hosts (ssh-hosts)

Work on remote machines from SyPi, through the system `ssh` you already have.

- **Tools** (each separately consented by the host, like any plugin tool): `ssh.hosts`, `ssh.exec`,
  `ssh.read`, `ssh.ls`.
- **`/ssh` panel**: your hosts, approval, reachability, added hosts, limits and the most recent commands.

## Hosts

The list is every concrete `Host` entry in `~/.ssh/config` (and files it `Include`s; wildcard,
negated and `Match` entries are not hosts) plus hosts you add in the panel
(`[alias] [user@]host[:port]`). A config host is reached by its alias, so `ProxyJump`, keys and
every other option in your config apply. An added host with the same alias as a config host is ignored.

## Approval

A host is unusable until you approve it in `/ssh` (the model cannot approve). Approval is remembered
per host per profile and is bound to the host's target (`user@hostname:port`): if the config entry is
re-pointed the host needs approval again. The first tool call on an unapproved host fails with
instructions and puts "<host> wants to run: ..." in the panel. Revoke any time; removing an added host
forgets its approval.

## Tools

| Tool        | Input                                                                                                     | Result                                                                                         |
| ----------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `ssh.hosts` | none                                                                                                      | alias, target, source, approved, last used. Contacts nothing.                                  |
| `ssh.exec`  | `host`, one of `command` (remote shell text) or `argv` (quoted for you), optional `cwd`, `timeoutSeconds` | host, command, `exitCode`, `signal`, `stdout`, `stderr`, `truncated`, `timedOut`, `durationMs` |
| `ssh.read`  | `host`, `path`, optional `startLine`/`lineCount`, `maxBytes`                                              | content (byte capped), `truncated`, `exitCode`, `stderr`                                       |
| `ssh.ls`    | `host`, optional `path`, `maxEntries`                                                                     | entries (`file` or `dir`), `truncated`                                                         |

A command that exits non-zero is a normal result (`exitCode`); `255` is ssh itself failing (unreachable
host, rejected key, unknown host key). Output is capped while it is read, stdout and stderr separately.

## Address kind

`@ssh-hosts/<host>/<path>` reads a remote file as text (a path is absolute unless it starts with `~/`,
so `@ssh-hosts/web/etc/hosts` is `/etc/hosts` and `@ssh-hosts/web/~/notes.txt` is in the home folder). It is `ssh.read` behind a read-only `address` tool: the
host must be known and approved, the file is cut at the `maxOutput` setting (at most 20000 bytes, one
host frame), and a refusal comes back as the text. No new host, destination or consent is involved.

## What ssh is told

`ssh -T -o BatchMode=yes -o ConnectTimeout=N -o ClearAllForwardings=yes [-p port] -- <destination> <command>`

- `BatchMode=yes`: passwords, passphrase prompts and host-key questions are never asked; they fail.
  Trust a new host key once from your own terminal.
- No agent forwarding flag is ever added; only what your ssh config says applies.
- Standard input is closed; the destination follows `--`, so it can never be read as an option.
- `ssh.read` and `ssh.ls` run a fixed POSIX script (`sh -c`) with the path single-quoted.

## Settings

Type `<name> <value>` in the panel's setting box. An empty value resets text settings.

| Name             | Default | Meaning                                                                                   |
| ---------------- | ------- | ----------------------------------------------------------------------------------------- |
| `sshPath`        | `ssh`   | executable (a bare name is looked up on `/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin`) |
| `configPath`     | empty   | alternate ssh config file instead of `~/.ssh/config`                                      |
| `agentSocket`    | empty   | `SSH_AUTH_SOCK` for ssh; wins over the agent below                                        |
| `useAgent`       | off     | `on` lets ssh use the agent socket SyPi was started with (the panel button does the same) |
| `connectTimeout` | 10      | seconds, 1-120                                                                            |
| `execTimeout`    | 30      | default command timeout, 1-600                                                            |
| `maxTimeout`     | 300     | ceiling for a requested `timeoutSeconds`, 1-600                                           |
| `maxOutput`      | 16000   | stdout bytes returned, 1000-20000                                                         |

## Limits

- The plugin process does not inherit your shell environment (no `PATH`, no `SSH_AUTH_SOCK`). Key
  files, `IdentityAgent` in ssh config and macOS `UseKeychain` work. Keys held only in your SSH agent
  fail with `Permission denied (publickey)` until you press **Use my SSH agent** in `/ssh` (setting
  `useAgent`, off by default). SyPi then gives ssh the agent socket it was itself started with
  (`SSH_AUTH_SOCK`); the host offers that one value to this plugin only, and the plugin never passes it
  to ssh before you agree. With no socket in SyPi's environment the panel says so; set `agentSocket`
  to a socket path instead.
- A call that fails before anything ran on the remote host (the settings cannot be read, `ssh` cannot
  be started) is reported as refused, with the reason. Only a failure after ssh started leaves the
  outcome unknown.
- A tool call lives inside the host's tool deadline (currently 10 seconds including start-up); the
  command timeout is clamped to what is left of it, so long jobs need to be started in the background
  on the remote (`nohup ... &`) and polled.
- `ControlMaster` sockets in your config are honoured; the call returns when ssh exits even if a
  multiplexer keeps running.
- No file upload/download, ssh:// URLs, port forwarding, interactive sessions or `ssh-agent` management.
- This is full-user-access process code, not a sandbox: an approved host runs whatever command the
  model sends, with your keys. Approve only hosts you would hand to that model.

## Build and install

```
pnpm install --offline --ignore-workspace --ignore-scripts --lockfile=false
pnpm run build && pnpm run pack
```

Review the resulting `sypi-ssh-hosts-0.1.0.tgz` with the ordinary plugin installer.
