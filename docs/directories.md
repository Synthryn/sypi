# Added directories

A session works in one directory, the workspace. For work across repositories,
`/add-dir <path>` adds another existing directory to **this session** and `/dirs`
lists the session's directories and removes the added ones.

| Command           | What it does                                                                                  |
| ----------------- | --------------------------------------------------------------------------------------------- |
| `/add-dir <path>` | Adds `<path>`: absolute, `~/...`, or relative to the workspace. It must exist and be a folder |
| `/dirs`           | The workspace and the added directories; the trash button removes one                         |

A directory the workspace already contains (or is) is refused, as is one added twice. A
session holds at most 16.

## What an added directory changes

- **Agent tools.** `read`, search, edit and write accept an absolute path inside an
  added root (the instructions list the roots). A relative path still means the
  workspace root. Each root gets the very same checks as the workspace: a symlink
  anywhere on the path is refused, the file's identity and revision are checked, and the
  root takes the workspace's root-wide grants (a grant on only a sub-folder of the
  workspace gives an added root nothing). A path outside the workspace and every added
  root is refused, `..` segments included. Commands, the shell and workspace-wide
  search stay in the workspace.
- **Approvals.** A file approval names its root (`root: /path`), and the full path.
  Calls in an added root always ask: the "always allow" patterns are by
  workspace-relative path, so none is offered for them.
- **`@` mentions and the explorer.** `@/path/in/added/root` completes and attaches the
  file (an absolute path is only accepted inside an added root, links out of it are
  refused). `/files` lists each added root under a heading of its own, closed until you
  open it; its filter searches the workspace only.

## Per session, saved with it

The directories are the session's profile's Context setting `directories` (a JSON
list of absolute paths). `/add-dir` and removal save the profile at once, so a restart
keeps them and another session never sees them. They are never exported with a profile
and import refuses them. Forking or handing a session off copies its profile, so the
new session starts with the same directories.

A run keeps the roots it was admitted with: removing a directory reaches the next
message, not one already running or queued before the removal. A directory that has
disappeared since is left out of the next run.

## `/wt` (a session in its own git worktree) is not added

The subagent worktrees are owned by one child run: they are made under the runtime's
state directory, branch from the parent's HEAD as `sypi/child-*`, are swept (deleted
when clean) at the next runtime start, and their only exit is a patch applied back into
the parent workspace. Moving a _session_ into one would need the opposite lifecycle
(kept after the runtime exits, branch the user owns) and a way to carry the
conversation to the runtime that serves the new directory; `/cd` today opens a new
session there. Neither fits the existing machinery cleanly, so `git worktree add ../feature`, then `/cd ../feature` (and `/add-dir` for the original
checkout), stays the way.
