# Headless: `sypi --print` and `--mode ndjson`

Both modes use the same runtime as the TUI: an existing runtime (including a `--background` one) is
attached, else one starts. Neither loads SyTUI, React or any view, so they start faster than the
client.

Both start **a new session** under the active profile (the same as `/new`), unless `--continue`,
`--fork` or `--profile` says otherwise, so a script never writes into the conversation you have open.

## Flags

| Flag                                                                                                              | Meaning                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--print`                                                                                                         | One-shot print mode. The prompt is the words after the flags (`sypi --print explain this repo`), piped stdin, or both (the words first, stdin after a blank line). A terminal on stdin is never read.                                                                                                                                                                     |
| `--mode ndjson`                                                                                                   | Line-delimited JSON over stdin/stdout (below). Not combinable with `--print`.                                                                                                                                                                                                                                                                                             |
| `--model <id>`                                                                                                    | Use this model for the session (a model id, name or picker key). It is not saved as the profile default.                                                                                                                                                                                                                                                                  |
| `--effort <level>`                                                                                                | Reasoning effort for the session's model (or `--model`); a model without that level is refused (exit `1`). It is not saved.                                                                                                                                                                                                                                               |
| `--profile <name\|id>`                                                                                            | Start the new session from this profile.                                                                                                                                                                                                                                                                                                                                  |
| `--continue[=<sessionId>]`                                                                                        | Continue a saved session (alone, `--continue` takes the most recent one that is neither archived nor private) instead of starting one. A session keeps its own profile, so it cannot be combined with `--profile`.                                                                                                                                                        |
| `--fork <sessionId>`                                                                                              | Start a new session forked from that session's last finished reply, and run in it. A forked session keeps its own profile, so it cannot be combined with `--continue` or `--profile`. An unknown session or a refused fork exits `1`.                                                                                                                                     |
| `--add-dir <dir>`                                                                                                 | Add this directory to the workspace for the agent, as `/add-dir` does (kept for the workspace; remove it with `/remove-dir`). Repeatable; a relative path is resolved against `--workspace` or the directory you run it from. A refused directory is a warning (`sypi: warning: --add-dir: ...` on stderr in `--print`, a `warning` event in ndjson) and the run goes on. |
| `--allow <tool>`                                                                                                  | Allow-once for this tool's approvals during this run. Repeatable.                                                                                                                                                                                                                                                                                                         |
| `--private`, `--tools <list>`, `--append-instructions <text>`, `--system-prompt <text\|@file>`, `--set key=value` | As for the TUI, for this run only. `--private` erases the session when the run ends. Settings a runtime reads when it starts (`--tools` and the instruction flags among them) are refused (exit `1`) when a runtime with other values is already running; stop it or give a new `--state-directory`.                                                                      |
| `--stream`                                                                                                        | (`--print`) Write each event as a JSON line, as ndjson does, then the `--json` result with `"type":"result"`.                                                                                                                                                                                                                                                             |
| `--fail-on-error`                                                                                                 | (`--mode ndjson`) Exit `1` when the last run failed.                                                                                                                                                                                                                                                                                                                      |
| `--json`                                                                                                          | (`--print`) Print one JSON object instead of streaming text.                                                                                                                                                                                                                                                                                                              |
| `--output-schema <file>[:lenient]`                                                                                | (`--print`) Check the final answer against a JSON Schema. A mismatch fails the run; with `:lenient` it is a warning. `format`, `$defs`, other keywords that are not checked and boolean branches are refused.                                                                                                                                                             |
| `--color`                                                                                                         | (`--print`) Colour the one-line failure reason on stderr. Output has no colour otherwise.                                                                                                                                                                                                                                                                                 |
| `--max-time <seconds>`                                                                                            | Stop a run that lasts longer (each run, in `--print` and ndjson). `--print` exits `5` naming the limit; ndjson sends `limit_reached` and the run ends with `done` `ok:false`.                                                                                                                                                                                             |
| `--max-cost <usd>`                                                                                                | Stop once the session has spent this much since the first run began (read from the session's usage and its subagents'; requests of a model whose price is unknown are not counted, and a warning says once that the limit cannot apply). `--print` exits `5`; ndjson sends `limit_reached`, and later prompts are refused. Below the limit the run goes on.               |
| `--warn-cost <usd>`                                                                                               | Warn once when the same spend reaches this (`sypi: warning: ...` on stderr in `--print`, a `warning` event in ndjson); the run goes on.                                                                                                                                                                                                                                   |
| `--print-thoughts`                                                                                                | Show the model's reasoning: on stderr in `--print`, as `thinking` events in ndjson. Off by default.                                                                                                                                                                                                                                                                       |
| `--wait-async`                                                                                                    | After the run, stay until background jobs have finished and the runs their results start are over (`jobs.autoDeliver` must be on for a result to start one). `--max-time` bounds the wait.                                                                                                                                                                                |
| `--state-directory`, `--connect`, `--workspace`, `--config-file`                                                  | As for the TUI.                                                                                                                                                                                                                                                                                                                                                           |

The workspace is the directory you run it from, like the TUI.

## `sypi --print`

```sh
sypi --print explain this repo
git diff | sypi --print review this
sypi --print --continue what did we decide?
sypi --print --allow command --json run the tests
```

Assistant text goes to stdout as it streams; text before and after a tool call is separated by a
newline. Exit status: `0` the run completed, `1` the run or the setup failed (one line
`sypi: <reason>` on stderr), `2` bad command line. If the continued session's queue is paused, the
message is withdrawn and the run exits with `1`; continue the queue with `/continue-queue` first.

When the conversation is nearly too long, `--print` compacts it itself, whether the profile's
`compaction` is `ask` or `auto`, and writes a warning on stderr when it was `ask`. No setting refuses
it; to decide for yourself, use `--mode ndjson` and answer with `compaction_answer`.

`--json` prints one object (and, on failure, still prints it, with `ok: false`):

```json
{
  "ok": true,
  "error": null,
  "text": "the whole assistant text",
  "usage": { "requests": 1, "inputTokens": 120, "outputTokens": 40, "costUsd": 0.0007 },
  "model": "qwen-3.8-27b",
  "sessionId": "1bd7d338-2ecf-4cfe-a284-e55c6af6a43f",
  "toolCalls": [{ "id": "call-1", "name": "command", "status": "done" }]
}
```

`usage` fields are `null` when the provider did not report them; `usage` itself is `null` when the
runtime has none. `status` is `done`, `failed` or `unknown`.

When `ok` is false, `code` says why (`auth`, `rate_limit`, `approval`, `max_time`, `max_cost`, `schema`,
`refused`, `provider`, `lost` (the runtime stopped during the run), or `null` for anything else) and the exit status follows it: `3` sign-in, `4`
approval, `5` a time, cost or rate limit, `1` otherwise (`2` is a bad command line). A failed subagent
makes the run not ok. When the run started subagents, `usage.subagents` holds what they used.
`--allow write` allows creating a file. Reading inside the workspace needs `--allow read`.

## Approvals in headless runs

A headless run never approves anything on its own and never prompts (there may be no terminal).

- **Default:** the first approval the run needs fails it. The approval is denied, the run is stopped
  so nothing else is tried, and the exit message names the tool and the two ways forward:
  `sypi: approval needed for tool "command" (command: npm test); headless runs never approve for you: give it permission in the profile, or allow it once with --allow command`.
- **Profile grants** (Settings -> Permissions, see [permissions](permissions.md)) apply as they do in
  the TUI: a granted request does not ask.
- **`--allow <tool>`** allows every approval request of that tool, once each, for this run only. It
  is not saved as a grant. The tool name is the one in the failure message: `command`, a file
  operation, or a plugin's tool as `<plugin>.<tool>`. The older `<plugin>: <tool>` spelling no longer
  matches: the run warns with the new spelling, and the call is refused.
- **Critical commands** (see [permissions](permissions.md)) are never covered by `--allow`: a `--print`
  run refuses one with the critical reason (`critical command refused (command: ...): it writes
  directly to a device; ...`), and `--mode ndjson` sends it to the caller as an `approval_request`
  carrying `critical`, to be answered like any other.
- **Refused calls:** a call the profile's policy, a deny pattern or a package refused never ran. The
  model is told why and the run goes on, but a `--print` run then exits `1` with
  `sypi: tool call refused: command: ...`; `--mode ndjson` marks the call's `tool_finished` with
  `"refused":true` and leaves the exit status as it is. A command that ran and exited non-zero is
  not a refusal: it does not change the exit status.

Security trade-off: `--allow command` lets the model run **any command the profile's command policy
admits**, with no one watching, for the whole run; the model may be steered by the text you pipe in
(a diff, an issue, a web page). Prefer a narrow profile grant (one program in one folder) over
`--allow command`, run unattended jobs in a throwaway checkout, and never use `--allow` with input
you do not trust. A question the model asks the person (`ask`) also fails a `--print` run: there is no
one to answer.

The runtime takes one turn at a time. While another client's run is going, a headless run opens its
own new session and starts its turn when that run ends; it prints nothing while it waits.

## `sypi --mode ndjson`

One JSON object per line each way. Start it, wait for `ready`, send commands, read events. Stdin
ending finishes the run in flight (and, with `--wait-async`, the background work) and exits `0`; at
that point an approval nobody can answer is denied and the run is stopped.

The protocol is versioned. `ready` carries `protocol` (the version this build speaks) and
`protocols` (every version it accepts); this page describes **version 1**. A change that breaks
a v1 client gets a new number; new commands and new fields do not.

```json
{
  "type": "ready",
  "protocol": 1,
  "protocols": [1],
  "commands": ["prompt", "steer", "..."],
  "sessionId": "...",
  "model": "qwen-3.8-27b"
}
```

### Requests and replies

Every command is `{"type":"<command>","id":<string or number>, ...}`. `id` is optional and is
echoed on the reply to that command:

- success: `{"type":"response","id":"1","command":"get_state", ...data}`;
- refusal: `{"type":"error","id":"1","message":"..."}`.

A line that is not a JSON object with a string `type`, an `id` that is neither string nor number,
and an unknown command each get an `error` (carrying the `id` when it was a usable one) and do not
end the session. The run commands `prompt`, `approval_answer`, `ask_answer` and `stop` send a
`response` only when you gave an `id`; every other command always does.

### Commands: running

| Command            | Fields                                       | Effect                                                                                                                                                                                                                         |
| ------------------ | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `prompt`           | `text`                                       | Start a run. Refused while a run is active.                                                                                                                                                                                    |
| `follow_up`        | `text`                                       | Queue a message for after the current run, or start a run when idle. A queued message runs when the run before it ends well.                                                                                                   |
| `steer`            | `text`                                       | Queue a message to the active run's session; refused when no run is active. The runtime applies it when the current turn ends (it cannot be injected into a turn in progress), so use `abort_and_prompt` to change course now. |
| `abort`, `stop`    |                                              | Stop the active run (`stop` is the same command).                                                                                                                                                                              |
| `abort_and_prompt` | `text`                                       | Stop the active run, then run this message (and anything queued) at once.                                                                                                                                                      |
| `approval_answer`  | `approvalId`, `choice`, `note`               | `once`, `session` (commands only), `always` or `deny`. A `note` with `deny` of a command is what the agent reads as the reason: say what to do instead. Only an approval this run raised can be answered.                      |
| `ask_answer`       | `askId`, `selected`, `text`, or `skip: true` | Answer an `ask_request`.                                                                                                                                                                                                       |

`--allow <tool>` also works: those approvals are allowed once without a request event. Limits
(`--max-time`, `--max-cost`) apply to every run these commands start.

### Commands: reading and changing the session

| Command             | Fields                                              | Response data                                                                  |
| ------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------ |
| `get_state`         |                                                     | `sessionId`, `model`, `controls`, `running`, `queued`, `usage`, `context`      |
| `get_messages`      | `limit` (default 50, most 500)                      | `messages`: `id`, `role`, `text`, `toolCalls`, `failure` for the latest ones   |
| `get_models`        |                                                     | `models`: `key`, `model`, `name`, `provider`, `efforts`, `thinking`, `current` |
| `set_model`         | `model`, optional `effort`, `thinking` (`on`/`off`) | `model` now in use; the session only, not saved as the default                 |
| `set_thinking`      | `thinking`: `on` or `off`                           |                                                                                |
| `set_effort`        | `effort`                                            |                                                                                |
| `compact`           | optional `instructions`, `cancel: true`             | Compact the context now (or cancel one under way)                              |
| `compaction_answer` | `choice`: `once` or `decline`                       | Answer a compaction the runtime offered                                        |
| `list_sessions`     |                                                     | `sessions`: `id`, `title`, `pinned`, `archived`, `current`                     |
| `new_session`       |                                                     | `sessionId` of the fresh session, now the one served                           |
| `switch_session`    | `sessionId`                                         | `sessionId`; the saved session is now the one served                           |
| `fork_session`      | optional `messageId`, `name`                        | `sessionId` of the fork, now the one served                                    |

`new_session`, `switch_session` and `fork_session` are refused while a run is active (an
`error` saying so); events and `done` after one belong to the new session, and `--max-cost` counts
from that session's next run.

### Commands: queue, children, plugins and more

| Command                                  | Fields                                   | Response data                                                                                                                                            |
| ---------------------------------------- | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_queue`                              |                                          | `rows` (`id`, `sessionId`, `state`, `text`), `paused`                                                                                                    |
| `remove_queued_message`                  | `messageId`                              | Drop a message that has not started                                                                                                                      |
| `get_available_commands`                 |                                          | `commands` plugins offer                                                                                                                                 |
| `run_plugin_command`                     | `name`, optional `package`, `text`       | Run one of those commands                                                                                                                                |
| `extension_ui_response`                  | `deliveryId`, `nodeId`, optional `value` | Answer an `extension_ui_request`                                                                                                                         |
| `get_subagents`, `get_subagent_messages` | `agentId` for the second                 | The children of this session and one child's messages                                                                                                    |
| `cancel_subagent`, `revive_subagent`     | `agentId`                                | Stop or restart a child                                                                                                                                  |
| `set_session_name`                       | `name`                                   | Retitle the session in the library                                                                                                                       |
| `get_messages_page`                      | optional `cursor`, `limit` (at most 8)   | `messages`, `cursor`, `next` over the whole saved history; a tool call is a message with empty `text` and a `call` (`name`, `input`, `output`, `status`) |
| `bash`, `abort_bash`                     | `command`                                | Run a command through the session's own command tool / stop it                                                                                           |
| `btw`, `btw_cancel`                      | `text` / `askId`                         | A side question; the answer arrives as a `btw_answer` event                                                                                              |

### Host tools

With `headless.hostTools` on (it is off by default), the program driving `--mode ndjson` can offer the model tools of its own. While it is off, `set_host_tools` is refused with `headless.hostTools is off` and nothing is registered.

| Command            | Fields                                                                 | What it does                                                                   |
| ------------------ | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `set_host_tools`   | `tools`: `{ name, description, parameters }` (JSON schema)             | Replaces your tools; a bad or clashing name is refused and named in the error  |
| `host_tool_result` | `id` (the call's), `result`: `{ content }` (array), optional `isError` | Answers a `host_tool_call`                                                     |
| `host_tool_update` | `id` (the call's), `partialResult`: `{ content }` (array)              | Keeps a slow call alive; its time limit restarts, to at most 10 minutes a call |

You receive `host_tool_call` (`id`, `toolCallId` (the model's own id for the call), `toolName`, `arguments`) when the model calls one, and `host_tool_cancel` (`id`, `targetId`: the call's `id`) when the call is stopped. These are the frames of oh-my-pi's RPC mode. Each call still asks first: an `approval_request` names the tool and waits for your `approval_answer`; `--allow` never answers it, it covers commands only. Only your own tools reach you this way: prompts of configured MCP servers stay with the session. The tools belong to this input stream: when it ends, every call still waiting fails at once and the tools are gone. Names of built-in tools are refused.

### Events you receive

`approval_request` carries `toolCallId`, the id the matching `tool_started` and `tool_finished` use as `id`, when the prompt is for a tool call. For a file change it carries `diff`, and `unshown` when part of the change cannot be shown: a sentence that says what.

```json
{"type":"text","blockId":"...","text":"a delta of assistant text"}
{"type":"thinking","blockId":"...","text":"a delta of reasoning (--print-thoughts only)"}
{"type":"tool_started","id":"...","name":"command","input":"{...}"}
{"type":"approval_request","approvalId":"...","toolCallId":"...","tool":"command","arguments":"command: npm test","scope":"...","prompt":"..."}
{"type":"approval_request","approvalId":"...","tool":"command","arguments":"command: git push --force origin main","scope":"...","prompt":"...","critical":"force-pushes git history"}
{"type":"ask_request","askId":"...","question":"...","mode":"single","options":["Yes","No"]}
{"type":"tool_finished","id":"...","name":"command","status":"done","exitCode":0,"output":"..."}
{"type":"tool_update","id":"...","name":"command","output":"output since the last update"}
{"type":"queue_update","rows":[],"paused":[]}
{"type":"subagent_update","agents":[]}
{"type":"context_update","phase":"...","ratio":0.5}
{"type":"goal_updated"}
{"type":"available_commands_update","commands":[]}
{"type":"plugin_event","deliveryId":"...","severity":"info","text":"a plugin notice"}
{"type":"extension_ui_request","deliveryId":"...","kind":"dialog","view":{},"nodeIds":["..."]}
{"type":"warning","message":"cost $0.12 reached --warn-cost $0.10"}
{"type":"limit_reached","limit":"max-cost","message":"cost $0.61 reached --max-cost $0.50"}
{"type":"done","ok":true,"sessionId":"...","awaitingAsyncWork":false}
{"type":"done","ok":false,"error":"the run failed","sessionId":"..."}
{"type":"response","id":"1","command":"get_state","running":false}
{"type":"error","id":"1","message":"a line or request that was refused"}
```

`text` and `thinking` events are deltas: concatenate them per `blockId`. `exitCode` is present when
the runtime reported one. The `*_update` events and `goal_updated` are pushed when that state changes (and not repeated while it is the same). `awaitingAsyncWork` on `done` is true while a background job of the session still runs. `limit_reached` (`limit` is `max-time` or `max-cost`) is followed by the
`done` of the stopped run. A run a finished background job starts (see `jobs.autoDeliver`) streams
the same events and ends with its own `done`. An `error` before `ready` (a bad `--model`,
`--continue`...) ends the process with exit status `1`.
