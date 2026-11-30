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

The directories belong to the session alone. The runtime keeps them in its private state
directory, keyed by the workspace and the session (the session's profile id), and never in
the profile: another session, another workspace sharing the same state directory, a profile
export or import, and a copy of the profile never carry them. `/add-dir` and removal write at
once, so a restart keeps them.

- **New, forked and handed-off sessions start with none.** They are never copied, whatever
  the source session held; add them again where they are needed.
- **Subagent runs** use the session of the run that started them and get its directories
  only when they run on that session's profile; a child on its own profile gets none.
- A run keeps the roots it was admitted with: removing a directory reaches the next
  message, not one already running or queued before the removal. A directory that has
  disappeared since is left out of the next run.

## What is refused

The agent's file tools reach everything under a root, so the runtime (not just the
command) refuses, with the reason shown:

- the filesystem root `/` and your home directory;
- a directory that contains the workspace (a parent of it), or is or lies within it;
- a directory that is, contains or lies within the runtime's state directory, `SYPI_HOME`
  or `~/.sypi` (a link to one is refused too, the real path counts);
- system directories: `/etc`, `/usr`, `/bin`, `/sbin`, `/System`, `/Library`, `/dev`,
  `/proc`, `/sys`, `/boot`, `/lib`, `/var/lib`, `/var/log` and the like, and the folders
  that hold other people's data (`/Users`, `/home`, `/Volumes`, `/var`, `/private`, `/opt`).

Anything else you name is accepted, so keep roots to the repositories you mean to work in.

## `/wt` (a session in its own git worktree) is not added

The subagent worktrees are owned by one child run: they are made under the runtime's
state directory, branch from the parent's HEAD as `sypi/child-*`, are swept (deleted
when clean) at the next runtime start, and their only exit is a patch applied back into
the parent workspace. Moving a _session_ into one would need the opposite lifecycle
(kept after the runtime exits, branch the user owns) and a way to carry the
conversation to the runtime that serves the new directory; `/cd` today opens a new
session there. Neither fits the existing machinery cleanly, so `git worktree add ../feature`, then `/cd ../feature` (and `/add-dir` for the original
checkout), stays the way.
