# Headless: `sypi -p` and `--mode ndjson`

Both modes use the same runtime as the TUI: an existing runtime (including a `--background` one) is
attached, else one starts. Neither loads SyTUI, React or any view, so they start faster than the
client: process start to a ready runtime connection is about 140 ms on a warm runtime (bare
`node` is about 50 ms), and a complete fixture-model `-p` run takes about 200 ms. A cold start that
also launches the runtime takes about 500 ms.

Both start **a new session** under the active profile (the same as `/new`), unless `--continue` or
`--profile` says otherwise, so a script never writes into the conversation you have open.

## Flags

| Flag                                           | Meaning                                                                                                                                                                          |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-p`, `--print [prompt]`                       | One-shot print mode. The prompt may come from piped stdin instead, or both (the prompt first, stdin after a blank line). A terminal on stdin is never read.                      |
| `--mode ndjson`                                | Line-delimited JSON over stdin/stdout (below). Not combinable with `-p`.                                                                                                         |
| `--model <id>`                                 | Use this model for the session (a model id, name or picker key). It is not saved as the profile default.                                                                         |
| `--profile <name\|id>`                         | Start the new session from this profile.                                                                                                                                         |
| `--continue <sessionId\|last>`                 | Continue a saved session (`last`: the most recent one that is not archived) instead of starting one. A session keeps its own profile, so it cannot be combined with `--profile`. |
| `--allow <tool>`                               | Allow-once for this tool's approvals during this run. Repeatable.                                                                                                                |
| `--json`                                       | (`-p`) Print one JSON object instead of streaming text.                                                                                                                          |
| `--color`                                      | (`-p`) Colour the one-line failure reason on stderr. Output has no colour otherwise.                                                                                             |
| `--state-directory`, `--workspace`, `--config` | As for the TUI.                                                                                                                                                                  |

The workspace is the directory you run it from, like the TUI.

## `sypi -p`

```sh
sypi -p "explain this repo"
git diff | sypi -p "review this"
sypi -p "what did we decide?" --continue last
sypi -p "run the tests" --allow command --json
```

Assistant text goes to stdout as it streams; text before and after a tool call is separated by a
newline. Exit status: `0` the run completed, `1` the run or the setup failed (one line
`sypi: <reason>` on stderr), `2` bad command line.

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

## Approvals in headless runs

A headless run never approves anything on its own and never prompts (there may be no terminal).

- **Default:** the first approval the run needs fails it. The approval is denied, the run is stopped
  so nothing else is tried, and the exit message names the tool and the two ways forward:
  `sypi: approval needed for tool "command" (command: npm test); headless runs never approve for you: grant it in the profile, or allow it once with --allow command`.
- **Profile grants** (Settings -> Permissions, see [permissions](permissions.md)) apply as they do in
  the TUI: a granted request does not ask.
- **`--allow <tool>`** allows every approval request of that tool, once each, for this run only. It
  is not saved as a grant. The tool name is the one in the failure message (`command`, a file
  operation, a package tool...).

Security trade-off: `--allow command` lets the model run **any command the profile's command policy
admits**, with no one watching, for the whole run; the model may be steered by the text you pipe in
(a diff, an issue, a web page). Prefer a narrow profile grant (one program in one folder) over
`--allow command`, run unattended jobs in a throwaway checkout, and never use `--allow` with input
you do not trust. A question the model asks the person (`ask`) also fails a `-p` run: there is no
one to answer.

## `sypi --mode ndjson`

One JSON object per line each way, a thin mapping of the client's own events. Start it, wait for
`ready`, send messages, read events. Stdin ending finishes the run in flight and exits `0`; at
that point an approval nobody can answer is denied and the run is stopped.

### Messages you send

```json
{"type":"prompt","text":"fix the failing test"}
{"type":"approval_answer","approvalId":"...","choice":"once"}
{"type":"ask_answer","askId":"...","selected":["Yes"],"text":""}
{"type":"ask_answer","askId":"...","skip":true}
{"type":"stop"}
```

- `choice` is `once`, `session` (commands only), `always` (a lasting grant: the runtime offers it
  as in the TUI) or `deny`.
- A `prompt` while a run is active is refused with an `error` event. One prompt at a time; several
  in turn are fine and share the session.
- `--allow <tool>` also works here: those approvals are allowed once without a request event.

### Events you receive

```json
{"type":"ready","sessionId":"...","model":"qwen-3.8-27b"}
{"type":"text","blockId":"...","text":"a delta of assistant text"}
{"type":"tool_started","id":"...","name":"command","input":"{...}"}
{"type":"approval_request","approvalId":"...","tool":"command","arguments":"command: npm test","scope":"...","prompt":"..."}
{"type":"ask_request","askId":"...","question":"...","mode":"single","options":["Yes","No"]}
{"type":"tool_finished","id":"...","name":"command","status":"done","exitCode":0,"output":"..."}
{"type":"done","ok":true,"sessionId":"..."}
{"type":"done","ok":false,"error":"the run failed","sessionId":"..."}
{"type":"error","message":"a line or request that was refused"}
```

`text` events are deltas: concatenate them per `blockId`. `exitCode` is present when the runtime
reported one. A malformed input line yields an `error` event and does not end the session. An
`error` before `ready` (a bad `--model`, `--continue`...) ends the process with exit status `1`.
