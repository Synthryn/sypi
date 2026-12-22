# Code review

`/review` reviews your code changes with a read-only reviewer model and shows the findings as cards you can act on. Nothing is changed until you choose **Apply suggestion**.

## Install

```sh
sypi --plugin install review
```

Or open `/plugins` in a session, choose **Code review**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## Use

`/review` takes one optional argument. The first row that matches wins:

| Command                           | Reviews                                                                                                                                         |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `/review`                         | Everything uncommitted: staged and unstaged changes, plus new files git does not yet track                                                      |
| `/review staged`                  | Only what is staged                                                                                                                             |
| `/review commit <rev>`            | Only that commit's own changes                                                                                                                  |
| `/review custom <request>`        | Everything uncommitted, with your request (for example "check the locking") added to the same review rubric                                     |
| `/review <ref1> <ref2> [request]` | What `<ref2>` changed since its common ancestor with `<ref1>` (the pull-request view; no working tree, no new files), with the optional request |
| `/review <path>`                  | The changes under that file or folder; an unchanged file is reviewed whole                                                                      |
| `/review <base>`                  | Everything since the common ancestor with `<base>` (a branch, tag or commit), plus the working tree                                             |
| `/review <request>`               | Anything else is your request, applied to everything uncommitted (for example `/review look for races`)                                         |

A ref or path always wins over request text: `/review main` reviews against `main`, and `/review fix auth` is a request unless both `fix` and `auth` are commits. Use `/review custom <request>` to force a request. When a branch and a file share a name, the path wins; write `refs/heads/<name>` to force the branch or `./<name>` to force the path. Text that looks like a git option is never passed to git, and refs are passed after `--end-of-options`.

`/review --ci [scope]` is the headless form: it shows no panel, the reviewer is told nobody can answer questions, and the command returns `verdict` (`fail` when any finding is critical or high, any file went unreviewed, or the review could not run; otherwise `pass`), the findings list (`id`, `severity`, `category`, `file`, `line`, `title`, `explanation`) and the unreviewed files. Nothing is ever applied.

The diff goes to the `reviewer` child role (bound to your profile's model, read-only: it may read files for context). A large diff is split over up to `maxRequests` requests; files that did not fit, binary files and files that could not be read are listed as **Not reviewed**.

The manifest also adds **Review this file** to the context menu of a file path (right-click a path in a message or a tool card); it runs `/review <path>`.

The panel groups findings by severity (critical, high, medium, low). Each finding shows its `file:line`, title, category and explanation, and the suggested patch as removed and added lines. Actions:

- **Open** shows the code around the line; **Hide code** closes it.
- **Apply suggestion** (only when the reviewer proposed an exact patch) writes it to the file.
- **Dismiss** removes the finding from the panel.

A reply that is not a valid findings list is reported, not guessed at. Entries about files outside the reviewed diff, unknown severities or categories, or lines that are not positive whole numbers are discarded and counted in the status line.

## Applying a suggestion

The press on **Apply suggestion** is the approval. It is refused when the file's content differs from what the review read (nothing is written, and the status says to run `/review` again), when the old text no longer occurs exactly once, or when the file is not a plain file inside the workspace. A suggestion that does not match the file exactly once at review time is dropped, so no button is offered for it. The file is replaced atomically (written beside it, then renamed) and keeps its permissions. Applying one suggestion does not invalidate the others: each is checked against the file as it then is.

## Package settings

| Setting            | Meaning                                                                        | Default                                    |
| ------------------ | ------------------------------------------------------------------------------ | ------------------------------------------ |
| `focus`            | What to look for: `bugs`, `security`, `performance`, `tests`, `style`          | `bugs`, `security`, `performance`, `tests` |
| `maxFindings`      | Most findings kept, the most severe first (1-50)                               | 12                                         |
| `minSeverity`      | Drop findings below this: `critical`, `high`, `medium`, `low`                  | `low`                                      |
| `role`             | The child role id that reviews                                                 | `reviewer`                                 |
| `maxDiffBytes`     | Largest diff text per reviewer request (4000-36000)                            | 30000                                      |
| `maxRequests`      | Reviewer requests per run (1-4); the rest of a big diff is reported unreviewed | 2                                          |
| `contextLines`     | Lines shown each side of a finding when opened (1-30)                          | 6                                          |
| `includeUntracked` | Review new files git does not track yet                                        | `true`                                     |
| `suggestions`      | Let the reviewer propose patches                                               | `true`                                     |

## Authority and data access

The manifest requests `child.delegate` (the reviewer) and `presentation.publish`. The package runs read-only `git` commands (`diff`, `ls-files`, `merge-base`, `rev-parse`) in the workspace with an argument list, never a shell, with the repository's external diff, text-conversion and file-monitor programs switched off and inherited `GIT_*` variables removed; a revision argument must look like a revision and name a commit. The host protocol has no file-write effect, so the package writes the one approved file itself, only after a button press. The child role's read access follows the host's read grants for the profile. SyPi does not sandbox arbitrary Node process code; this package writes only the file of the finding you applied.

## Child role

Enabling the package in a profile that binds none of its roles binds `reviewer` to the profile's model. To review with another model, bind a child role for this package in `pluginConfiguration.local.hostChildWork.roles` (`contributionId` `review`) and set `role` if you use another id.

## Host effects

**Open** also asks the host to show the file in the client's editor pane at the finding's line (`workspace.open`; turn off with `openInEditor`). **Apply suggestion** is a host file write (`workspace.write`): the approval dock shows the change and the file is written only once you allow it.
