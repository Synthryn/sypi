# Editor server (`sypi acp`)

`sypi acp` runs SyPi as an [Agent Client Protocol](https://agentclientprotocol.com) server. The
editor starts it as a child process and talks to it over stdin and stdout, one JSON message per
line. Everything stays on your machine: the server opens no port, and the model and the tools
work as they do in the terminal.

## Set up an editor

Add SyPi as a custom agent server. The command is `sypi` and the only argument is `acp`. In Zed:

```json
{
  "agent_servers": {
    "SyPi": { "command": "sypi", "args": ["acp"] }
  }
}
```

Other editors that speak the protocol (JetBrains IDEs, Neovim plugins, ...) take the same command
and arguments in their own agent-server list; use their documentation for the file and keys.
Add `--model <model>` or `--profile <name>` to the arguments to pick the model or profile, and
`--workspace <dir>` to name the project folder when the editor does not start the command in it.

Nothing else may write to stdout while the server runs, so a shell profile that prints text can
break the start. Signing in is done once with `sypi login`; the server has no sign-in step of its
own (`authMethods` is empty).

## What the editor gets

| Protocol                                                                                         | In SyPi                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `initialize`                                                                                     | Protocol version 1; load, list, resume, fork and close sessions; images and embedded resources in prompts; audio is not accepted.                                                                              |
| `session/new`, `session/load`, `session/resume`, `session/fork`, `session/close`, `session/list` | The same sessions as `sypi --resume` and the session list. `load` replays the last 200 messages as text. `list` pages 50 at a time and leaves out archived sessions.                                           |
| `session/prompt`                                                                                 | Text, images, embedded text resources and links to files in the workspace. A link is read through the editor, so unsaved changes count; other links are only mentioned.                                        |
| `session/update`                                                                                 | The answer, the model's thinking, tool calls with their status, output and, for writes, a diff against the file as it is (an edit shows the runtime's own patch in its approval), and the todo list as a plan. |
| `session/cancel`                                                                                 | Stops the run. Approvals waiting for you are denied and the prompt ends with `cancelled`.                                                                                                                      |
| `session/request_permission`                                                                     | Every approval SyPi would show in the terminal. See below.                                                                                                                                                     |
| `session/set_config_option`                                                                      | `model` and, for models that have one, `effort`.                                                                                                                                                               |
| `session/set_mode`                                                                               | `agent` and `plan`, offered only when the plan plugin is installed.                                                                                                                                            |

### Approvals

The runtime's approval gate is unchanged and decides what needs asking. The editor sees the
request with the exact arguments (and the proposed patch for a file change) and three buttons:
**Allow once**, **Allow for this session** (only when SyPi offers a session grant for that
call) and **Deny**. Closing the dialog, an error, or a cancel counts as Deny. Lasting grants
are never given from the editor; set them in SyPi.

## Settings

| Key               | Default | Meaning                                                                                                          |
| ----------------- | ------- | ---------------------------------------------------------------------------------------------------------------- |
| `acp.enabled`     | on      | When off, `sypi acp` exits with an error. The server only runs when an editor starts it, so it is on by default. |
| `acp.editorFiles` | on      | Read linked workspace files through the editor, so unsaved changes are seen. Off reads them from disk.           |
| `acp.thoughts`    | on      | Send the model's thinking to the editor. Off sends only the answer.                                              |

They are read when `sypi acp` starts.

## Limits

- One workspace per server. `session/new` and its siblings refuse a `cwd` that is not the server's
  folder; start another `sypi acp --workspace <dir>` for another project.
- One session runs at a time. Switching to another session while a prompt runs is refused.
- SyPi's tools run in its own runtime, so file writes and terminals are not routed through the
  editor's `fs/write_text_file` or `terminal/*`. Only `fs/read_text_file` is used.
- MCP servers the editor lists in `session/new` are ignored; SyPi uses its own MCP settings.
- A question the agent asks you (the ask tool) is answered as skipped, since the protocol has no
  way to put it to you.
- `session/list` carries no `updatedAt`. Replay on `session/load` has text only, not tool calls.
- The mode (`agent` or `plan`) is kept by the server for the session; it is not read back from
  the plan panel.
