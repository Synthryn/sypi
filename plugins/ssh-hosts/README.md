# SSH hosts

Work on remote machines from SyPi, through the system `ssh` you already have.

- **Tools** (each separately consented by the host, like any plugin tool): `ssh.hosts`, `ssh.exec`,
  `ssh.read`, `ssh.ls`, `ssh.upload`, `ssh.download`.
- **`/ssh` panel**: your hosts, approval, reachability, added hosts, limits and the most recent commands.

## Install

```sh
sypi --plugin install ssh-hosts
```

Or open `/plugins` in a session, choose **SSH hosts**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## Hosts

The list is every concrete `Host` entry in `~/.ssh/config` (and files it `Include`s; wildcard,
negated and `Match` entries are not hosts) plus hosts you add in the panel
(`[alias] [user@]host[:port]`). A config host is reached by its alias, so `ProxyJump`, keys and
every other option in your config apply. An added host with the same alias as a config host is ignored.

## Approval

A host is unusable until you approve it in `/ssh` (the model cannot approve). **Approve** in the list opens
all that `ssh -G` resolves for the host: host name, user, port, ProxyJump, ProxyCommand, the other programs ssh
would run or load on this computer (`Match exec`, KnownHostsCommand, ...), and the same for each jump host.
**Approve** below that text allows exactly what it says, once you have read to its end. The approval is
remembered per host per profile; `Match` blocks and included files count, so if anything in that text changes,
even between reading and pressing, the host needs approval again. The first tool call on an unapproved host
fails with instructions and puts "<host> wants to run: ..." in the panel. Revoke any time; removing an added
host forgets its approval.

## Tools

| Tool           | Input                                                                                                     | Result                                                                                         |
| -------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `ssh.hosts`    | none                                                                                                      | alias, target, source, approved, last used. Contacts nothing.                                  |
| `ssh.exec`     | `host`, one of `command` (remote shell text) or `argv` (quoted for you), optional `cwd`, `timeoutSeconds` | host, command, `exitCode`, `signal`, `stdout`, `stderr`, `truncated`, `timedOut`, `durationMs` |
| `ssh.read`     | `host`, `path`, optional `startLine`/`lineCount`, `maxBytes`                                              | content (byte capped), `truncated`, `exitCode`, `stderr`                                       |
| `ssh.ls`       | `host`, optional `path`, `maxEntries`                                                                     | entries (`file` or `dir`), `truncated`                                                         |
| `ssh.upload`   | `host`, absolute `localPath`, `remotePath`                                                                | bytes moved, `exitCode`, `stderr`                                                              |
| `ssh.download` | `host`, `remotePath`, absolute `localPath`                                                                | bytes moved, `exitCode`, `stderr`                                                              |

A command that exits non-zero is a normal result (`exitCode`); `255` is ssh itself failing (unreachable
host, rejected key, unknown host key). Output is capped while it is read, stdout and stderr separately.

## Address kind

- `@ssh-hosts` lists the known hosts with their target and whether each is approved.
- `@ssh-hosts/<host>/<path>` reads a remote file as text. A path is absolute unless it is `~` or starts
  with `~/` (the remote home), so `@ssh-hosts/web/etc/hosts` is `/etc/hosts` and
  `@ssh-hosts/web/~/notes.txt` is in the home folder. The file is cut at the `maxOutput` setting (at
  most 20000 bytes, one host frame).
- `@ssh-hosts/<host>/` and any path that is a folder (`@ssh-hosts/web/etc/`, or without the slash)
  list that folder one level, folders with a trailing `/`.
- Writing `@ssh-hosts/<host>/<path>` creates or replaces a remote text file with the written content
  (through the `address-write` tool, only when model writes are on). The parent folder must exist, an
  existing file keeps its mode, and anything that is not a regular file is refused. The content is sent
  on standard input, so quotes and `$` reach the file unchanged.

Reads and writes use the same host rules as the tools: the host must be known and approved in `/ssh`
first, and an unapproved host runs nothing (a read answers with the refusal text, a write fails with
the reason). No new host, destination or consent is involved; `address-write` asks like `ssh.exec` does.

## What ssh is told

`ssh -T -o BatchMode=yes -o ConnectTimeout=N -o ClearAllForwardings=yes [-p port] -- <destination> <command>`

- `BatchMode=yes`: passwords, passphrase prompts and host-key questions are never asked; they fail.
  Trust a new host key once from your own terminal.
- No agent forwarding flag is ever added; only what your ssh config says applies.
- Standard input is closed; the destination follows `--`, so it can never be read as an option.
- `ssh.read` and `ssh.ls` run a fixed POSIX script (`sh -c`) with the path single-quoted.

## File transfer

`ssh.upload` and `ssh.download` copy one regular file through the system `scp` (`BatchMode`, no
forwarding, the host after `--`). Each transfer asks for approval, and only an approved host is used.
A local file outside the workspace and the plugin data folder, or under a hidden file or folder of your
home (symlinks resolved), replacing an existing file, or a `..` in a path, makes SyPi show a confirmation dialog to you; the
model cannot answer it, and declining refuses the transfer. A transfer is refused before anything
moves when the remote path has spaces, shell or glob characters or control characters, when the
local path is not absolute, when the source is missing or not a regular file, or when the file is larger than
`maxTransferMb`. scp runs in SFTP mode (`-s`, OpenSSH 8.7 or newer; older scp fails). A download goes to a
temp file beside the target, is size-checked on the bytes received (scp is killed and the temp file
deleted as soon as it outgrows the cap), then renamed into place. An upload checks the local size
before the file is read, so a file that grows during the transfer is not re-checked.

## Settings

Type `<name> <value>` in the panel's setting box. An empty value resets text settings.

| Name             | Default | Meaning                                                                                                                            |
| ---------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `sshPath`        | `ssh`   | executable (a bare name is looked up on `/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin`)                                          |
| `scpPath`        | `scp`   | executable for transfers, looked up like `sshPath`                                                                                 |
| `maxTransferMb`  | `10`    | largest file a transfer may move (1-1024 MB)                                                                                       |
| `configPath`     | empty   | alternate ssh config file instead of `~/.ssh/config`                                                                               |
| `agentSocket`    | empty   | `SSH_AUTH_SOCK` for ssh; wins over the agent below                                                                                 |
| `useAgent`       | off     | `on` lets ssh use the agent socket SyPi was started with (the panel button does the same)                                          |
| `multiplexing`   | on      | reuse one connection per host for 60 s (`ControlMaster`, sockets in `/tmp/sypi-ssh-<uid>`); Control options in your ssh config win |
| `connectTimeout` | 10      | seconds, 1-120                                                                                                                     |
| `execTimeout`    | 30      | default command timeout, 1-600                                                                                                     |
| `maxTimeout`     | 300     | ceiling for a requested `timeoutSeconds`, 1-600                                                                                    |
| `maxOutput`      | 16000   | stdout bytes returned, 1000-20000                                                                                                  |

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
