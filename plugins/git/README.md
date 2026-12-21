# Git package

Optional, separately installed `@synthryn/sypi-git`; absent from the core artifact and startup. Requires Node.js 22.22.3+, 24.15+ or 26, a `git` on `PATH` and the public SyPi SDK at build time; the bundled process has no runtime npm dependencies and makes no network request.

## Build and install

```sh
cd plugins/git
pnpm install --offline --ignore-workspace --ignore-scripts --lockfile=false
pnpm run build
pnpm run pack
```

In SyPi's trusted plugin manager review and approve the absolute path to `sypi-git-0.1.0.tgz` and its SHA-256 digest. Enable the tools you want for a profile; installation is not a permission grant.

## Settings

Settings → Package settings → Git, read afresh for every call: `timeoutSeconds` (15, 1–120) and `maxOutputBytes` (32000, 4000–56000) bound each read-only git command; `commitDiffChars` (8000, 2000–11000) and `commitStatChars` (3000, 500–3000) bound what the commit-message model sees (a host model turn takes 16384 characters); `commitHeaderLimit` (72, 50–120) and `commitBodyLimit` (2000, 200–8000) bound the message. `commitMapReduce` (on) with `commitMapReduceChars` (8000, 2000–100000) summarizes a larger staged diff in parts first: each part (a file group of up to 6000 characters, at most 12 parts) goes to your `commit` model (your `fast` model while `commit` is unbound) through a background call, and the message is written from the summaries plus the file list so it covers the whole change. A diff at or under the threshold, a diff over 12 parts, a failed or empty part summary, or the setting off all keep the plain cut-to-fit diff. Out-of-range values are refused.

## Worktrees and child repositories

`/wt` (alias `/worktree`) lists the repository's worktrees; `/wt new <branch> [base]` creates one at `<repo>-wt/<branch>` beside the repository (an existing branch is checked out as it is, a new one starts at `base` or HEAD) and `/wt rm <branch>` removes it, keeping the branch. Git refuses to remove a worktree with changes, and the main checkout can't be removed. `/wt move <branch>` does the same for your uncommitted changes (staged, unstaged and untracked): they are stashed, applied in the worktree of `<branch>` (created at HEAD when new) and dropped from this checkout only once that worked; an existing branch must be at this checkout's commit, and a linked worktree must have no changes of its own. The panel then offers **Move this session there**, which runs `/cd` into the worktree (with `/cd`'s usual confirmation). The command is hidden by default; remove `wt` from `pluginViews.hiddenCommands` to show it.

`childRepoDiscovery` (on): when sypi starts in a folder that is not a git repository but holds exactly one repository directly below it, the git tools, `/commit` and `/wt` work in that repository. With two or more they refuse and name them.

## Named repositories

The `references` setting lists other repositories, as `name=/absolute/path` separated by `;`. The `git.ref` tool reads `@ref/<name>/<path>` from them: a file's committed content, or a folder's listing (`@ref/<name>` for the top), at `HEAD` or the given `rev`. Working-tree changes are never read and nothing is written.

## Staging screen

Every phase of the Git panel (the one `/commit` opens) has a **Review changes** button that opens the staging screen; there is no separate command. Pick a file, then **Unstaged** or **Staged** changes. Each hunk is drawn with SyPi's own diff view and has a choice: **Stage hunk** (or **Unstage hunk** on the staged side), **Select lines** and **Discard hunk...**. **Select lines** numbers the hunk's changed lines and adds a **Lines** box (`1-3,5`; empty means the whole hunk); Stage, Unstage and Discard then act on those lines only, through `git apply --cached` (and `-R` to unstage), and discard reverse-applies just those lines to the working tree. **Discard** asks for a confirmation first and never runs `reset --hard` or `clean`. Before anything is applied the file's diff is read again; if it changed since it was shown, nothing is applied and the new diff is shown.

New, deleted, renamed, binary, mode-only and untracked files move whole (stage or unstage the file); they are not discarded here. **View** switches Split, Inline and Hunks (a compact list without code); a narrow window draws split as inline. `stagingView` (`split`, `inline`, `hunks`) sets the first view and `stagingHunksPerPage` (3, 1-8) how many hunks show at once; **Previous/Next hunks** page through the rest. The first 24 changed files are listed.

**Commit** commits the index. With an empty message the `commit` model role (the `fast` role while unbound) writes one through a background model call (limited by `runtime.backgroundModelTokens`, refused offline); it appears in the message box for you to edit and nothing is committed until you press **Commit** again. If no message can be written the box stays empty with the reason. Hooks run as in a normal commit.

## Model tools (read-only)

`git.status`, `git.diff` (`staged`, `stat`, `range`, `path`), `git.log` (`n`, `path`), `git.show` (`rev`, `path`), `git.blame` (`path`, `startLine`, `endLine`) and `git.branch` (`mode`: `list` or `current`) and `git.ref` (`address`, `rev`; see Named repositories). Each call needs the ordinary tool consent.

The package runs the locally installed `git` itself, in the workspace, with a fixed argv per tool (never a shell). Revisions and paths are validated (no option-like text, no absolute paths, no `..`). Repository config cannot run programs: external diff, textconv and fsmonitor are disabled, no pager, no prompts, inherited `GIT_*` variables are dropped, no optional locks. Output is capped (32 KB of git output by default, one host frame); a cut result is flagged `truncated`. Nothing is fetched, pushed or changed.

## /commit

1. `/commit` reads the index. With staged changes it asks the `commit` model role (the `fast` role, then the session's model, while it is unbound; a host-enforced read-only turn, no tools) for a Conventional Commit message from the staged stat and the first 8000 characters (`commitDiffChars`) of the staged diff, plus the last five subjects for style. The diff is sent to your configured provider like any other model input.
2. With nothing staged it lists the changed files as a checklist (tracked changes pre-selected, untracked files not). **Stage selected** runs `git add` for those paths; run `/commit` again for the message. A host model turn can only start from the command itself, which is why the second run is needed.
3. The preview shows the staged files, totals and an editable **Commit message**. If the model reply is unusable (not JSON, bad type, header over 72 characters) the box stays empty with the reason, and you write the message. **Commit** runs `git commit` with that message; **Discard** commits nothing.
4. Nothing is committed without the press, and only for the index you previewed: if the staged tree changed meanwhile the commit is refused. Hooks run exactly as in a normal commit (`--no-verify` is never used); when a hook or git refuses, its output is shown and the preview stays so you can fix it and press **Commit** again.

Merge conflicts, a clean tree and a missing repository are reported instead of previewed.

## Split into commits

`/commit-split` is a second command that opens the same panel (a host model turn can only start from a command, so a button inside the panel could not ask the model). `/commit` stays the single-commit flow and mentions `/commit-split` when nothing is staged. It reads every change against `HEAD` (staged, unstaged and untracked) as hunk-level changes, asks the session's read-only model to group them into dependency-ordered Conventional Commits, and shows the plan. The grouping prompt carries the changes only, and the reply is checked before anything is shown: every change in exactly one commit, no empty commit, every header a valid Conventional Commit subject of at most 72 characters, and a lockfile (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `Cargo.lock`, `go.sum`, `poetry.lock`, `uv.lock`, `Gemfile.lock`, `composer.lock`, ...) in the same commit as its manifest change. A bad reply is reported and nothing is shown.

Each proposed commit shows its diffstat; its choice lists **Show hunks**, **Move up/down**, **Merge into previous** and **Split off last change**, and its message is editable. New, deleted, renamed, binary and mode-changed files, and lockfiles, are never split across commits; hunks of ordinary modified files are.

**Commit all** applies the commits in order: the index is reset to `HEAD`, then per commit `git apply --cached` for that commit's hunks and `git commit` (hooks run, `--no-verify` is never used). The model cannot commit; only that press does, and only if the working tree is still the one that was proposed. If any step fails (a hook, a patch git refuses) the commits made so far are removed and the index file is restored byte for byte, so the repository is as it was before the press; files in the working tree are never touched. Limits: 200 files, 400 changes, 400 KB per file diff; a repository needs at least one commit.

## Authority and limits

Requested capabilities: `presentation.publish`, user-command-only `model.submit` (read-only admission) and `model.background` (part summaries for large diffs). SyPi does not sandbox arbitrary Node process code: the package spawns `git` directly, which is how it reads and commits; it holds no state and no credentials. Only the first 24 changed files are offered in the checklist; stage others with git. Binary and very large diffs are cut before the model sees them.
