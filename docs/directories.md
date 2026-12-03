# Added directories

A session works in one directory, the workspace. For work across repositories,
`/add-dir <path>` adds another existing directory to **this workspace** and `/dirs`
lists the workspace's directories and removes the added ones.

| Command           | What it does                                                                                  |
| ----------------- | --------------------------------------------------------------------------------------------- |
| `/add-dir <path>` | Adds `<path>`: absolute, `~/...`, or relative to the workspace. It must exist and be a folder |
| `/dirs`           | The workspace and the added directories; the trash button removes one                         |

A directory that is (or lies in) the workspace is refused, as is one added twice. A
workspace holds at most 16.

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

## Per workspace, remembered

The directories belong to the workspace. The runtime keeps them in its private state
directory, keyed by the workspace, and never in the profile or the repository: a repository
cannot add folders to itself, another workspace sharing the same state directory never sees
them, and a profile export or import never carries them. The RPC that changes them
(`client.workspace.directories`) answers only the user, never an agent. `/add-dir` and removal
write at once, so a restart keeps them.

- **Every session in the workspace sees them**: new, forked, handed-off and restarted
  sessions, on any profile.
- **Subagent runs** in the workspace get them too.
- A run keeps the roots it was admitted with: removing a directory reaches the next
  message, not one already running or queued before the removal.
- Roots are checked again each time a run is admitted. One that has disappeared, is no longer
  a directory, was replaced by (or now runs through) a symlink, or now falls in the workspace
  or SyPi's state is left out of that run.

## MCP servers

The workspace and its added directories are what an MCP server learns when it asks for your
workspace folders (`mcp.roots`, see [extensions](extensions.md)). Adding or removing a directory
tells the servers that were given the folders that the list changed.

## What is refused

The agent's file tools reach everything under a root, so the runtime (not just the
command) refuses, with the reason shown:

- the workspace itself or anything inside it;
- SyPi's own state: the runtime's state directory, `SYPI_HOME` or `~/.sypi`, or anything inside
  one (a link to one is refused too, the real path counts).

## Broad roots are allowed, with a warning

These are accepted, but `/add-dir` reports a warning and `/dirs` shows it beside the root
(the RPC reply carries it as `warnings`):

- the filesystem root `/` and your home directory;
- a directory that contains the workspace (a parent of it);
- system directories: `/etc`, `/usr`, `/bin`, `/sbin`, `/System`, `/Library`, `/dev`,
  `/proc`, `/sys`, `/boot`, `/lib`, `/var/lib`, `/var/log` and the like, and the folders
  that hold other people's data (`/Users`, `/home`, `/Volumes`, `/var`, `/private`, `/opt`).

Everything under such a root is reachable by the agent's file tools, including SyPi's own
state when the root holds it, so keep roots to the repositories you mean to work in.

## `/wt` (a session in its own git worktree) is not added

The subagent worktrees are owned by one child run: they are made under the runtime's
state directory, branch from the parent's HEAD as `sypi/child-*`, are swept (deleted
when clean) at the next runtime start, and their only exit is a patch applied back into
the parent workspace. Moving a _session_ into one would need the opposite lifecycle
(kept after the runtime exits, branch the user owns) and a way to carry the
conversation to the runtime that serves the new directory; `/cd` today opens a new
session there. Neither fits the existing machinery cleanly, so `git worktree add ../feature`, then `/cd ../feature` (and `/add-dir` for the original
checkout), stays the way.
