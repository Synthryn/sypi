# sypi-checkpoint

Optional checkpoint and recovery surface for SyPi. It uses only the public
coding-agent extension API and host-resolved scoped settings.

The surface half of the core checkpoint subsystem. Package core owns the shadow
repo — the store, its serialization, and every git call against it. This
extension owns what only an extension can: the tool, `/undo`, and the session
entries mapping a snapshot to a point in the conversation. The automatic
snapshots are core's — the agent session drives them around each turn and each
successful tool result; every snapshot this extension takes is `manual`.

Shadow-repo safety net: every successful `write`/`edit`/`bash` tool result — plus manual `checkpoint op:snapshot`, each `turn_start`, and `session_before_fork` — commits the working tree into a separate git repo at `sypi/checkpoints/<slug>/` (git-dir there, work-tree = project cwd), so the project repo never gains a `.git`, stash, or history noise. Snapshots dedup when the tree is unchanged. Each auto-snapshot records an op-derived intent label (the triggering tool plus its `op`, e.g. `write` or `ast_edit apply`) so the list reads as an action timeline with zero user effort. `op:list` prints `index shortid intent-label @bookmarks` newest first; `op:restore` takes a `ref` (commit id, list index, or bookmark name) and a `mode` — `files` checks the snapshot out into the working tree (files created after the snapshot are left in place), `conversation` resolves the session entry the checkpoint maps to and asks the host to rewind to it (reporting plainly when no mapping was recorded, the runtime offers no rewind, or the user cancels), and `both` does both. `op:snapshot` also takes an optional `label` — a movable named pointer (a git tag in the shadow repo) attached to the snapshot and navigable later as `op:restore ref:<label>`. `op:restore_file` takes a `file` and reverts that single file to its content in the last checkpoint (shadow HEAD), falling back to `git show HEAD:<path>` when no checkpoint holds it, written back with a direct file write — it uses only read-only git (no `stash`/`checkout`/`reset`), so it is the recovery path when a permission policy blocks mutating git; the HEAD lookup runs from the file's own directory so it resolves inside a nested repo even when the session cwd is a parent-of-repos workspace root, and a file present in neither the checkpoint nor HEAD produces a clear warning instead of a silent no-op.

`/undo` is an honest, files-only revert: it restores the working tree to the pre-turn snapshot (the shadow commit captured at the last `turn_start`) via the same shadow checkout as `op:restore mode:files`. It does **not** rewind the conversation — the session is not a checkpoint — and the notification says so plainly (`reverted files to pre-turn <id> … conversation not rewound`). Before any turn has run it reports there is nothing to revert.
