# Remember things between sessions

Store notes the agent finds again in a later session, on this machine only.

Open Settings > Extensions and select the local
`./packages/extensions/optional/sypi-memory` package.

`memory` is an optional extension. It does not ship in the product, so nothing remembers anything until you install it.

Selecting `memory` in Settings > Extensions resolves through the catalog to
`@synthryn/sypi-memory` on npm once the registry carries it (nightly
prereleases and release builds); until then, the path in your checkout installs
the same package.

## Look at what is stored

```
/memory
```

The board lists the ten most recent notes, newest first, from this project and from the global bucket. Each row shows the note and its id.

| Key          | What it does                            |
| ------------ | --------------------------------------- |
| `enter`      | show the full text of the selected note |
| `f`          | delete the selected note                |
| `q` or `esc` | close                                   |

With nothing stored, SyPi says `no memories`.

## Search your notes

```
/memory retry policy
```

The same board, ranked by meaning rather than by substring. Up to five notes come back, each row showing its score. Search applies no relevance floor, so a weak match still appears with a low score. `no matching notes` means the store held nothing at all for this project.

## Delete one note

```
/memory forget a1b2c3d4
```

```
forgot a1b2c3d4
```

An id that is not there answers `no note with id a1b2c3d4`.

## What the agent can do

The extension registers one `memory` tool with four operations.

| Operation   | Arguments                | What it does                              |
| ----------- | ------------------------ | ----------------------------------------- |
| `op:add`    | `text`, optional `scope` | saves one note                            |
| `op:search` | `query`, optional `k`    | recalls notes by meaning, five by default |
| `op:forget` | `id`                     | deletes one note                          |
| `op:why`    | `id`                     | reports where a note came from            |

`op:why` answers with the trigger, the session, and the time:

```
origin: capture:shutdown · session 2026-08-05T09-12-44-031Z_0198f2c1 · 2026-08-05T23:40:11.482Z
```

The `/memory` command and the tool share one store, so what you delete is gone for the agent too.

## Project notes and global notes

`op:add` writes to the current project by default. `scope: "global"` writes to a bucket every project can read.

Recall reads both and prefers the project bucket. Project notes also fade: a note is scored down as it ages, with a half-life of seven days. Global notes do not fade, because they are meant to be standing facts.

Use `global` for things that are true wherever you work. Use the default for anything about one repository.

## What the agent sees each turn

Before each turn, the extension searches your notes with your latest message as the query and prepends the top three, if they clear a relevance floor of 0.35. A larger store therefore does not mean a larger prompt.

Scoring is local. There is no per-turn model call and no network request.

## What gets stored without you asking

Two writers are always on, and two are opt-in.

**Failed commands, always on.** Every tool call is recorded as a command and an error flag. At the end of a session, the extension pairs each failed command with the call that fixed it and stores a short lesson keyed to the failing command. When you run that exact command again in a later session, the agent gets one hint: you ran this before, it failed, this is what worked. A command it has not seen adds nothing. No model call is involved.

**A scan on everything recalled, always on.** A stored note is text that enters the model's context, so a poisoned note is an attack. Every recalled note is checked against a pattern list for instruction-override text, exfiltration shapes, and unicode tricks immediately before it is used. A hit becomes `[BLOCKED: <class>]` in context and is logged to `~/.sypi/memory/blocked.log`. The note itself is not changed, and `/memory` still shows it to you so you can read it and delete it.

**Fact capture, opt-in.** Set `memory.autoCapture` in the profile:

```json
{
  "memory": {
    "autoCapture": true
  }
}
```

At a session boundary — shutdown, or immediately before a compaction — one call to the cheapest model you are signed in to reads the turn buffer and picks out durable facts: project conventions, commands that work, decisions, stable preferences. The result is bounded hard: at most twelve facts, at most 240 characters each. Each survivor is compared against what is already stored and dropped if it is a near-duplicate. Every failure path is a no-op, so capture never breaks a shutdown.

**Consolidation, opt-in.** Set `memory.dream`:

```json
{
  "memory": {
    "dream": true
  }
}
```

At shutdown, the extension merges clusters of near-duplicate notes into single notes and deletes the originals. Two gates keep it rare: at least four hours and at least three sessions since the last run, both required. A merged note is written before its originals are removed, so a crash mid-merge leaves a duplicate rather than a hole.

**Recovery after compaction, opt-in.** Set `memory.reSearch` and the extension re-runs its search against the fresh compaction summary and injects what it recovers. A summary that dropped a fact you still have stored gets it back. It fires at compaction time only.

## Where the data lives

| Path                           | What it holds                    |
| ------------------------------ | -------------------------------- |
| `~/.sypi/memory/memory.db`     | every note and its vector        |
| `~/.sypi/memory/failures.json` | failed commands and their fixes  |
| `~/.sypi/memory/blocked.log`   | notes the injection scan blocked |

Nothing is written into your repository. The directory is created `0700`.

Deleting `memory.db` deletes every note in every project. There is no other copy.

Notes are stored as plain text in a local file. **Never store a password, an API key, a token, or anything else you would not want an agent to paste into a prompt.** Recall injects notes into context automatically, so anything you save can end up in a request to a model provider.

## What it needs on your machine

Notes are embedded with the `bge-small-en-v1.5` model, 384 dimensions, through `fastembed`. The model file downloads once on first use and everything after that runs offline. The store is a `sqlite-vec` file opened through Node's built-in SQLite.

Two native pieces are probed at start. If one is missing, the extension says so and keeps going in a reduced form:

```
natives: vector search over saved notes unavailable - notes are searched in memory and are not kept between sessions
```

```
natives: on-device embeddings unavailable - note capture and recall are off until an embedder is available
```

The warning appears where you are already looking at memory, so a quiet degradation is not left for you to infer.

## If nothing comes back

**Notes exist but never reach the agent.** Per-turn recall drops anything under 0.35. Run `/memory <query>` with the words you expect the agent to use and read the scores. Rewrite a note that scores low.

**A note is stored under the wrong project.** The project bucket is keyed by the folder's basename plus a hash of its absolute path. Two checkouts of one repository at different paths do not share notes. Store it with `scope: "global"` instead.

**Nothing is captured automatically.** `memory.autoCapture` is off by default, and capture also needs a provider you are signed in to. With no reachable model, the pass is skipped.

**`/memory` is not a command.** The extension is not installed or not enabled. See [A command or extension is missing](../fix/an-extension-or-command-is-missing.md).

## Next

- [Install an extension](install-an-extension.md) — the install command, what it records, and what to read first.
- [Add a skill](add-a-skill.md) — a file of instructions the agent reads on a matching task, which is a better fit for a rule than a note.
- [Shorten a long session](../session/shorten-a-long-session.md) — what compaction drops, and the memory setting that puts it back.
