# Stream rules

You write
declarative rules that watch what the model says and what it calls, and the plugin reacts: it reminds
the model, holds a call until you answered, or stops the turn. `/rules` shows every rule with how often it
fired in this session.

## Install

```sh
sypi --plugin install stream-rules
```

Or open `/plugins` in a session, choose **Stream rules**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface        | What it does                                                                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rules          | Set under Settings → Package settings (below). Two ship by default: stop on secret-like text in a reply, remind when a reply mentions a TODO.           |
| `/rules`       | Opens the panel: each rule, what it matches, its hit count, the last hits (the rule and what matched, never the matched text itself) and the last stop. |
| `/rules reset` | Clears this session's hit counts.                                                                                                                       |
| Request hooks  | Read the conversation and each tool call before it is sent or run. With no rule matching they change nothing.                                           |

## Actions

- `remind`: the matched rule's `message` is added as an instruction to the **next request**.
- `hold` (tool rules): the call is refused with a policy denial and the model is told to ask you first. The
  hold lifts once you have sent a message since; the model's retry then goes through. It is a request to
  ask, not an approval dialog: the host's own permission checks and approvals still apply to what runs.
- `stop`: for a reply, the request that would carry it onward is refused, so the turn ends and nothing
  further goes to the model. For a tool rule the call is refused and the turn ends at the next request. The
  failed turn's card reads "Stopped by Stream rules: <the rule's message>"; `/rules` shows the rule as "Last stop".

## Settings

```json
{
  "enabled": true,
  "maxReminderBytes": 1200,
  "repeatMode": "every",
  "repeatGap": 0,
  "judgeEnabled": true,
  "judgeSeconds": 3,
  "rules": [
    {
      "id": "todo-mentioned",
      "watch": "text",
      "action": "remind",
      "pattern": "\\bTODO\\b",
      "message": "Record the TODO in the todo list."
    },
    {
      "id": "outside-src",
      "watch": "tool",
      "action": "hold",
      "tools": ["edit", "write"],
      "outside": ["src/**"],
      "message": "Edits outside src/ need the user's say-so."
    },
    {
      "id": "force-push",
      "watch": "tool",
      "action": "stop",
      "tools": ["command"],
      "pattern": "git push .*--force",
      "message": "Force-pushing is not allowed."
    }
  ]
}
```

`repeatMode` is `every` (a rule acts on each match) or `once` (a rule acts on its first match of the session and is then left be); `repeatGap` (0 to 50) is how many of your messages must pass after a rule acted before it may act again. `builtinRules` (default true) applies the shipped rules above when you write none; `false` applies none. `disabledRules` (a list of rule ids, default none) turns single rules off, shipped or yours, without deleting them. `interruptMode` (`never`, `text`, `tool-calls`, `always`; default `tool-calls`) says which streams `abort` rules may cut off. Context is never kept or discarded by the plugin: an aborted reply is always dropped from the history by the core. A call the hooks already judged keeps its answer when its hook runs again.

`rules` replaces the shipped defaults when present. A rule has `id`, `watch` (`text` | `tool`), `action`
(`remind` | `hold` | `stop` | `abort`) and optionally `message`, `description` (shown in `/rules` instead of the pattern), `enabled`, `ignoreCase` (default true) and:

- `pattern`: a regular expression, tested against a reply's text, or against a call written
  `"<kind> <file or arguments>"` (for example `write src/a.ts`, `command git push origin`).
- Tool rules also take `tools` (kinds `command`, `read`, `search`, `edit`, `write`, … or an MCP/plugin tool
  alias), `paths` (the call's file must match a glob) and `outside` (the call has a file matching none of the
  globs). Every condition given must hold. Globs: `*` stays in a folder, `**` crosses folders, a glob
  without `/` matches a name anywhere.

### Stopping a reply while it streams: `abort`

An `abort` rule is off unless you write one (none ship). It is checked while the reply streams, not afterwards: the moment its `pattern` matches the reply's text (`watch: "text"`) or the arguments of a tool call being written (`watch: "tool"`), the core stops the stream, drops everything the model had written in that request (it is never kept in the history, and a half-streamed tool call never runs), and asks again with the rule's `message` added. Tool abort rules may use `paths` and `outside` against the call's `"path"` argument; they cannot name `tools`, `judge` or `suggestTool`. A path-scoped rule waits until the call has named its path.

```json
{
  "id": "no-env-writes",
  "watch": "tool",
  "action": "abort",
  "paths": ["**/.env*"],
  "pattern": "API_KEY|SECRET",
  "message": "Never write secrets into .env files; reference them from the secret store."
}
```

How often a turn may be retried is the core setting `model.streamAbortRetries` (default 1; 0 ends the turn with the notice instead of retrying). Each stop shows "Stopped by stream-rules: rule "<id>" matched" in the transcript note and, when retries run out, on the turn. `repeatMode` and `repeatGap` do not apply: the retry cap bounds abort rules.

### Judging a call with a model

A tool rule may add `judge`, a yes/no question about the call (at most 300 characters), and `suggestTool`, a tool the model is told to use instead:

```json
{
  "id": "migrations",
  "watch": "tool",
  "action": "hold",
  "tools": ["write", "edit"],
  "paths": ["db/**"],
  "judge": "Does this change alter a database migration that already shipped?",
  "suggestTool": "propose_migration",
  "message": "Shipped migrations are never edited."
}
```

When the rule's other conditions match, the call (its kind, target and arguments, cut to 1500 characters) and the question go to the **fast model** with `model.background` (needs that capability; it runs on your configured local or chosen model and is refused when offline mode is on or `runtime.backgroundModelTokens` is 0). The first word of the answer decides: `YES` makes the rule act as set (`remind`, `hold` or `stop`), `NO` lets the call through and the rule does not count as hit. `suggestTool` adds "Use <tool> instead." to the rule's words and to the refusal.

If the model gives no answer within `judgeSeconds` (1 to 4, default 3; the host cuts a hook off at 5), fails, or answers something other than yes or no, the rule acts as written and the refusal says "the judge did not answer, so the rule applied as written". `judgeEnabled: false` ignores every `judge`. A judge adds up to `judgeSeconds` before each matching call runs. Judge and `suggestTool` are for tool rules only.

Invalid settings are refused as a whole and `/rules` says why; until fixed no rule acts.

## Limits

- Except for `abort` rules, the plugin sees a reply when the **next request** is built (the next round of the same turn, or your next
  message), not while it streams. Abort rules see it as it streams, a few hundred characters behind at most, and only the
  newest 4096 characters of each question (a pattern needing more context than that can miss). A `stop` therefore keeps the matching reply from being sent on, but the
  reply itself has already been shown. A request is assembled in two passes, so a reminder normally still
  reaches the request that carries the reply; if the hooks run once, it comes one request later.
- Request hooks run without permission to store or publish anything. Hit counts and the last stop therefore
  live in the plugin's memory: they last while the plugin runs and are gone when it restarts.
- Deleting a chat drops its hit counts and held calls.
- The host does not hand `todo` calls to request hooks, so a rule cannot require "a todo call" to have
  happened; it can only react to the mention.
- A matched reply is judged once; later requests that still contain it do not stop again.
