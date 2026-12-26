# Checkpoints

Keeps the bytes of every file the agent is about to edit or write, grouped per turn, so you can look at what a turn changed and put it back. Nothing leaves the machine; snapshots live in the package's private data folder, not in your workspace, and need no git.

- **`/rewind`** opens a panel: turns newest first, each with its files, a diff per file, and buttons to **Restore this turn**, **Restore this file**, **Redo** what was restored, and **Rewind to before this turn** (that turn and every later one, newest first).
- **`/undo`** reverts the files the agent changed in its last turn that is not already reverted. **`/redo`** brings back the turn reverted last. A file that holds your own later edits is reported as a conflict and nothing is written until you agree.
- **`/checkpoints`** lists the files the agent changed in its last turn with +/- line counts. The same "Files changed" card appears after every turn that changed files (`changesCard`), and the status line shows the session's total as `+N -M` (`statusCount`; pressing it opens `/rewind`).
- **Prompts come back.** Rewinding to before a turn offers a button that puts that turn's prompt back in the message box to edit; the panel also has an **Edit this prompt** button per turn. With `editPromptOnUndo`, `/undo` offers the same.
- **Never a silent overwrite.** Each file is compared with what the agent left. If you (or a command, or another tool) changed it since, nothing is written: the panel names the files and offers **Overwrite anyway** or **Keep my files**. A file you overwrote this way is itself kept, so a redo brings your version back.
- **Inside a git repository** the panel also points at `git diff` and `git restore -- <path>` (setting `gitHint`); checkpoints are independent of git and cover changes since the agent started editing.

A turn is one agent run. The snapshot is taken in the request hook just before the edit or write, and the result is read at the next model request, which is what a later restore expects to find.

## Install

```sh
sypi --plugin install checkpoints
```

Or open `/plugins` in a session, choose **Checkpoints**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## Package settings

| Setting            | Meaning                                                                                        | Default  |
| ------------------ | ---------------------------------------------------------------------------------------------- | -------- |
| `enabled`          | Take checkpoints at all                                                                        | true     |
| `maxTurns`         | Turns kept per session (1-500); the oldest go first                                            | 50       |
| `maxAgeDays`       | Days a turn (and an idle session's record) is kept (1-365)                                     | 14       |
| `maxFileBytes`     | A larger file is listed but not snapshotted, so it cannot be restored (1 KiB - 64 MiB)         | 1048576  |
| `maxTotalBytes`    | Snapshot bytes kept per session (1 MiB - 2 GiB); the oldest turns go first, the newest is kept | 67108864 |
| `rememberPrompts`  | Label a turn with the first words of its prompt (stored on disk)                               | true     |
| `diffLines`        | Diff lines drawn per file in the panel (10-400); shrinks further if the panel would not fit    | 60       |
| `turnsShown`       | Turns listed in the panel (1-20)                                                               | 8        |
| `filesShown`       | Files listed per turn (1-24)                                                                   | 12       |
| `gitHint`          | Suggest git commands inside a repository                                                       | true     |
| `changesCard`      | Show the "Files changed" card after each turn that changed files                               | true     |
| `statusCount`      | Show `+N -M` (lines added and removed this session) in the status line                         | true     |
| `editPromptOnUndo` | `/undo` also offers the turn's prompt back in the message box (rewinding always does)          | false    |
| `captureCommands`  | Inside a git repository, also catch files changed by commands the agent runs (see Limits)      | false    |

## Limits

Only the agent's own edit and write calls are checkpointed. Files changed by a command it runs (a formatter, a build, `rm`) are not tracked unless `captureCommands` is on and the workspace is a git repository: then the working tree is hashed through a private temporary git index and object folder around each command (your repository, its index and its objects included, is untouched; ignored files are skipped; a command is not tracked while the changed and untracked files exceed `maxTotalBytes`) and the differences join the turn, so `/undo` restores them. Without git, use git for those. Symlinks and anything that is not a regular file are not snapshotted, and a restore never writes through a folder that links out of the workspace. Snapshots are kept per workspace and session; a new session starts with an empty list.

## Context checkpoints (model tools)

Separate from file snapshots, the model can keep its own context short:

- `context-checkpoint` saves a point with a short goal before exploratory work. While it is open, each request reminds the model to finish with a report.
- `context-rewind` ends the exploration with a concise report. From then on every request carries the report in place of everything since the checkpoint; stored history and the transcript are untouched, and files are not reverted (use `/rewind` for files).
- `new-context` starts a new session seeded with a handoff note, recorded as a handoff from the current one like `/handoff`. It asks for your consent on every call and starts once the current run has ended.

These are tools, not slash commands, so nothing here needs hiding.
