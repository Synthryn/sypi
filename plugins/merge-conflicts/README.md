# Merge conflicts package

Optional, separately installed `@synthryn/sypi-merge-conflicts`; absent from the core artifact and startup. Requires Node.js 22.22.3+, 24.15+ or 26, a `git` on `PATH` and the public SyPi SDK at build time; the bundled process has no runtime npm dependencies and makes no network request.

## Build and install

```sh
cd plugins/merge-conflicts
pnpm install --offline --ignore-workspace --ignore-scripts --lockfile=false
pnpm run build
pnpm run pack
```

In SyPi's trusted plugin manager review and approve the absolute path to `sypi-merge-conflicts-0.1.0.tgz` and its SHA-256 digest. Enable the tools you want for a profile; installation is not a permission grant.

## What it does

A merge, rebase, cherry-pick or revert that stops on a conflict leaves files with `<<<<<<<` markers. This package finds them, shows every conflict side by side and applies your decision, so the assistant and you resolve them without leaving the session.

- Conflicted files come from `git status --porcelain`. A text file (both modified, both added) is resolved here; a delete/modify or add/delete conflict, which has no markers, is listed with what to do (`git add` to keep, `git rm` to remove).
- Markers are parsed exactly as git writes them, including the base section of `merge.conflictStyle` diff3 and zdiff3, longer markers, empty sides and CRLF files (line endings are kept, in your text too). Broken markers (nested, unterminated) are refused with the line.
- Binary or non-UTF-8 files and files over 1 MiB are refused everywhere; the message names `git checkout --ours/--theirs` then `git add`.
- Which side is “ours” depends on what git was doing; the panel says it (in a rebase, ours is the branch you rebase onto and theirs is your commit).

## /conflicts

Opens the panel in the session. It lists the conflicted files with how many conflicts each holds; **Review conflicts** opens one file at one conflict at a time:

- Ours and theirs (and the base for diff3) in columns with the marker labels. On a phone or a narrow pane the columns stack automatically; nothing is cut off.
- **Previous** / **Next** walk the file's conflicts.
- **Take ours**, **Take theirs**, **Take both** (ours first) and **Both, theirs first** resolve the conflict on screen.
- **Edit result** is a text area filled with both sides; **Use edited text** writes what you typed (empty removes the lines).
- When no markers are left, **Mark resolved** stages the file. It is refused while any marker remains.

## Model tools

| Tool                | What it does                                                                                  | Consent    |
| ------------------- | --------------------------------------------------------------------------------------------- | ---------- |
| `conflicts_list`    | The conflicted files, their state and conflict counts, and the operation in progress          | read-only  |
| `conflicts_show`    | One file's conflicts: ours, theirs, base, labels, line numbers, context lines, and a `digest` | read-only  |
| `conflicts_resolve` | Per conflict: `ours`, `theirs`, `both`, `both-theirs-first` or `text`                         | every call |

`conflicts_resolve` takes the `digest` from `conflicts_show` and is refused if the file changed since. It works only on files git lists as conflicted. A result that would still contain conflict markers is refused unless `allowMarkers: true`, which the model should set only when you asked for a partial resolution. The tool never runs `git add`; you press **Mark resolved** or run it yourself.

## Addresses

`@merge-conflicts` is the same data as an address, numbered across every conflicted text file of the workspace (files in `git status` order, blocks in file order):

| Address                     | Reads                                                                     |
| --------------------------- | ------------------------------------------------------------------------- |
| `@merge-conflicts`          | one line per block: number, `file:from-to` and the marker labels          |
| `@merge-conflicts/<n>`      | block `<n>` with its markers, under a `# file:from-to` line               |
| `@merge-conflicts/<n>/ours` | the lines of ours, `theirs` for theirs, `base` for the diff3 base section |

Writing needs the `address-write` tool and the model-writes setting. Writing `@merge-conflicts/<n>` replaces that block with the written text (the other blocks stay in conflict); writing `@merge-conflicts/all` with the content `ours`, `theirs`, `both` or `both-theirs-first` takes that choice in every block. Every file is one write the person approves in the usual diff dock (`address-write` also asks on every call), so a write the person declines changes nothing. Numbers follow the current files: after a block is resolved, the later ones renumber, so read the listing again. Nothing is staged.

## Authority and limits

Requested capabilities: `workspace.write` and `presentation.publish`.

- Every file change is one host `workspace.write` effect: the host shows it as a diff in the usual approval dock and writes only once you approve, and only if the file still has the digest the package read. The panel's resolve buttons go through the same approval as the model's tool. Nothing else in the workspace is written.
- The one write replaces the lines from the first to the last chosen conflict (plus a neighbouring line or two so the text is unique); every other byte is kept. The host takes at most 16 KiB of old text and 24 KiB of new text per write: resolve fewer conflicts in one call when the message says so.
- `git add` (Mark resolved) runs `git add -- <file>` in the workspace when you press the button; the package spawns the installed `git` directly with a fixed argv, hardened against repository config (no fsmonitor, no pager, no optional locks, inherited `GIT_*` variables dropped). SyPi does not sandbox Node process code.
- The panel shows up to 12 lines of a conflict, cells cut at 48 characters; the edit box is prefilled only for conflicts under 6000 characters. The model's `conflicts_show` cuts each side at 4000 characters and the answer at about 44,000.
- No timers, no background work: the package acts only when a tool, `/conflicts` or a panel press asks.
