# Git graph (optional)

`@synthryn/sypi-git-graph` is separately installed; core neither imports nor bundles it. It shows a repository's
history the way a web client does: branch lanes, one row per commit with its short hash, branch and tag
chips, subject, author and age, and for any commit the files it changed with a diff of each. Nothing is
downloaded and nothing leaves the machine; it runs the locally installed `git` in the workspace.

## What it adds

| Surface                                         | What it does                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/graph`                                        | A panel: filters (a branch choice, a box for any branch, tag or `a..b` range, the author, a path), the graph drawn as a picture or as box-drawing text, the commits to choose from, and below the chosen commit its detail. `/graph [range] [author:<name>] [path:<file>]` sets the filters from the composer and `/graph show <commit>` opens a commit's detail. |
| `/graph checkout\|cherry-pick\|revert <commit>` | Hands the change to `git.graph.apply`: the tool's approval prompt (asked on every call) and its host job apply.                                                                                                                                                                                                                                                   |
| `git.graph` (read-only)                         | The graph as text, one line per commit: lanes, short hash, refs, subject, author, age. `range` (default: every branch), `limit`, `author`, `path`. Returns `text`, `count`, `more` and `truncated`; the result always fits one host frame.                                                                                                                        |
| `git.graph.apply`                               | `checkout` (a local branch name, or a commit to detach at), `cherry-pick` or `revert` of a commit. Each call needs the person's approval (no session or saved grant). It runs as a host job (Jobs tray) with git's output. A conflict stops it and, by default, undoes it so the tree is left as it was.                                                          |

## The panel

- **The graph** is a PNG drawn locally (a pure-JS encoder and a built-in font, in the plugin's data folder
  under `graph/`) and shown inline: lanes on the left, then hash, ref chips (branches, the branch HEAD is on,
  remotes, tags), subject, author and age; merge commits are rings and the chosen commit's row is lit. A
  client that cannot show pictures, or `image: false`, gets the same rows as aligned box-drawing text in a code
  block. The picture's text is printable ASCII: other characters in a subject or name show as `?`; the text
  graph and the commit list keep them. The client draws a picture at most as wide as its setting _Images >
  Maximum columns_ (48 cells by default): raise it for a larger graph, or use `image: false` for crisp text.
- **Choosing a commit** (the _Commit_ list) opens its detail: ref chips, author, date, full hash, parents, the
  message body, a files-changed summary, the changed files (status, path, lines added and removed; a rename
  shows `old → new`) and the diff of the chosen file. A merge is compared with its first parent; a root commit
  with the empty tree. A very large diff is cut to fit the panel.
- **Actions on the commit**: _Copy hash_; _Explain this commit_ (puts a prepared question in the message;
  nothing is sent); _Checkout_ (the local branch on that commit, else the commit, detached), _Cherry-pick_ and
  _Revert_ (each puts the `/graph ...` command in the message for you to send, which asks for approval);
  _New branch here_ (type a name: a branch at that commit is made at once, HEAD and the working tree stay put).
- **Paging**: _Newer_ / _Older_ move by `rows` commits.

## Package settings

Set under Settings > Plugins tab > Package settings > Git graph settings; every field is optional.

| Setting                                                                                            | Meaning                                                                                | Default       |
| -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------- |
| `enabled`                                                                                          | Whether the tools and the panel work                                                   | `true`        |
| `scope`                                                                                            | `all` branches or `head` (the current branch) when no branch is chosen                 | `all`         |
| `limit`                                                                                            | Commits a `git.graph` call returns when it gives no `limit` (1-500)                    | 40            |
| `rows`                                                                                             | Commits on a page of the panel (1-32)                                                  | 24            |
| `hashLength`                                                                                       | Characters of a hash shown (4-12)                                                      | 7             |
| `timeStyle`                                                                                        | `relative` (`3d ago`) or `date`                                                        | `relative`    |
| `showAuthor` `showTime` `showRefs`                                                                 | Which columns show                                                                     | all `true`    |
| `image`                                                                                            | Draw the graph as a picture                                                            | `true`        |
| `imageWidth` `rowHeight` `laneWidth`                                                               | The picture's width, a row's height and a lane's width, in pixels                      | 960 28 18     |
| `maxLanes`                                                                                         | Lanes drawn side by side; a commit farther out is drawn in the last lane (2-32)        | 10            |
| `theme`                                                                                            | `dark` or `light` picture                                                              | `dark`        |
| `laneColors`                                                                                       | 1 to 16 colours (`#rrggbb`) used for the lanes in turn                                 | 8 colours     |
| `commitGlyph` `mergeGlyph`                                                                         | The marks of a commit and of a merge commit in the text graph                          | `●` `◉`       |
| `branchChoices`                                                                                    | Local branches offered as a choice, most recent first (0-28)                           | 12            |
| `maxFiles` `diffBytes`                                                                             | Files listed for a commit (1-32) and bytes of one file's diff (1000-24000)             | 24 20000      |
| `mainline`                                                                                         | The parent a merge commit is cherry-picked or reverted against (1-8)                   | 1             |
| `abortOnConflict`                                                                                  | Undo a conflicting cherry-pick or revert; off leaves it in progress for you to resolve | `true`        |
| `hostJobs`                                                                                         | Show a change in the Jobs tray with git's output                                       | `true`        |
| `keepImages`                                                                                       | Pictures kept in the data folder; the oldest go first (1-20)                           | 4             |
| `explainPrompt` `explainLabel` `copyLabel` `checkoutLabel` `pickLabel` `revertLabel` `branchLabel` | The prepared question (`{hash}`, `{subject}`) and the button texts                     | see the panel |

## Safety

- Reads (`git.graph`, the panel) use a fixed argv, never a shell. Revisions and paths are validated (no
  option-like text, no absolute paths, no `..`); the author filter is matched as plain text. Repository config
  cannot run programs while reading (external diff, textconv, fsmonitor off, no pager, no prompts, inherited
  `GIT_*` variables dropped, no optional locks). Nothing is fetched or pushed.
- Changes (`checkout`, `cherry-pick`, `revert`) exist only in `git.graph.apply`, which asks for approval on
  every call, and run with the repository's own hooks as they would for you. The panel never changes HEAD: its
  buttons put the command in your message. _New branch here_ is the one direct write: it adds a branch (never
  overwrites one, validates the name) and moves nothing.
- A change is a host job that cannot be stopped from the tray: a half-done cherry-pick or revert is worse than
  a finished one. It has a 60-second limit.
- No timers run at idle: the panel redraws when you act or when a tool changed the repository.

## Build and install

```sh
cd plugins/git-graph
pnpm install --force && rm -f pnpm-lock.yaml
pnpm run build
pnpm run pack
```

In SyPi's plugin manager review and approve `sypi-git-graph-0.1.0.tgz` and its SHA-256 digest. Enable the
tools you want for a profile; installation is not a permission grant. Requires Node.js 22.22.3+, 24.15+ or 26 and a `git` on
`PATH`.
