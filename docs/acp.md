# Editor server (`sypi --acp`)

`sypi --acp` runs SyPi as an [Agent Client Protocol](https://agentclientprotocol.com) server. The
editor starts it as a child process and talks to it over stdin and stdout, one JSON message per
line. Everything stays on your machine: the server opens no port, and the model and the tools
work as they do in the terminal.

## Set up an editor

Add SyPi as a custom agent server. The command is `sypi` and the only argument is `--acp`. In Zed:

```json
{
  "agent_servers": {
    "SyPi": { "command": "sypi", "args": ["--acp"] }
  }
}
```

Other editors that speak the protocol (JetBrains IDEs, Neovim plugins, ...) take the same command
and arguments in their own agent-server list; use their documentation for the file and keys.
Add `--model <model>` or `--profile <name>` to the arguments to pick the model or profile, and
`--workspace <dir>` to name the project folder when the editor does not start the command in it.

Nothing else may write to stdout while the server runs, so a shell profile that prints text can
break the start. Signing in is done once with `sypi --login`. A client that shows sign-in choices gets one per
device-code provider plus "Sign in with the terminal", a `terminal` auth method that runs
`sypi --login` in the editor's own terminal (any provider); choose it, finish there, then the
client's `authenticate` call succeeds.

## What the editor gets

| Protocol                                                                                         | In SyPi                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `initialize`                                                                                     | Protocol version 1; load, list, resume, fork and close sessions; images and embedded resources in prompts; audio is not accepted (no model SyPi talks to takes audio input, so `promptCapabilities.audio` stays off and an audio block is refused). |
| `session/new`, `session/load`, `session/resume`, `session/fork`, `session/close`, `session/list` | The same sessions as `sypi --resume` and the session list. `load` replays the last 200 messages as text. `list` pages 50 at a time and leaves out archived sessions.                                                                                |
| `session/prompt`                                                                                 | Text, images, embedded text resources and links to files in the workspace. A link is read through the editor, so unsaved changes count; other links are only mentioned.                                                                             |
| `session/update`                                                                                 | The answer, the model's thinking, tool calls with their status, output and, for writes, a diff against the file as it is (an edit shows the runtime's own patch in its approval), and the todo list as a plan.                                      |
| `session/cancel`                                                                                 | Stops the run. Approvals waiting for you are denied and the prompt ends with `cancelled`.                                                                                                                                                           |
| `session/request_permission`                                                                     | Every approval SyPi would show in the terminal. See below.                                                                                                                                                                                          |
| `session/set_config_option`                                                                      | `model` and, for models that have one, `effort`.                                                                                                                                                                                                    |
| `session/set_mode`                                                                               | `agent` and `plan`, offered only when the plan plugin is installed.                                                                                                                                                                                 |

### Files SyPi writes

SyPi writes files itself, behind its own approval, so the disk stays the source of truth. When the
editor offers both `fs/read_text_file` and `fs/write_text_file` and `acp.editorWrites` is on, SyPi
sends the new text through `fs/write_text_file` once an approved write or edit has finished, so an
open buffer shows it. It first reads the editor's buffer and writes only when the buffer still holds
the text the file had when you approved the change (or the file is new and the editor has not
opened it). A buffer with edits of your own is left alone, never overwritten, and a change made
without asking (a lasting grant) is not sent. Nothing is written twice: the editor receives text the
runtime has already saved. The check and the write are separate editor calls (the buffer is read
twice, the second time just before writing), so text you type in that instant can still be lost: the
protocol has no compare-and-set.

### Questions

A question the agent asks (the ask tool) arrives as a `session/request_permission` whose options are
the choices, plus **Skip**. A multiple-choice question asks about each choice in turn (**Yes**,
**No**, or **Skip the question**). Dismissing the dialog, choosing Skip, a cancel, or an error skips
the question. A free-text question cannot be typed into that dialog and is skipped; answer it in
SyPi. With `acp.askQuestions` off every question is skipped.

When the conversation is nearly too long and the profile's `compaction` is `ask`, the editor is asked
whether to compact it (**Compact** or **Do not compact**). Anything but Compact declines, and a turn
that cannot go on without it then ends with an error. With `acp.askQuestions` off SyPi compacts and
says so in the chat.

Questions travel as permission requests: choices are `allow_once` options (the protocol's only
kinds are `allow_once`, `allow_always`, `reject_once`, `reject_always`, and a choice must not be
`allow_always`). An editor that auto-approves permission requests will therefore pick the first
choice (or answer Yes to every option) without asking you. Turn `acp.askQuestions` off in such an
editor. A cancel stops a multiple-choice question before its next option is sent.

### Approvals

The runtime's approval gate is unchanged and decides what needs asking. The editor sees the
request with the exact arguments (and the proposed patch for a file change) and three buttons:
**Allow once**, **Allow for this session** (only when SyPi offers a session grant for that
call) and **Deny**. Closing the dialog, an error, or a cancel counts as Deny. Lasting grants
are never given from the editor; set them in SyPi.

## Settings

| Key                  | Default | Meaning                                                                                                                                         |
| -------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `acp.enabled`        | on      | When off, `sypi --acp` exits with an error. The server only runs when an editor starts it, so it is on by default.                              |
| `acp.editorFiles`    | on      | Read linked workspace files through the editor, so unsaved changes are seen. Off reads them from disk.                                          |
| `acp.thoughts`       | on      | Send the model's thinking to the editor. Off sends only the answer.                                                                             |
| `acp.editorWrites`   | on      | After SyPi writes or edits a file, send the new text to the editor so an open buffer matches. See below.                                        |
| `acp.askQuestions`   | on      | Put the agent's questions to you in the editor. Off answers them as skipped.                                                                    |
| `acp.mcpPassthrough` | off     | Connect the MCP servers the editor lists in a session: `off`, `remote` (http and sse) or `all` (also stdio). See "MCP servers from the editor". |

They are read when `sypi --acp` starts.

## MCP servers from the editor

With `acp.mcpPassthrough` off (the default) the `mcpServers` of `session/new`, `session/load` and
`session/resume` are ignored and `initialize` reports no MCP transports.

- `remote` connects the editor's `http` and `sse` servers.
- `all` also starts `stdio` servers. Before each launch the editor shows you the exact command and
  arguments, with the names of its environment variables; refusing starts nothing. That answer
  approves one start of the command in the session's folder, for that session only. SyPi asks a
  second time when the command is one only a person may approve (a critical command, or a grant that
  requires approval), and when the same server is started again.

The servers belong to the session. They are never saved to your profile, and they disconnect when the
session closes, is replaced by another attach, or the editor disconnects. A server of the same name as
one of yours wins only inside that session. A server that fails to connect, or a stdio server you
refuse, becomes a notice in the session; `session/new` still succeeds. A prompt sent while the servers
are still connecting waits for them, at most 10 seconds, and then starts without the ones that are not
ready. Every tool call still asks for MCP consent. A remote server whose responses echo one of its own header values is dropped; values
you pass as a stdio server's `env` are not checked for echoes (the same gap configured stdio servers
have). One attach takes at most 16 servers, and a new attach for a session replaces the one before it.
A connection can attach servers only to sessions it created or opened itself; any other session
answers as if it did not exist.

## Limits

- One workspace per server. `session/new` and its siblings refuse a `cwd` that is not the server's
  folder; start another `sypi --acp --workspace <dir>` for another project.
- One session runs at a time. Switching to another session while a prompt runs is refused.
- Terminals are not routed through the editor's `terminal/*` methods. Those methods make the editor
  run the command itself, outside SyPi's approval gate and sandbox, and the protocol has no way to
  show a terminal for a command that already ran elsewhere. A command's output reaches the editor as
  the output of its tool call instead. File reads and writes do use `fs/*` (see above).
- SyPi also sends `available_commands_update` (plugin commands), `usage_update` (after each run),
  `session_info_update` (title) and `config_option_update` (after `session/set_config_option`).
- `session/list` carries no `updatedAt`. Replay on `session/load` has text only, not tool calls.
- The mode (`agent` or `plan`) is kept by the server for the session; it is not read back from
  the plan panel.
