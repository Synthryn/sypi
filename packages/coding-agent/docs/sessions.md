# Sessions

SyPi saves conversations as sessions. Sessions support continued work,
branching from earlier turns, and navigation through previous paths.

## Session Storage

Sessions auto-save to `~/.sypi/sessions/`, organized by working directory. Each session is a JSONL file with a tree structure.

```bash
sypi -c                  # Continue most recent session
sypi -r                  # Browse and select from past sessions
sypi --no-session        # Ephemeral mode; do not save
sypi --name "my task"    # Set session display name at startup
sypi --session <path|id> # Use a specific session file or partial session ID
sypi --fork <path|id>    # Fork a session file or partial session ID into a new session
```

Use `/session` in interactive mode to see the current session file, session ID, message count, tokens, and cost.

For the JSONL file format and SessionManager API, see [Session Format](session-format.md).

## Session Commands

| Command             | Description                                              |
| ------------------- | -------------------------------------------------------- |
| `/resume`           | Browse and select previous sessions                      |
| `/new`              | Start a new session                                      |
| `/name <name>`      | Set the current session display name                     |
| `/session`          | Show session stats and choose import or export           |
| `/history`          | Browse recent turns; navigate, fork, or restore files    |
| `/tree`             | Open history with navigation as the default              |
| `/fork`             | Open history with forking as the default                 |
| `/clone`            | Duplicate the current active branch into a new session   |
| `/compact [prompt]` | Summarize older context; see [Compaction](compaction.md) |
| `/share`            | Upload as private GitHub gist with shareable HTML link   |

Bare `/export` and `/import` open the same `/session` board. Enter file paths inside the board.

## Resuming and Deleting Sessions

`/resume` opens an interactive session picker for the current project. `sypi -r` opens the same picker at startup.

The picker supports these actions:

- search by typing
- toggle path display with Ctrl+P
- toggle sort mode with Ctrl+S
- filter to named sessions with Ctrl+N
- rename with Ctrl+R
- delete with Ctrl+D, then confirm

When available, sypi uses the `trash` CLI for deletion instead of permanently removing files.

## Naming Sessions

Use `/name <name>` to set a human-readable session name:

```text
/name Refactor auth module
```

Set the name at startup with `--name` or `-n`:

```bash
sypi --name "Refactor auth module"
sypi --name "CI audit" -p "Review this build failure"
```

Named sessions are easier to find in `/resume` and `sypi -r`.

## Browsing and branching with `/history`

Sessions remain append-only trees internally, but the history UI presents them as a flat list of meaningful user turns. Active-path prompts appear first from newest to oldest; prompts from alternate paths follow with an `alternate` label. This keeps branch switching available without making you parse a graph.

### History controls

| Key      | Action                                              |
| -------- | --------------------------------------------------- |
| ↑/↓      | Move through prompts                                |
| Enter    | Navigate to the selected prompt                     |
| `t`      | Navigate to the selected prompt                     |
| `f`      | Fork a new session from the selected prompt         |
| `r`      | Open bidirectional file-checkpoint restore          |
| Escape/q | Close without changing the session                  |
| Mouse    | Hover to select; click to use the command's default |

Navigation moves the conversation to the selected user turn so you can edit and resubmit it on a new path. Forking creates a separate session file and places the selected prompt in the editor. `/tree` and `/fork` are hidden compatibility routes that open this same list with navigation or forking as the Enter/click default.

## `/tree`, `/fork`, and `/clone`

| Feature     | `/history` or `/tree`         | `/fork`                                    | `/clone`                                 |
| ----------- | ----------------------------- | ------------------------------------------ | ---------------------------------------- |
| Output      | Same session file             | New session file                           | New session file                         |
| View        | Flat recent-turn list         | Same list, fork is the default             | Current active path                      |
| Typical use | Explore alternatives in place | Start a new session from an earlier prompt | Duplicate current work before continuing |
| Summary     | Optional branch summary       | None                                       | None                                     |

Use `/history` with `t` to keep alternatives together. Use `f`, `/fork`, or `/clone` for a
separate session file.

## Branch Summaries

When `/tree` switches away from one branch to another, sypi can summarize the abandoned branch and attach that summary at the new position. This preserves important context from the path you left without replaying the whole branch.

When prompted, choose one of:

1. no summary
2. summarize with the default prompt
3. summarize with custom focus instructions

See [Compaction](compaction.md) for branch summarization internals and extension hooks.

## Session Format

Session files are JSONL and contain message entries, model changes, thinking-level changes, labels, compactions, branch summaries, and extension entries.

For parsers, extensions, SDK usage, and the full SessionManager API, see [Session Format](session-format.md).
