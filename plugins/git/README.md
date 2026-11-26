# Git package

Optional, separately installed `@sypi/git`; absent from the core artifact and startup. Requires Node 22.23.2, a `git` on `PATH` and the public SyPi SDK at build time; the bundled process has no runtime npm dependencies and makes no network request.

## Build and install

```sh
cd plugins/git
pnpm install --offline --ignore-workspace --ignore-scripts --lockfile=false
pnpm run build
pnpm run pack
```

In SyPi's trusted plugin manager review and approve the absolute path to `sypi-git-0.1.0.tgz` and its SHA-256 digest. Enable the tools you want for a profile; installation is not a permission grant.

## Model tools (read-only)

`git.status`, `git.diff` (`staged`, `stat`, `range`, `path`), `git.log` (`n`, `path`), `git.show` (`rev`, `path`), `git.blame` (`path`, `startLine`, `endLine`) and `git.branch` (`mode`: `list` or `current`). Each call needs the ordinary tool consent.

The package runs the locally installed `git` itself, in the workspace, with a fixed argv per tool (never a shell). Revisions and paths are validated (no option-like text, no absolute paths, no `..`). Repository config cannot run programs: external diff, textconv and fsmonitor are disabled, no pager, no prompts, inherited `GIT_*` variables are dropped, no optional locks. Output is capped (32 KB of git output, one host frame); a cut result is flagged `truncated`. Nothing is fetched, pushed or changed.

## /commit

1. `/commit` reads the index. With staged changes it asks the session's selected model (a host-enforced read-only turn, no tools) for a Conventional Commit message from the staged stat and the first 8000 characters of the staged diff, plus the last five subjects for style. The diff is sent to your configured provider like any other model input.
2. With nothing staged it lists the changed files as a checklist (tracked changes pre-selected, untracked files not). **Stage selected** runs `git add` for those paths; run `/commit` again for the message. A host model turn can only start from the command itself, which is why the second run is needed.
3. The preview shows the staged files, totals and an editable **Commit message**. If the model reply is unusable (not JSON, bad type, header over 72 characters) the box stays empty with the reason, and you write the message. **Commit** runs `git commit` with that message; **Discard** commits nothing.
4. Nothing is committed without the press, and only for the index you previewed: if the staged tree changed meanwhile the commit is refused. Hooks run exactly as in a normal commit (`--no-verify` is never used); when a hook or git refuses, its output is shown and the preview stays so you can fix it and press **Commit** again.

Merge conflicts, a clean tree and a missing repository are reported instead of previewed.

## Authority and limits

Requested capabilities: `presentation.publish` and user-command-only `model.submit` (read-only admission). SyPi does not sandbox arbitrary Node process code: the package spawns `git` directly, which is how it reads and commits; it holds no state and no credentials. Only the first 24 changed files are offered in the checklist; stage others with git. Binary and very large diffs are cut before the model sees them.
