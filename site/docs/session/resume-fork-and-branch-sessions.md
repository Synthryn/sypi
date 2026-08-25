# Resume, fork, and branch a session

Go back to earlier work and start a new line from any point in it.

```bash
sypi --continue
```

That reopens the newest session for the current folder, with its history on screen.

## Continue the last session

`--continue` (`-c`) picks the most recently modified session file for this folder. Add a message to send it on start.

```bash
sypi --continue "What did we change in the parser?"
```

If the folder has no saved session, SyPi starts a new one.

`sypi session continue` runs the same thing under the `session` command family.

## Pick an older session

```bash
sypi --resume
```

A picker opens before the session starts. The header reads `resume session (current folder)` and lists the sessions for this folder, newest first.

| Key      | What it does                                           |
| -------- | ------------------------------------------------------ |
| `tab`    | switch the scope between `current folder` and `all`    |
| `ctrl+s` | cycle the sort: `threaded`, `recent`, `fuzzy`          |
| `ctrl+n` | show only sessions that have a name                    |
| `ctrl+p` | show or hide the file path                             |
| `ctrl+d` | delete the highlighted session, after one confirm line |
| `esc`    | leave without picking                                  |

Type to filter. `re:<pattern>` matches as a regular expression. `"phrase"` matches the phrase exactly.

Cancelling prints `No session selected` and exits.

Inside a session, `/resume` opens the same picker and switches without restarting. It adds `ctrl+r` to rename the highlighted session. On success the status line reads `resumed session`.

## Open one session by id or path

```bash
sypi --session 0198f2c1
```

`--session` takes a full session id, the first characters of one, or a path to a `.jsonl` file. A partial id is matched against this folder's sessions first, then against every folder.

When the match belongs to another folder, SyPi asks before it does anything:

```
Session found in different project: /Users/you/projects/other
Fork this session into current directory? [y/N]
```

Answering `n` exits without a change.

`--session-id <id>` is different. It names an exact id in this folder and creates a session with that id when none exists:

```
Warning: No project session found with id 'nightly-run'; creating a new session with that id.
```

An id must be alphanumeric apart from `-`, `_`, and `.`, and must start and end with an alphanumeric character.

`--session`, `--continue`, `--resume`, and `--fork` cannot be combined. SyPi refuses before it starts:

```
Error: --continue, --resume cannot be combined
```

`--session-id` cannot be combined with `--session`, `--continue`, or `--resume`. `--no-session` cannot be combined with any of the four.

## Fork from an earlier message

```
/fork
```

The picker lists every user message in the session, newest selected. The header reads `fork from message`, and under it: `select a user message to copy the active path up to that point into a new session`.

Press `enter` on a message. SyPi writes a new session file holding the path from the root up to the message _before_ the one you picked, switches to it, and puts the text of the message you picked back in the composer so you can edit it and send it again. The status line reads `forked to new session`.

The new file records the old one as its parent, so the session picker can draw the thread.

`/clone` is an alias for `/fork`.

Forking needs a saved file. Before the first reply from the agent there is nothing on disk yet:

```
This session has not been saved yet. Wait for the first assistant response before cloning or forking it.
```

On the command line, `--fork` starts from a session instead of continuing it:

```bash
sypi --fork 0198f2c1
```

That copies the whole source session into a new file in the current folder and opens it. The source is left alone. Combine it with `--session-id` to give the copy a name of your choosing; SyPi refuses if that id is already in use in this folder.

## Move around the session tree

```
/tree
```

The `Session Tree` board draws every entry in the session, branches included, with the current position marked. `enter` moves the session to the selected entry. The next message becomes a child of that entry, so the abandoned branch stays in the file.

Before it moves, SyPi asks whether to carry the abandoned path across:

```
summarize branch?
  no summary
  summarize
  summarize with custom prompt
```

`summarize` spends one model call and writes a branch summary into the new branch. `no summary` drops the abandoned path from context. `esc` returns to the tree.

Keys on the board:

| Key                      | What it does                                   |
| ------------------------ | ---------------------------------------------- |
| `↑` `↓`                  | move                                           |
| `alt+left` `alt+right`   | fold or unfold a branch on macOS               |
| `ctrl+left` `ctrl+right` | fold or unfold a branch elsewhere              |
| `shift+l`                | edit the label on the selected entry           |
| `shift+t`                | show or hide label timestamps                  |
| `ctrl+x`                 | copy the selected entry's text                 |
| `ctrl+o`                 | cycle filters forward, `shift+ctrl+o` backward |

Five filters, each on its own key:

| Key      | Filter         | Shows                                           |
| -------- | -------------- | ----------------------------------------------- |
| `ctrl+d` | `default`      | messages and compaction, no bookkeeping entries |
| `ctrl+t` | `no-tools`     | the default view minus tool results             |
| `ctrl+u` | `user-only`    | user messages only                              |
| `ctrl+l` | `labeled-only` | entries you have labelled                       |
| `ctrl+a` | `all`          | every entry, labels and model changes included  |

The `treeFilterMode` setting picks which filter `/tree` opens with. It takes `default`, `no-tools`, `user-only`, `labeled-only`, or `all`.

## Reach these from a key instead of a command

Four keybinding actions ship with no key on them. Bind them in `~/.sypi/keybindings.json` to skip the slash command.

| Action id            | Opens              |
| -------------------- | ------------------ |
| `app.session.new`    | a new session      |
| `app.session.resume` | the session picker |
| `app.session.fork`   | the fork picker    |
| `app.session.tree`   | the session tree   |

See [Rebind a key](../configure/rebind-a-key.md) for the file format.

## Name a session

```
/name Parser rewrite
```

A bare `/name` opens a box prefilled with the current name. `esc` leaves the name unchanged.

The name is what the pickers show in place of the first message. `sypi session list` shows it too.

The core `sessions` extension sets a name for you after the first turn of a still-unnamed session, using the cheapest reachable model. It never renames a session you named. The `sessions.nameMax` profile field caps the length, default 60.

## Start a new session

```
/new
```

That leaves the current session on disk and starts an empty one in the same folder.

## List, show, and delete from the command line

```bash
sypi session list
```

```
0198f2c1-2b40-7a1e-9f10-6a3c4d5e6f70	Fix storage test	2026-08-06T07:13:10.000Z
```

Three tab-separated columns: id, name or first message, last activity. With no saved sessions the command prints `No saved sessions`.

`--all` lists sessions from every folder. `--mode json` prints a `schemaVersion` envelope instead:

```json
{
  "schemaVersion": 1,
  "command": "session.list",
  "sessions": [
    {
      "id": "0198f2c1-2b40-7a1e-9f10-6a3c4d5e6f70",
      "path": "~/.sypi/profiles/trusted/sessions/--Users-you-projects-app--/2026-08-05T09-12-44-031Z_0198f2c1-2b40-7a1e-9f10-6a3c4d5e6f70.jsonl",
      "cwd": "/Users/you/projects/app",
      "name": "Fix storage test",
      "created": "2026-08-05T09:12:44.031Z",
      "modified": "2026-08-06T07:13:10.000Z",
      "messageCount": 2,
      "firstMessage": "Fix the failing test in packages/storage"
    }
  ]
}
```

`sypi session show <id>` prints the header, the message count, and the entry count for one session. `sypi session delete <id>` removes the file after a `[y/N]` prompt; `--yes` skips the prompt. Every one of these accepts a full id, an id prefix, or a path.

An id prefix that matches two sessions is refused: `Session ID prefix is ambiguous: <value>`.

## Where session files live

One directory per project folder, under the state directory:

```
~/.sypi/profiles/trusted/sessions/--Users-you-projects-app--/
```

The directory name is the absolute path with the leading separator removed and every `/`, `\`, and `:` replaced by `-`, wrapped in `--`. Two checkouts of one repository at different paths get different directories.

Each session is one append-only JSONL file named `<timestamp>_<session-id>.jsonl`, where the timestamp has `:` and `.` replaced by `-`. The first line is the header: format version, id, start time, and the folder the session ran in. Entries after it carry an id and a parent id, which is what makes a session a tree rather than a list.

The file is created on the first reply from the agent, not on the first thing you type.

Three ways to move the directory, highest precedence first:

1. `--session-dir <path>` on the command line.
2. the `SYPI_CODING_AGENT_SESSION_DIR` environment variable.
3. the `sessionDir` setting in `settings.json`.

When none of those overrides is present, SyPi uses the active profile's
session directory, such as `~/.sypi/profiles/trusted/sessions/<cwd-key>/`.

`--no-session` keeps the session in memory and writes nothing.

Listing sessions reads every file, so SyPi keeps one summary per file in `~/.sypi/sypi/cache/sessions.json`, keyed by path, size, and modification time. Deleting that file costs one slow listing and no history.

## If a session will not open

**The file is not a session.** `Session file is not a valid SyPi session: <path>`. The first line of a session file must be a `session` header. A file SyPi did not write is refused rather than overwritten.

**The folder in the header is gone.** Resuming or importing a session whose recorded folder no longer exists asks you to pick a folder for it. Cancelling leaves the current session untouched and reports `resume cancelled`.

**Nothing matches.** `No session found matching '<value>'`. Run `sypi session list --all` and copy an id from the first column.

## Next

- [Shorten a long session](shorten-a-long-session.md) — what compaction drops, and when it fires on its own.
- [Save a session as HTML](save-a-session-as-html.md) — turn one session into a file you can send to someone.
- [Slash commands](../reference/slash-commands.md) — `/undo` puts your files back, which forking does not do.
