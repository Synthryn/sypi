# File explorer (file-explorer)

A file tree for the workspace. **`/files`** opens a panel above the composer: pick a folder to open or close it, pick a file to see what you can do with it.

- **Tree.** Folders first, opened and closed in place. A folder is read only when you open it, so a huge repository costs nothing until you go into it, and one folder never lists more than `maxEntries` entries (the rest is counted: type in the filter to find them).
- **Filter.** Type words in the filter box: every file whose path holds all of them is listed (names that match first), from any depth. Inside a git repository the search uses git's own file list, so ignored files never match. `/files words` starts filtered.
- **Git markers.** `M` modified, `A` added, `?` untracked, `D` deleted, `R` renamed, `U` in conflict; a closed folder with a change inside shows `•`. Outside a repository there are none.
- **The agent's changes.** A file the agent edited or wrote shows `◆` (and so do the folders above it) for `recentMinutes`. The panel redraws at the next model request after such a change if you have it open. The list is kept in memory: it starts empty when the package restarts.
- **A selected file** (a folder is only opened or closed; the file's card sits above the tree so its buttons stay in view in the short panel) offers buttons, in the order of the `actions` setting:
  - **Attach to message** puts `@path` (quoted if it has spaces) in your message;
  - **Open in editor** opens it in the editor pane (Neovim);
  - **Copy path** copies the path;
  - **Preview** shows the first lines as highlighted code, with **Later lines** / **Earlier lines** to move through it.

  The first three are asked of the client (a button whose id reads `client:insert|edit|copy:<text>`), so they work when the client setting _Plugins > Buttons that fill the message_ is on (it is by default); nothing is sent without you pressing Send.

- **Keyboard.** Tab moves between the filter, the rows and the buttons. In the rows, Up and Down move the cursor, Enter opens or closes a folder or selects a file, Right opens a folder (or steps into an open one), Left closes it (or steps out to its parent) and Escape returns to the message box; Enter in the filter applies it. Long lists are paged (**Next rows** / **Previous rows**).
- **In the sidebar.** The client setting _Plugins > Panels docked in a sidebar_ (`pluginViews.dockedPanels`, set it to `file-explorer`; _Docked panel side_ picks left or right) keeps the tree beside the conversation instead of above the composer: run `/files` once and it stays, with the same live controls, and the arrow keys keep the keyboard in the tree after each pick.

Hidden files and git's own folder are never opened by accident: `.git` is never listed or read, and every path the panel acts on must stay inside the workspace after links are followed.

## Settings

Profile editor, Plugins, Review package settings; every field is optional.

| Setting                    | Default                         | Meaning                                                                                                                                                        |
| -------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`                  | `true`                          | Turn the panel and the change tracking off without removing it.                                                                                                |
| `showHidden`               | `false`                         | List names that start with a dot.                                                                                                                              |
| `respectGitignore`         | `true`                          | Leave out what git ignores (inside a repository).                                                                                                              |
| `ignore`                   | `["node_modules", ".DS_Store"]` | Never listed. `*` and `?` match inside a name, `**` across folders; a pattern without `/` is a name at any depth, one with `/` a path from the workspace root. |
| `sort`                     | `name`                          | `name`, `modified` (newest first) or `size` (largest first).                                                                                                   |
| `foldersFirst`             | `true`                          | Folders before files.                                                                                                                                          |
| `maxDepth`                 | `8`                             | How deep folders open (1-16).                                                                                                                                  |
| `maxEntries`               | `500`                           | Entries listed per folder (50-5000); the rest is counted.                                                                                                      |
| `rowsShown`                | `10`                            | Rows drawn at once (3-30); the rest are paged.                                                                                                                 |
| `markers`                  | `true`                          | Draw git status markers.                                                                                                                                       |
| `markerStyle`              | `letters`                       | `letters` (`M A ?`) or `symbols` (`● + ?`).                                                                                                                    |
| `highlightAgent`           | `true`                          | Mark files the agent changed recently.                                                                                                                         |
| `recentMinutes`            | `30`                            | How long such a mark stays (1-1440).                                                                                                                           |
| `agentGlyph`               | `◆`                             | The mark (up to 4 characters; empty draws none).                                                                                                               |
| `openGlyph`, `closedGlyph` | `▾`, `▸`                        | The folder carets.                                                                                                                                             |
| `actions`                  | all four                        | Which buttons a file offers and in what order: `attach`, `edit`, `copy`, `preview`.                                                                            |
| `previewLines`             | `40`                            | Lines the preview shows at once (5-200; fewer if the panel would not fit one host frame).                                                                      |
| `previewBytes`             | `16000`                         | Bytes of a file the preview reads (1000-24000); a longer file is cut.                                                                                          |

## Limits

- The tree is a published panel, so it appears after `/files`; the host docks it in a sidebar on request (above) because a package's static sidebar modules cannot send actions.
- Only the agent's `edit` and `write` calls are noticed, like checkpoints; files changed by a command it runs show through git's markers instead.
- Symbolic links are listed as files and are not followed; a link that leads outside the workspace has no preview.
- The preview reads at most `previewBytes` from the start of a file.
- Git is asked for the status at most every few seconds (and on Refresh); a repository so large that `git status` takes more than 5 seconds shows no markers.

## Build and test

```sh
pnpm install --force && rm -f pnpm-lock.yaml && pnpm run build && pnpm run pack
TMPDIR=/private/tmp pnpm exec vitest run --config vitest.base.ts --exclude ".cache/**" plugins/file-explorer
node scripts/qualify/run.mjs file-explorer
```
