# Connect an MCP server

Add tools from another program or service to your session over the Model Context Protocol (MCP).

Run `/mcp` in a session and press `a`. The form asks for a name, then a transport, then a command
or a URL. It writes the entry into your active profile and connects the server right away.

```
mcp: added github
```

MCP support ships with SyPi as the core extension `sypi-mcp`. You never install it. You supply the
server: an MCP server is a separate program on your machine, or a URL that someone else runs.

## Add a server from the /mcp board

`/mcp` opens a board with one row per configured server. Each row shows the server name, its
transport, its status, and a one-line detail.

| Key     | What it does                                        |
| ------- | --------------------------------------------------- |
| `a`     | Open the add form                                   |
| `d`     | Remove the server under the cursor, after a confirm |
| `enter` | Reconnect the server under the cursor               |
| `esc`   | Close the board                                     |

The add form has three steps. `esc` at any step aborts and writes nothing.

1. **server name** — letters, digits, `.`, `_`, and `-` only. A name already in the profile is
   rejected.
2. **transport** — `stdio` runs a local command, `http` connects to a remote URL.
3. **command** or **server url** — for `stdio`, a command line such as `npx -y @scope/mcp-server`.
   For `http`, an `http://` or `https://` URL.

SyPi splits the command line on whitespace. The first word becomes `command` and the rest become
`args`. There is no quoting. For an argument that contains a space, edit the profile file instead.

With no servers configured, `/mcp` skips the board and goes straight to the add form:

```
mcp: no servers in profile "trusted" — adding one
```

## Where servers are declared

Servers live in the `mcp` block of your active profile, at
`~/.sypi/profiles/<profile>.json`. The add and remove flows write this block and preserve every
other field.

```json
{
  "mcp": {
    "github": {
      "command": "github-mcp-server",
      "args": ["stdio"],
      "env": { "GITHUB_TOKEN": "ghp_example" }
    },
    "jira": {
      "command": "jira-mcp",
      "profiles": ["work"]
    },
    "docs": {
      "url": "https://example.com/mcp"
    }
  }
}
```

| Field        | Type              | Transport | What it does                                                          |
| ------------ | ----------------- | --------- | --------------------------------------------------------------------- |
| `command`    | string            | stdio     | The program SyPi runs. A non-empty value selects the stdio transport. |
| `args`       | array of strings  | stdio     | Arguments for that program. Entries that are not strings are dropped. |
| `env`        | object of strings | stdio     | Extra environment variables for the server process.                   |
| `inheritEnv` | boolean           | stdio     | `true` gives the server your whole environment. Default `false`.      |
| `url`        | string            | http      | The MCP endpoint. Read only when there is no `command`.               |
| `enabled`    | boolean           | both      | `false` keeps the entry and does not connect it.                      |
| `profiles`   | array of strings  | both      | Connect only when the active profile's name is in this list.          |

SyPi reads `command` first. An entry that carries both `command` and `url` connects over stdio.

A trusted project can add servers. When project trust is on, SyPi merges the `mcp` block of
`<project>/.sypi/profile.json` over the global one, key by key. Writes from `/mcp` always go to the
global profile.

## Transports SyPi supports

**stdio.** SyPi starts your command and speaks JSON-RPC over its standard input and output. The
server's standard error is discarded, so a noisy server cannot write over the terminal interface.

**http.** SyPi uses the MCP streamable-http transport: a POST channel, the standalone event stream,
a session id, resumption, and reconnection.

The client is the official `@modelcontextprotocol/sdk`. It advertises protocol revision
`2025-11-25` and negotiates down, so it also connects to a server speaking `2025-06-18`,
`2025-03-26`, `2024-11-05`, or `2024-10-07`.

One request waits 15 seconds before it times out. At session start SyPi waits 250 milliseconds for
servers to finish connecting, then carries on. A server still connecting after that appears as
`deferred — connecting` and joins later.

Servers connect on session start. Adding one from the board connects it at once. Switching profiles
reloads the session, which closes the old servers and connects the new profile's servers.

## Give a server credentials

A stdio server reads its credentials from the environment you declare for it:

```json
{
  "mcp": { "github": { "command": "github-mcp-server", "env": { "GITHUB_TOKEN": "ghp_example" } } }
}
```

By default a stdio server does **not** inherit your environment. It gets a small base set plus the
vars in `env`. The base set is `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `TERM`, `TMPDIR`, `TEMP`,
`TMP`, `LANG`, `LC_ALL`, `LC_CTYPE`, `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`, `SYSTEMROOT`,
`SYSTEMDRIVE`, `COMSPEC`, `PATHEXT`, `WINDIR`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, and
`PROGRAMDATA`. Names match without regard to case. Your provider keys stay out of the server.

Set `"inheritEnv": true` to hand the server your whole environment, including provider keys. The
board marks such a server `inherits host env` on its row and in its detail pane.

An http server declared in a profile connects with no `Authorization` header. A profile has no field
for a bearer token, and `env` is ignored on an http entry. For a service that needs a token, run its
stdio server locally, or put a proxy in front of it that holds the credential.

## How MCP tools reach the agent

The agent never sees one tool per server. It sees a single tool named `mcp` with an `op` argument:

| `op`        | Arguments                  | What it returns                                               |
| ----------- | -------------------------- | ------------------------------------------------------------- |
| `list`      | none                       | Every connected server, its tool count, and one line per tool |
| `schema`    | `server`, `tool`           | That tool's description and its full input schema             |
| `call`      | `server`, `tool`, `params` | The server's result, inlined                                  |
| `resources` | `server`                   | That server's resources and resource templates                |
| `read`      | `server`, `uri`            | The contents of one resource                                  |

`op:list` surveys every connected server and names the remedy for one that is not:

```
github (3 tool(s)):
  list_issues — List issues in a repository
  get_issue — Get one issue by number
  create_issue — Open a new issue
broken: unavailable — spawn nope ENOENT
slow: deferred — connecting

fetch op:schema before a tool's first op:call; op:resources lists MCP resources
```

Tool schemas load on demand. They ride in `op:schema` results, never in the standing request prefix,
so connecting ten servers costs the same prefix tokens as connecting one. With no connectable server
in the active profile, SyPi registers no `mcp` tool at all.

A server's prompts become slash commands named `mcp:<server>:<prompt>`. Arguments are
whitespace-separated and positional, in the order the server declares them. A server named `stub`
with a prompt named `review` that takes one argument gives you:

```
/mcp:stub:review src/app.ts
```

SyPi fetches the prompt and sends its text as your next message, with each message's role in front
of its text. The example above sends `user: review src/app.ts`.

Pass too few or too many arguments and SyPi answers
`mcp: prompt <server>/<prompt> expects ...`, followed by the argument names the server declared.
Required arguments show in angle brackets, optional ones in square brackets.

## How permission applies to an MCP call

Every `mcp` tool call reaches the approval prompt unless a permission rule already answers it.
Automatic approval covers file edits inside the working directory and a short list of safe local commands.
An MCP call is neither, so no approval posture waves it through — not `suggest`, not `copilot`, not
`autopilot`.

The prompt names the server and the remote tool. For `op:call` on `create_issue` at the `github`
server, SyPi builds the title ``Allow `mcp call github/create_issue`?``. The choices are
`allow once`, `deny once`, `always allow`, and `always deny`.

`always allow` writes one rule into your active permission ruleset at
`~/.sypi/profiles/<profile>/permissions/<ruleset>.jsonl`:

```json
{ "action": "allow", "tool": "mcp" }
```

A permission rule can name a tool, a command, or a path. It cannot name an MCP server. One
`always allow` on an MCP prompt therefore allows every operation on every connected server. To keep
the prompt for other servers, answer `allow once` instead.

Any MCP result that is not an error marks the session as holding untrusted content, listings and
schemas included. After that, SyPi blocks an `op:call` whose remote tool name reads as a send — `create_issue`,
`post_message`, `upload_file`. A name containing a read word such as `get`, `list`, `read`, `search`,
`find`, `describe`, `show`, `view`, `lookup`, `inspect`, `count`, `status`, or `info` still runs.
`op:list`, `op:schema`, and `op:resources` are never blocked. `op:read` is blocked unless its URI
starts with `file:`.

The blocked call comes back to the agent as an error that starts
`Blocked by sypi untrusted-content quarantine:` and names what it attempted, such as
``an unrecognized tool `create_issue` on MCP server `github` ``.

Run `/reload` to clear the quarantine. Starting a new session clears it too.

Plan mode does not stop an MCP call. It denies `bash`, `edit`, `write`, `apply-patch`, and
`hashline`, and nothing else. An `op:call` that changes remote state still runs while plan mode is
on.

## Turn a server off

Set `"enabled": false` on the entry to keep it and stop connecting it. Set
`"profiles": ["work"]` to connect it only under the named profiles. Press `d` on the `/mcp` board to
delete the entry after a confirm.

Removing or disabling a server drops its tools from `op:list` and `op:call` at once. The single `mcp`
tool stays registered until the next `/reload`, because SyPi cannot unregister a tool mid-session.

To turn MCP off entirely for a profile, add the extension to its gate:

```json
{ "extensions": { "disabled": ["sypi-mcp"] } }
```

To drop the `mcp` tool for one run, exclude it on the command line:

```bash
sypi --exclude-tools mcp
```

The extension still loads and `/mcp` still works, but the agent gets no `mcp` tool for that run.

## Check which servers connected

Open the `/mcp` board. An active server reads `stdio · active · 12 tool(s)`, a failed one
`stdio · failed · spawn nope ENOENT`, and an inactive one
`inactive · gated — active profile "trusted" not in [work]`.

Outside the full-screen terminal interface, `/mcp` prints the same picture as text:

```
mcp — profile "trusted":

active (1):
  github: 12 tool(s)

inactive (2):
  jira: gated — active profile "trusted" not in [work]
  oops: ignored — missing "command" or "url"

failed to start (1):
  broken: spawn nope ENOENT

add or remove servers from the /mcp board (a add · d remove)
```

`/doctor` carries an `MCP servers` check that reads each entry without connecting to it. A server
whose command is not on `PATH` reports
`broken — missing-mcp not found on PATH — next: install it or disable this MCP server`. An http
entry reports `remote — https://example.com/mcp (not probed)`.

## If a server is listed under "failed to start"

The error text is the one the transport gave. `spawn <command> ENOENT` means the command is not on
`PATH`; install the server or correct `command`. `MCP HTTP 401` means the endpoint refused the
request, and SyPi sends no token for a profile-declared http server. `MCP error -32601` and other
`MCP error` codes come from the server itself.

Fix the cause, then press `enter` on that row to reconnect it. Reconnect closes any existing client,
re-reads the profile, and spawns the server again.

## If a server is listed under "inactive"

Read the reason on the row.

- `disabled ("enabled": false)` — the entry sets `enabled` to `false`.
- `gated — active profile "trusted" not in [work]` — the entry's `profiles` list does not include
  your active profile. Switch profiles, or widen the list.
- `ignored — missing "command" or "url"` — the entry has neither key with a non-empty string value.
- `ignored — "env" must map variable names to strings` — a value under `env` is not a string.
- `ignored — "inheritEnv" must be a boolean` — `inheritEnv` is not `true` or `false`.
- `ignored — config is not an object` — the entry is a string, a number, or an array.

## If a connected server stops answering

A server that exits mid-session is retired the moment its transport closes. SyPi warns you:

```
mcp: server "stub" unavailable — server disconnected
```

Its tools leave `op:list` immediately, so the agent stops being offered calls that cannot run. Press
`enter` on that row to start the server again.

## If /mcp reports no servers but your profile has some

A server that has not finished connecting within 250 milliseconds of session start is neither
connected nor failed yet. Wait a moment and run `/mcp` again.

## What an MCP server can reach

An MCP server is a separate program that runs under your account. SyPi's tool authority authorizes
what the agent asks for; it does not observe what a server process then does. A server reads and
writes files, runs commands, and reaches the network without asking anyone.

Everything a server returns is text SyPi did not write: results, tool descriptions, and schemas
alike. Treat a server the way you treat any dependency you install. Read what it does before you add
it, and give it only the environment variables it needs.

## Next

- [Approve or deny a tool call](../session/approve-or-deny-a-tool-call.md) — what the prompt shows and what each choice saves
- [Change a profile setting](../configure/edit-a-profile.md) — where the `mcp` block lives and how project overrides resolve
- [Use Jira and Confluence](use-jira-and-confluence.md) — a worked example of a service reached over MCP
