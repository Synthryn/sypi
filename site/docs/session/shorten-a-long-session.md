# Shorten a long session

Cut the session down when the context fills up, without losing the thread of the work.

```
/compact
```

SyPi replaces the older turns with one structured summary and keeps the newest turns whole. A spinner reads `compacting context … (escape to cancel)`, and a card lands in the transcript:

```
[compaction]

compacted from 128,340 tokens (ctrl+o to expand)
```

Press `ctrl+o` to read the summary.

## What compaction changes and what it does not

Compaction rewrites the **context**, which is the text the model sees on the next turn. It does not rewrite anything else.

- The transcript on your screen stays as it was.
- The session file keeps every entry. Compaction appends one `compaction` entry that names the first entry to keep; nothing is deleted.
- Your files are untouched. Compaction is not a revert.

One cost is worth knowing before you press it. The prompt-cache prefix your provider was reusing no longer matches, so the next turn pays full price for the new prefix. SyPi says so:

```
compaction: context replaced; previous prompt-cache prefix no longer applies
```

Time it at a task boundary, not in the middle of a change.

## Steer the summary

```
/compact focus on the migration steps and the schema decisions
```

Everything after `/compact ` is passed to the summarizing model as extra focus, on top of the standard format.

## What the summary holds

SyPi asks for one fixed shape, so a resumed session reads the same way every time:

| Heading                        | What lands there                              |
| ------------------------------ | --------------------------------------------- |
| `## Goal`                      | what you are trying to accomplish             |
| `## Constraints & Preferences` | requirements you stated, or `(none)`          |
| `## Progress`                  | `Done`, `In Progress`, and `Blocked` lists    |
| `## Key Decisions`             | each decision and its reason, carried forward |
| `## Next Steps`                | a numbered list                               |
| `## Critical Context`          | anything else worth keeping                   |

Under the summary, SyPi appends the file paths it saw. Files that were only read go in a `<read-files>` block, files that were written or edited in a `<modified-files>` block. Those lists survive the next compaction, so a file touched twenty turns ago is still named.

Compacting a session that was compacted before does not start over. The previous summary is given to the model as `<previous-summary>` and updated in place.

## What is kept

SyPi walks backwards from the newest entry and keeps roughly 20,000 tokens of recent turns. That figure is the `compaction.keepRecentTokens` setting.

Three rules bound the cut:

- The cut lands on a user or assistant message, never on a tool result. A tool call and its result stay together.
- If the cut falls inside a turn, the earlier half of that turn is summarized separately so the kept half is not orphaned.
- The newest 40,000 tokens of tool output and plan content are protected. They are never summarized, whatever the token budget says. This floor is fixed in the product and has no setting.

Tool results sent for summarizing are trimmed to 2,000 characters each. The summary is written from a serialized copy of the conversation, not from the live messages, so the model summarizes rather than continues.

## When SyPi compacts on its own

Three triggers, in the order you meet them.

**At about 85 percent full, SyPi tells the agent.** A hidden message says compaction is recommended but not required, and points the agent at the `compact` tool so it can choose a natural boundary. Nothing happens to your context. You see no card. The message is sent once per crossing.

**At the cut point, SyPi compacts.** The cut is a fraction of the model's context window. The default is 0.8. The `compaction.threshold` profile field changes it:

```json
{
  "compaction": {
    "threshold": 0.7
  }
}
```

The spinner reads `auto-compacting … (escape to cancel)`. There is no automatic retry: the agent has already answered, and you continue by typing.

When the window size is unknown, SyPi falls back to a reserve rule instead: it compacts once the context passes the window minus `compaction.reserveTokens`, which is 16,384 by default.

**On a context-overflow error, SyPi compacts and retries once.** The spinner reads `context overflow detected, auto-compacting … (escape to cancel)`. The failed reply is dropped from context before the retry. A second overflow in the same session stops the loop:

```
Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model.
```

`escape` cancels a running compaction, automatic or manual.

## A larger model instead of a smaller context

Before either automatic trigger compacts, SyPi looks for a way out. It takes the smallest model you are signed in to whose context window is strictly larger than the current one, switches to it, and skips the compaction:

```
compaction: promoted <provider>/<model> to <provider>/<model>; context kept
```

Turn that off with the `compaction.promote` profile field:

```json
{
  "compaction": {
    "promote": false
  }
}
```

## Turn automatic compaction off

The profile field switches it off for one profile:

```json
{
  "compaction": {
    "autoCompact": false
  }
}
```

The `compaction.enabled` setting in `settings.json` switches it off everywhere:

```json
{
  "compaction": {
    "enabled": false
  }
}
```

With either one off, `/compact` still works. Nothing fires on its own, and a full context becomes a provider error you have to handle.

## Set a different cut point per model

A fixed reserve lands at a very different fill on a 200k window and a 1M one. `~/.sypi/compaction.json` states the cut per model. SyPi seeds it empty on first start:

```json
{
  "rules": []
}
```

A rule matches on `model` (exact id), `regex`, or `versionMin`/`versionMax` bounds, and states the cut as `fraction`, `maxTokens`, or both:

```json
{
  "rules": [
    { "model": "gpt-5.1", "maxTokens": 300000 },
    { "regex": "^claude-", "fraction": 0.75 },
    { "versionMin": "4", "fraction": 0.9, "maxTokens": 700000, "combine": "and" }
  ]
}
```

`combine` decides how `fraction` and `maxTokens` work together. `or` is the default and fires at whichever comes first. `and` waits for both.

Matching is by kind, not by position: an exact `model` beats a `regex`, and a `regex` beats version bounds. Within one kind the first listed rule wins. A model that matches nothing falls back to the profile threshold.

The file fails closed. One bad rule rejects the whole file, and SyPi warns on start rather than relaxing the cut:

```
sypi-compaction: compaction.json is malformed — using no per-model rules
```

## Keep the full detail on disk

Set the `compaction.segments` profile field and SyPi writes what it summarized into markdown files before it drops them:

```json
{
  "compaction": {
    "segments": true
  }
}
```

The files land in `~/.sypi/compaction/segments/<session-id>/`, twenty messages per file, named `segment-000.md` upward. SyPi then sends the agent a hidden message listing the paths, so it can read one back with its file-read tool when it needs a specific detail. The directory is `0700`, and the files `0600`.

Turn this on in the profile that should own the compaction behavior. The
compaction segment files remain runtime artifacts and should be treated as
session data, not credentials.

## Trim stale tool output instead

Compaction is not the only lever. SyPi also replaces old, large tool results that no longer matter:

```
[sypi: 31240 chars of earlier `bash` output pruned to save context — re-run the tool if you need that detail again.]
```

This runs on every turn, before the request. It only acts when tool output totals more than 40,000 characters and at least 20,000 characters are eligible. Results from the two most recent user turns are never touched, and neither are results from `skill`, `memory`, `goal`, `recall`, or `unfold` tools.

Turn it off with the `compaction.truncateToolResults` profile field set to `false`.

## Let the agent compact itself

The core `compaction` extension gives the agent a `compact` tool with two operations. `op:"now"` compacts immediately. `op:"request_condensation"` summarizes from the current point, which is what the 85-percent message asks for. An `instructions` argument steers the summary the same way `/compact <text>` does.

The tool needs no install. Automatic compaction, overflow recovery, and the summary format stay with SyPi either way.

## Put a dropped fact back

The optional memory extension can re-run its search against the fresh summary and re-inject what it
recovers, so a fact the summary dropped comes back. Set `memory.reSearch` in the profile. See
[Remember things between sessions](../extend/remember-things-between-sessions.md).

## Run your own command around a compaction

Two of the eight hook events fire here. `session_before_compact` runs before the summary is generated and can cancel it. `session_compact` runs after the entry is saved. See the `hooks` block in [Profile fields](../reference/profile-fields.md#hooks).

## If compaction refuses

**`Already compacted`.** The newest entry is a compaction entry. Send a message first.

**`Nothing to compact (session too small)`.** There is nothing older than the protected recent window. Keep working.

**`Summarization failed: summary was truncated at the <n>-token output cap; not persisting a partial summary`.** The model ran out of output tokens mid-summary. SyPi refuses to save half a summary, because every later resume would read it. Raise `compaction.reserveTokens` in `settings.json` or switch to a model with a larger output cap.

**`Compaction cancelled`.** You pressed `escape`. Nothing was written.

**Nothing happens at all.** Check that `compaction.autoCompact` is not `false` in the active profile and that `compaction.enabled` is not `false` in `settings.json`.

## Next

- [Read the statusline](read-the-statusline.md) — the context, token, and cost counters that tell you how close the cut is.
- [Resume, fork, and branch a session](resume-fork-and-branch-sessions.md) — the tree view, where compaction entries appear as their own nodes.
- [Change the model](change-the-model.md) — a larger context window instead of a shorter session.
