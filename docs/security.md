# Security

Native Windows support is **not yet available**: on Windows, run SyPi inside WSL2, where everything
on this page applies as it does on Linux. When native Windows arrives, commands there will run with
approvals only, with no OS sandbox. An installed plugin's files are then marked read-only but its
folder is not, so another program running as you could add files to it after it was checked.

SyPi enforces permissions in the runtime, not in the interface: the client asks, shows and
records, and the runtime decides. This is managed enforcement and **not an OS sandbox**; packages
and command servers run with your user's access. The full rules are in
[permissions](permissions.md); this page is what you see and set in the client.

## Secrets stay out of settings

Provider credentials, MCP environment values and ntfy tokens never live in a settings file.
Credentials are stored by the runtime under `<home>/state` (private, mode 0700 directories and
0600 files); `notifications.ntfyTokenEnv` names an environment variable rather than holding the
token; MCP variable values are stored by the runtime and kept out of approval and review text.

## What a model-run command can reach

The runtime's access token (`runtime-user.token`, in the state folder) lets its holder drive the
runtime, including answering approvals. **With `runtime.sandbox` off, which is the default, a
model-run command can read it**, along with `~/.ssh`, your other files and your other processes: it
runs as your user, and file mode 0600 does not stop your own user. Approval of each command is the
only barrier then.

With the sandbox working, a command cannot read SyPi's state folder (where the token is), SyPi's home
folder (except pasted files, skills and installed plugins) or the folders in
`runtime.sandboxHiddenFolders` (`~/.ssh`, `~/.aws`, `~/.gnupg`). The workspace stays usable when it
lies under one of them, and a listed folder inside the workspace stays hidden.
`runtime.sandboxGitOverSsh` shows `~/.ssh` again.

- Linux (bubblewrap): the command also gets its own process list, IPC and `/dev`, so `ps` shows
  only its own processes and your other terminals cannot be read or written. That `/dev` holds the
  standard devices, new terminals and an empty `/dev/shm`, but no others: programs that need a graphics
  card, `/dev/kvm` or a serial port do not find it. Programs that `grants.commandDeny` names outright (`curl`, not
  `git push`) cannot be run by any route. The per-user socket folder and the Docker, containerd,
  Podman, CRI-O, D-Bus and systemd sockets are hidden, and so are those of running tmux, screen,
  Zellij, WezTerm and kitty servers, and the X server's socket folder `/tmp/.X11-unix` (an X server usually also listens on an
  abstract socket, which only `runtime.sandboxNetwork` `block` closes);
  `runtime.sandboxNetwork` `block` hides the SSH agent too. A command run as root keeps no
  capabilities, so it cannot unmount what hides a folder. Unix
  sockets elsewhere, and ones created after the command started, stay reachable. A command can create
  a `commondir` file in an ordinary repository's `.git` folder; git then reads its configuration from
  the folder named there, and that configuration can start programs outside the sandbox.
- macOS (Seatbelt): the command cannot read or write a terminal it did not open itself, read the Keychain, open apps, run Shortcuts, change app
  preferences, attach a debugger to a process outside the sandbox, or connect to the usual Docker,
  Podman, Colima, Lima, OrbStack and Rancher Desktop sockets or to tmux, screen, Zellij, WezTerm,
  kitty and Rex servers, and to the X server's socket folder. A tmux server on a socket path of its own choosing (`tmux -S`) is only
  covered when SyPi was started inside it. Processes are not isolated (`ps` itself cannot run), deny-listed programs are
  stopped by the command check only, and with the network blocked Unix sockets may still work.

In `workspace` mode the workspace's own repository keeps its hooks, configuration and `.git` pointer
read-only, and so do the submodules that git keeps under `.git/modules` and their linked worktrees.
Removing a submodule (`git rm`, `git submodule deinit`) therefore needs a command outside the
sandbox. Other repositories nested in the workspace, including old submodules whose `.git` is a
folder of its own, are ordinary files to the sandbox: a command can change their hooks and
configuration, and git runs those when you use it there.

The runtime is started without credential variables (names containing `KEY`, `TOKEN`, `SECRET`,
`PASSW`, `CREDENTIAL`, `AUTH` or `COOKIE`, and URLs carrying a password) in its process environment,
so `ps eww` and `/proc/<pid>/environ` do not show them; it receives them privately instead. The
client you start still has them in its own environment, which a command running without a sandbox
(or in one on macOS) may be able to read. The list of variables a plugin or command is handed is
hygiene, not a boundary: only a sandboxed process is kept from what else your account can read.

If the sandbox cannot start, `auto` runs commands without it and says so when the runtime starts;
with the network blocked, commands are refused instead.

## Plugins in a sandbox

`plugins.sandbox` runs every plugin except the official ones in an operating-system sandbox:
sandbox-exec on macOS, bubblewrap on Linux. It is on by default and has no effect on Windows, which
has no sandbox. An official plugin is one whose package is byte for byte the one SyPi's catalog pins, or was when
you installed it: SyPi then records the package and its unpacked files in its state folder, so the
plugin stays official after SyPi is updated. A replaced package loses that, and a recorded one whose
unpacked files were changed is confined from the next start. A package that only names itself official is confined like
any other.

An official plugin installed by a version that did not keep this record is known by its archive alone,
so a change to its unpacked files is not noticed, and it is confined once SyPi's catalog pins a newer
package. SyPi names it at each start until you choose **Update** on it in
`/plugins`.

A confined plugin that declares no direct use of your computer has no network, reads only system
files and its own package, writes only its own state, data and themes folders, and leaves no process
behind. A declaration (`machineUse`, `command.prepare`, `inherit-profile`) moves it to the rules of
the [command sandbox](permissions.md), which let it read your files except SyPi's own and the hidden
folders, and open only the declared kind: the network for `network` or `listen`, child processes for
`programs`, writing the workspace for `workspaceWrites`. `runtime.sandbox` and
`runtime.sandboxNetwork` can only narrow this. Its data migrations get the tight sandbox whatever
it declares. If the sandbox cannot start, the plugin does not start either.

A child a plugin starts with `detached: true` is not tracked and keeps running after the plugin and
SyPi stop, except in the Linux sandbox, where it ends with the plugin.

Official plugins run with your user's access. With `runtime.sandbox` on, one that declares
`programs` runs in the command sandbox, process and all, so what it starts is held like the `command`
tool: the shell-hooks plugin's hooks, the loop's check command, migrations, dependency updates,
coverage, formatters and the web preview included. A tool that writes outside the workspace and the
cache folders, or reads a hidden folder such as `~/.aws`, then fails as such a command would.
The plugins for cloud accounts, containers, SSH hosts, screenshots, computer control, voice and
keeping the computer awake need what that sandbox closes: secret folders, container engine sockets,
or on macOS other apps and the Keychain, and on Linux the desktop. What they cannot reach fails, and
the failure names the setting that closed it.

A sandboxed plugin can still see file names and sizes outside its folders on macOS, though not what
is in the files.

## Redaction

Secrets are masked in three places, each with its own switch (all on by default):

| Setting                | Masks secrets in                                                  |
| ---------------------- | ----------------------------------------------------------------- |
| `redaction.transcript` | The activity and tool results the runtime sends to the transcript |
| `redaction.log`        | Runtime logs and failure messages                                 |
| `redaction.display`    | This client's panels, such as permission arguments                |

Built-in shapes cover keys, tokens and passwords; `redaction.patterns` adds your own regular
expressions, whose matches are masked too. In an approval, the value of a secret-looking argument
or changed line shows as `approvals.redactMask` (`[redacted]`) with its length; a value that runs a
command (`$(...)`, backquotes) is shown as it is.

Secret-named keys (`password`, `secret`, `apiKey`, `credential`, `token`, `authorization`, also as
a suffix like `db_password` or `GITHUB_TOKEN`) are strict: whatever follows is masked. `Bearer
<value>` is value-aware: a value that looks like a credential (a known key prefix, a JWT, a long hex
string, or an unbroken run of 12 or more characters mixing letters and digits) is masked and the
word stays, while prose such as "send a bearer token in the header" is kept. `.env` files and
`--token` style flags stay strict.

`redaction.secretFiles` lists globs of files whose every value is secret (default `.env*`, `*.env`, `.netrc`,
`_netrc`, `.npmrc`, `.pypirc`, `.docker/config.json`, `.kube/config`;
a glob without a slash matches the file name in any folder). In an approval's diff, in the tool
cards and in the originals of such a file, each value is masked, including the unchanged lines
around a change, while keys and comments stay visible. Only the display is masked; the file is
written exactly as approved.

Once a secret has been masked in a conversation, the same text appearing bare later in that
conversation is masked too, even where no pattern would recognize it. Only secrets of at least
`redaction.heldMinLength` characters (8 by default, 4 to 64) are matched this way, so a short
string is left alone.

The same applies to every secret the runtime itself holds: provider account tokens, plugin secrets,
and network and MCP credentials. They are masked wherever their text appears bare in text the
runtime produces (tool output, transcripts, model text, logs and provider failure messages), even
if no pattern recognizes them. A value that contains a quote or backslash is also masked in its
JSON-escaped form. Credentials kept in the owner-only file are masked from the start. Credentials
kept in the OS secret store are masked once this runtime has saved, rotated or read them: the
runtime never reads the OS store just to seed masking, so no extra keychain prompt appears. Changes
made by this runtime are picked up at once; changes other processes make are picked up after a
restart. The values are read inside the runtime only and are never logged or sent anywhere. Turn it
off with `redaction.storedSecrets`, which weakens masking.

A reply is masked when it is saved. While it is still being written, every client on the session
sees it as the model writes it, so a secret the model repeats can be read until the reply ends.

Client panels (permission arguments and tool cards) have no access to the runtime's credential
stores, so they mask by pattern and by the secrets already seen in the conversation only. Plugins
that redact their own output (export, shell hooks) cannot see these stores either; they use the
patterns only.

## What leaves your machine

- **Every model request** goes to the provider you chose. It carries the conversation, the working
  directory, the git branch, your platform, the date and the rule files that apply.
- **Small extra requests** go to the fast model. One names a session you did not name, from the
  start of your first message and of the reply (`library.titles`; `local` or `off` sends none).
  With `effort.default` on `auto`, another rates each prompt when a fast model is set up.
- **The version check** (`update.check`) asks `registry.npmjs.org` for SyPi's newest version, at
  most once a day. It sends nothing about you or your work.
- **Plugins, MCP servers, model sources and notification webhooks** make the requests you set
  them up for.

All of these use the [network proxy](providers.md#network-proxy), except the optional OpenAI
WebSocket connection (`providers.openaiResponsesWebsockets`), which goes direct. A local MCP
server is a separate program and makes its own connections.
[Offline mode](configuration.md#private-and-offline-runs) stops the version check and plugin
requests, not the conversation's own.

## What is stored unmasked

Redaction makes a masked copy for people to read. These hold the text as it was, secrets included:

- the request to the model, because a tool or the model often needs the real value;
- `journal.sqlite` in the state folder, with its `-wal` file: messages, tool calls and results;
- `originals/`: full tool inputs and outputs;
- `session-views/`: saved views of conversations;
- `journal.sqlite.before-turn-repair`: a copy made before SyPi first closes a turn that was cut
  off. It is removed at the first start after it is 14 days old, or when a session is deleted;
- `journal.sqlite.bad-*`: a damaged journal set aside at start. SyPi never removes it, since it
  may be the only copy; deleting a session names the ones that still hold its text.

`home-activity.json` keeps the start of a conversation's first message as its title; private
sessions are left out. `unsent/` beside it holds a message from the moment you send it until the runtime
has it, and one that could not be sent until it leaves the message box; a private run writes none.
Only your user can open the state folder. A backup of it holds the same text.

## Approvals

When the agent asks to read or write a file, run a command or use a tool that needs consent, an
approval appears above the composer (slot `approval`). It shows what is asked, with the exact
arguments (`approvals.showArguments`, at most `approvals.maxArgumentLines` lines) and the scope a
lasting answer would cover. With `approvals.showArguments` or `approvals.showDiff` off the card says so,
and "Show all" has to be opened before the request can be allowed. A request longer than its card can be allowed
only once every row of it was on screen. After a jump over some of them the card says how many rows were not shown yet
and which key leads to them; scrolling through them, up or down, is enough. A press on that line or on "More below",
and any Allow pressed while rows are left, goes to the first of them and allows nothing; the next answer counts after
`ask.permissionGuardMillis`, so pressing Allow again and again pages through the request and allows it at the end.
Deny is always possible. If several wait, the panel says how many more are queued.

| Answer            | Key    | Effect                                                           |
| ----------------- | ------ | ---------------------------------------------------------------- |
| Allow once        | Alt+W  | This request only                                                |
| Allow for session | Alt+Y  | This exact command again, without asking, until the session ends |
| Always allow      | Ctrl+G | This exact request from now on, across sessions                  |
| Deny              | Ctrl+X | Refuse                                                           |

For commands the runtime may also offer broader grants, each showing its risk before you choose:
**Always allow these arguments** (the offered argument positions may vary, in this folder) and
**Always allow this program here** (any arguments, in this folder; high risk). Choices the runtime
does not allow are disabled with the reason. An answer applies to the request it was shown for; a
retained control can never decide a replacement request. `approvals.enabled` hides the dock, not
the question: the keys above still answer it, so with it off a request can be allowed unseen. Every button
label is a setting (`approvals.*`).

Some commands always ask a person, in every mode and whatever you have remembered: recursive
deletes of `/` or a home folder, force pushes and pushes that delete or mirror remote branches, writes to a disk
device, formatting commands.
`grants.commandDeny` refuses commands outright, `grants.commandAsk` always sends the commands you list to a person, `runtime.sandboxNetwork` can cut the network from sandboxed commands, `permissions.deniedPaths` keeps listed folders and
globs out of every file tool, search and command folder, `runtime.gitGuard` protects uncommitted changes
in a main checkout, and `runtime.commandSplitAnd` lets a remembered grant cover each piece of an
`&&` chain; see [Command safety](permissions.md#command-safety).

The file tools also ask before opening a dotenv file (`.env`, `.env.<name>`, `<name>.env`); see
[Dotenv files](permissions.md#dotenv-files). Commands that read a `.env` are not covered.

## Grants

**Permissions** (`grants.open`, or Settings → Grants) lists every permission a profile holds: what
it allows, where (this workspace or all), its mode (`these exact arguments`, `arguments matching a
pattern`, `any arguments (high risk)`), where it came from (`approved by you`, `starter set`,
`migrated`) and its revision. **Revoke** names the grant and revision you saw, so a revoke can
never hit something else; if the runtime does not answer, the page says the change is unconfirmed
and asks you to refresh. `grants.showRevoked` lists revoked grants too and `grants.listLimit` (50)
bounds the list. Starter grants offered at onboarding grant nothing until you confirm them.

## Network destinations, originals, receipts

- **Network destinations** (`destinations.open`) lists the hosts consented for fetch, search and
  the browser package, with their revisions.
- **Original output** (`originals.open`, or the button on a tool card) shows the stored original
  of a long tool output in windows of at most 8 KiB; the producer is not rerun. Originals are kept
  for a number of days you set (`originals.retention*`, applied at the next maintenance boundary).
- **Receipts** (`/receipts`) lists saved requests with their outcome and cost; a missing or
  damaged receipt never replays a request or replaces its outcome.

## Untrusted content

Output from MCP servers, fetched pages and browser reads is labelled untrusted in the interface
(`mcpContext.storedStatus`) and is not user authority: it cannot approve anything. Plugin and MCP
contributions only add surfaces and grant no authority of their own.
