# Shell hooks

You list shell
commands, and the plugin runs them when something happens in a session: before a tool call (to allow or
refuse it), after a call (to lint or check what it did and tell the model), when you send a prompt (to add
context or block it) and when a turn ends (a notification, a test run). `/hooks` lists every hook with
whether it may run and how its last run ended.

Nothing runs until you write a hook **and grant it**.

## Install

```sh
sypi --plugin install shell-hooks
```

Or open `/plugins` in a session, choose **Shell hooks**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface        | What it does                                                                                                                       |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Hooks          | Set under Settings > Plugins tab > Package settings > Shell hooks settings (below). None ship by default.                          |
| `/hooks`       | Opens the panel: each hook, its event and matcher, the grant it still needs, and its last run (status, exit, time, how many runs). |
| `/hooks reset` | Clears this session's last-run records.                                                                                            |
| Request hooks  | Read each tool call, prompt and model request. With no hook matching they change nothing.                                          |

## Events

| `event`         | When                                                       | What the command can do                                                                                                                                                                    |
| --------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pre-tool`      | Before a tool call runs                                    | Refuse it (exit 2, or `{"decision":"deny"}`). The model is told why on its next request.                                                                                                   |
| `post-tool`     | After a command, edit, write, MCP or plugin call completed | Feed output back to the model (a linter's findings, a failing check).                                                                                                                      |
| `prompt`        | When you send a message                                    | Add context for the model (the current branch, a ticket), or block the message (exit 2, or `{"decision":"block"}`).                                                                        |
| `turn-end`      | When a turn settles (completed, failed or cancelled)       | Run anything: a notification, the tests. Its output shows in `/hooks` and goes to the model only with `"feedback": true`.                                                                  |
| `session-start` | Once per session, just before its first message is sent    | Add context for the model (the branch, open tickets) with `"feedback": true`. It has the prompt hooks' 4 s budget.                                                                         |
| `approval`      | When the host shows an approval prompt                     | Run anything (notify your phone, log it). It sees `"approval"`, the approval's id; the answer stays with you.                                                                              |
| `status`        | After every turn                                           | Its first output line (60 characters) shows on the status line, joined with other status hooks' lines. Empty output hides it. It needs the status line segment permission shown in Grants. |

## The hook's contract

The command runs **without a shell** (an argv list), in the workspace folder, with a small fixed
environment (`PATH`, `HOME`, `LANG`, `TERM=dumb`, `NO_COLOR`, plus `SYPI_HOOK_EVENT`, `SYPI_HOOK_ID`,
`SYPI_WORKSPACE`): no secrets are inherited.

**stdin** is one JSON object: `{ "event", "hook", "session", "cwd", ... }` plus

- tool events: `"tool": { "kind", "name", "path"?, "argv"?, "arguments"?, "query"?, "bytes"? }`. Paths are
  workspace-relative. A write or edit carries the byte count, never the file's content. MCP/plugin arguments
  arrive already redacted by the runtime. `post-tool` adds `"outcome": "completed"`; it does not carry the
  result, so a hook looks at the files (`{path}` in an argument is replaced with the call's file).
- `prompt`: `"prompt"`, redacted and cut to 8000 bytes.
- `turn-end`: `"outcome"`.
- `status`: `"outcome"`. `approval`: `"approval"`. `session-start`: nothing extra.

**Result.** Exit `2` refuses (`pre-tool`, `prompt`); what the command wrote to stderr (else stdout) is the
reason. On exit `0` the output is read as JSON `{"decision":"allow"|"deny"|"block","message":"…"}` (also
`reason` or `context` for the words) when it parses, otherwise as plain text. A line that is a deny object
refuses even among log lines. A pre-tool hook also refuses output that does not parse but names `decision`
or `block`, or that filled the 64 KiB capture. Any other exit code does not
refuse, but its output is still kept (a failing linter is exactly what the model should hear). A crash, a
missing program or a timeout is a failure: before a tool call or a prompt it follows the hook's `failure`
setting.

Everything a hook says is **redacted** by the runtime's redaction service and **cut** to `maxOutputBytes`
before it is shown or kept; one request carries at most `maxContextBytes` of hook output.

## Timeouts back off

A hook that times out is paused instead of running again: 5 s after the first timeout, doubling with each
further one up to 300 s. While paused the hook is skipped (a `failure: "deny"` hook still refuses, saying it
is paused). One run that finishes resets the pause.

## Grants

A hook runs only after you grant it for exactly its event, matcher and command. `/hooks` shows the command
and the line to type, `/hooks grant <id> <sha256>`; `/hooks revoke <id>` takes it back. Grants are kept in SyPi's
state for the package, so nothing written in settings (yours, pasted or imported) can allow a command,
and a hook in the command sandbox cannot write them. Grants an earlier version kept in
`grants.json` are moved there once. A
`grant` setting from an earlier version is ignored: grant those hooks again. Changing the event, the matcher
or any word of the command invalidates the grant, so a hook can never quietly become something you did not
see. Timeout, `enabled`, `failure` and `feedback` are not part of the grant.

## Settings

```json
{
  "enabled": true,
  "maxOutputBytes": 2000,
  "maxContextBytes": 4000,
  "settleMs": 3000,
  "hooks": [
    {
      "id": "frozen-license",
      "event": "pre-tool",
      "matcher": ["LICENSE", "docs/legal/**"],
      "command": ["./scripts/guard.sh"],
      "failure": "deny"
    },
    {
      "id": "lint-changed",
      "event": "post-tool",
      "matcher": ["edit", "write"],
      "command": ["npx", "eslint", "{path}"],
      "timeout": 20
    },
    {
      "id": "branch",
      "event": "prompt",
      "command": ["git", "branch", "--show-current"]
    },
    {
      "id": "tests",
      "event": "turn-end",
      "command": ["npm", "test", "--silent"],
      "timeout": 25,
      "feedback": true
    }
  ]
}
```

| Setting           | Default | Meaning                                                                                      |
| ----------------- | ------- | -------------------------------------------------------------------------------------------- |
| `enabled`         | true    | Off: nothing runs.                                                                           |
| `maxOutputBytes`  | 2000    | Each hook's output is cut to this (100 to 16000).                                            |
| `maxContextBytes` | 4000    | All hook output added to one model request is cut to this (100 to 32000).                    |
| `settleMs`        | 3000    | How long a model request waits for the after-call hooks of the calls it follows (0 to 4000). |

A hook has `id` (unique), `event`, `command` (program and arguments) and optionally:

- `matcher` (`pre-tool`, `post-tool`): globs matched against the tool's name (`command`, `edit`, `write`,
  `read`, `search`, an MCP/plugin alias) or the file it touches. `*` stays in a folder, `**` crosses folders,
  a glob without `/` matches a name anywhere. Empty means every call.
- `timeout`: seconds. `pre-tool` and `prompt` hooks wait at most 4 (the runtime gives a request hook 5 s),
  `post-tool` and `turn-end` hooks at most 25. Defaults 4 and 20.
- `enabled` (default true), `failure` (`allow` or `deny`; before a call or a prompt, what a crash or timeout
  does; default `allow`) and `feedback` (whether output goes to the model; default true for `post-tool` and
  `prompt`, false for `turn-end`).

Invalid settings are refused as a whole and `/hooks` says why; until fixed no hook acts.

## Limits

- Request hooks run without permission to store or publish anything, so last-run records live in the
  plugin's memory: they last while the plugin runs.
- The runtime reports a completed call for commands, edits, writes, MCP and plugin calls. Reads and
  searches leave no such record, so `post-tool` hooks never run for them (a matcher naming them is refused).
- The after-call hook runs when the runtime reports the call; the next request waits up to `settleMs` for it.
  A slower hook's output reaches the request after that.
- A hook sees a prompt when the request carrying it is built, and can block it before it is sent.
