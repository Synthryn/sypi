# Todo scan (optional)

`@sypi/todo-scan` is separately installed; core neither imports nor bundles it. It finds the TODO,
FIXME, HACK, XXX and NOTE comments in the workspace's code, shows them in a `/todos-code` panel and lets
the agent list them.

## What it adds

| Surface                  | What it does                                                                                                                                                                                                                                                               |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/todos-code [filter]`   | A panel: a badge per tag with its count, a tag choice, a text filter, then the markers grouped by tag or by file (counts in the group titles), paged. Each marker has **Open** (editor at its line) and **Ask the agent to fix** (puts a prepared prompt in your message). |
| `todos.scan` (read-only) | A table of markers: tag, `file:line`, text, age, author. `tag`, `path` (a folder or file prefix), `filter` and `limit` narrow it.                                                                                                                                          |
| Status segment           | `todos 12` in the status line, toned warning/danger from thresholds; or the counts per tag. Updated when a run ends and on `/todos-code`.                                                                                                                                  |

Results are cards: the list as a table.

## How it scans

- Files come from `git ls-files` (tracked and untracked, minus what `.gitignore` excludes). Outside git it
  walks the folder, skipping dot folders. The `ignore` names are skipped either way.
- A tag counts after a comment opener (`//`, `#`, `/*`, `*`, `--`, `;`, `<!--`, `%`, triple quotes), so a
  `"TODO"` string is not a marker. `commentsOnly: false` accepts the tag anywhere; `pattern` replaces the
  tag list with your own regular expression (group `tag` or 1 is the tag, `text` or 2 the message).
- Files are re-read only when their size or modified time changed; the listing is reused for
  `scanSeconds`. Limits (`maxFiles`, `maxFileKiB`, `maxItems`) bound the work and the panel says when one
  was hit. Binary files are skipped.
- With git, `git blame` gives a marker's age and author (at most `blameFiles` files per scan, only the
  lines of markers). Uncommitted lines read "uncommitted". Untracked files and non-git folders show neither.

## In a sidebar

Set the client setting _Plugins > Panels docked in a sidebar_ (`pluginViews.dockedPanels`) to
`todo-scan` (side: `pluginViews.dockSide`): run `/todos-code` once and the panel stays beside the
conversation with live controls.

## Consent

`todos.scan` is read-only. **Open** asks the client to show the file in its editor pane (capability
`workspace.open`); it changes nothing. **Ask the agent to fix** is a client button that only fills your
message (client setting _Plugins > Buttons that fill the message_); nothing is sent until you send it.

## Settings

Profile editor, Plugins, Review package settings; every field is optional.

| Setting                              | Default                                                         | Meaning                                                     |
| ------------------------------------ | --------------------------------------------------------------- | ----------------------------------------------------------- |
| `enabled`                            | `true`                                                          | Turn the plugin off without removing it.                    |
| `tags`                               | `TODO FIXME HACK XXX NOTE`                                      | The words that mark a line, in the order of the tag filter. |
| `pattern`                            | empty                                                           | A regular expression replacing the tag list.                |
| `caseSensitive`, `commentsOnly`      | `true`, `true`                                                  | Match case; require a comment opener.                       |
| `ignore`                             | `node_modules dist build vendor *.min.js *.lock`                | File/folder names (with `*`) never scanned.                 |
| `maxFiles`, `maxFileKiB`, `maxItems` | `5000`, `256`, `2000`                                           | Scan bounds.                                                |
| `scanSeconds`                        | `10`                                                            | Seconds a scan is reused (0 scans every time).              |
| `blame`, `blameFiles`                | `true`, `30`                                                    | Age and author from git; files blamed per scan.             |
| `groupBy`, `sort`                    | `tag`, `location`                                               | `tag` or `file`; `location`, `age` (oldest first) or `tag`. |
| `itemsShown`, `textWidth`            | `10`, `90`                                                      | Markers per page; characters of a marker's text.            |
| `showAge`, `showAuthor`              | `true`, `true`                                                  | What a row says besides the text.                           |
| `openLabel`, `fixLabel`              | `Open`, `Ask the agent to fix`                                  | Button labels.                                              |
| `fixPrompt`                          | `Fix the {tag} in {file} at line {line}: {text}`                | The prepared message.                                       |
| `tagTones`                           | TODO info, FIXME danger, HACK warning, XXX danger, NOTE neutral | Badge tone per tag.                                         |
| `status`                             | `count`                                                         | `count`, `tags` or `off`.                                   |
| `statusLabel`, `statusTags`          | `todos`, all                                                    | The count's word; which tags the status counts.             |
| `statusWarnAt`, `statusDangerAt`     | `25`, `100`                                                     | The status tones at this many markers (0 never).            |
| `toolRows`                           | `50`                                                            | Rows `todos.scan` returns at most.                          |

## Limits worth knowing

- Outside git only the `ignore` list and dot folders are skipped; nested `.gitignore` files are not read.
- Blame runs `git` synchronously with a 5 s limit per file; a very large history on a slow disk delays a
  panel redraw, not the agent.

## Build and test

```sh
pnpm install --force && rm -f pnpm-lock.yaml && pnpm run build && pnpm run pack
TMPDIR=/private/tmp pnpm exec vitest run --config vitest.base.ts --exclude ".cache/**" plugins/todo-scan
node scripts/qualify/run.mjs todo-scan
```
