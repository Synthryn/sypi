# Project init

`/init` studies the workspace and drafts the instructions file a coding agent reads before working in it (an `AGENTS.md`-style file). Nothing is written until you approve.

## Install

```sh
sypi --plugin install init
```

Or open `/plugins` in a session, choose **Project init**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## Use

1. `/init` scans the workspace read-only: build, test, lint and format commands from `package.json` (with the package manager the lockfile names), `Cargo.toml`, `go.mod`, `Makefile` and `pyproject.toml`; the folder layout (each folder with its own description when it has one); conventions from config files (`.editorconfig`, formatter and linter configs, strict TypeScript, pinned toolchains, hooks, CI); and the context files that already exist.
2. A child role (`analyst`, bound to your profile's model, read-only tools) refines that draft: it may read files to confirm commands and conventions. If the model cannot answer or its reply is not a usable document, the scan-based draft is shown and the panel says why.
3. The panel shows the result as a diff. For a new file every line is an addition; for an existing file you see exactly what changes. Existing hand-written sections are kept: the model is told to preserve every rule in it, and the scan-based draft only replaces the sections it generates (`Overview`, `Commands`, `Project layout`, `Conventions`, `Before you finish`) and appends missing ones.
4. **Save** writes the file; **Edit** opens the draft in a text field (then **Review changes** shows the diff again); **Cancel** drops it.

Saving is refused when the file changed after the preview, a symlink or other non-regular file is at the target, or the file is larger than 256 KiB. An existing file is replaced atomically (written beside it, then renamed) and keeps its permissions.

## Package settings

| Setting         | Meaning                                                                                     | Default                                                                          |
| --------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `fileName`      | The instructions file, a plain name in the workspace root                                   | `AGENTS.md`                                                                      |
| `sections`      | Sections drafted, in order: `overview`, `commands`, `layout`, `conventions`, `verification` | all five                                                                         |
| `useModel`      | Let the child role refine the draft; `false` drafts from the scan alone                     | `true`                                                                           |
| `role`          | The child role id that refines the draft                                                    | `analyst`                                                                        |
| `maxBytes`      | Largest draft (2000-16000)                                                                  | 8000                                                                             |
| `layoutDepth`   | Folder levels listed (1-3)                                                                  | 2                                                                                |
| `layoutEntries` | Folders listed (5-100)                                                                      | 30                                                                               |
| `contextFiles`  | Existing files whose presence informs the draft                                             | `AGENTS.md`, `README.md`, `CONTRIBUTING.md`, `DEVELOPMENT.md`                    |
| `ignore`        | Folder names never listed                                                                   | `.git`, `node_modules`, `dist`, `build`, `coverage`, `target`, `.cache`, `.sypi` |

## Authority and data access

The manifest requests `child.delegate` (the refining child) and `presentation.publish`. The host protocol has no file-write effect, so the package reads the workspace itself (small config files only, each at most 256 KiB) and writes the one approved file itself, inside the workspace root, after a button press. The child role's read access follows the host's read grants for the profile; without one the draft is built from the scan alone. SyPi does not sandbox arbitrary Node process code; this package writes only the previewed path.

## Child role

Enabling the package in a profile that binds none of its roles binds `analyst` to the profile's model. To choose another model, bind a child role for this package in `pluginConfiguration.local.hostChildWork.roles` (`contributionId` `init`) and set `role` if you use another id.

## Saving

**Save** is a host file write (`workspace.write`): the approval dock shows the file's diff and it is written only once you allow it; a file that changed since the preview is refused.
