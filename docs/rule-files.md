# Rule files in the workspace

SyPi reads rule files that already sit in the workspace, in the folders above it up to the
repository root, and in your own SyPi folder, and adds them to the instructions of each
message, with no import step. Files are only read, never written, and they are untrusted
guidance: they cannot grant tools or permissions.

| Name                              | Read                                                        |
| --------------------------------- | ----------------------------------------------------------- |
| `AGENTS.md`                       | the file (**on by default**)                                |
| `AGENTS.override.md`              | the file                                                    |
| `CLAUDE.md`, `GEMINI.md`          | the file                                                    |
| `.claude/CLAUDE.md`               | the file                                                    |
| `CLAUDE.local.md`                 | the file                                                    |
| `.cursor/rules`                   | `*.mdc` and `*.md` rules, subfolders included: see below    |
| `.cursorrules`, `.windsurfrules`  | the file                                                    |
| `.github/copilot-instructions.md` | the file                                                    |
| `.clinerules`                     | the file, or `*.md` / `*.txt` inside it when it is a folder |
| `.claude/rules`                   | `*.md` inside it                                            |
| `.github/instructions`            | `*.instructions.md` inside it                               |
| `.windsurf/rules`                 | `*.md` inside it                                            |

**Which are on.** Settings, Profiles, the profile's Context rows: one **Read <name>**
toggle per name above (Enter flips it). Only `AGENTS.md` is on by default; the others
are opt-in because they may be written for another tool. All off reads none. The value
is part of the profile (stored as a comma-separated list, so it exports and imports
with it) and applies from the next message.

**More files.** The profile's `extraRuleFiles` (Context row) names up to 8 further
workspace-relative `.md`, `.mdc` or `.txt` files; they are read after the sources above
with the same limits and checks, and a name that points outside the workspace is skipped.

**Parent folders (`rules.walkUp`, on by default).** The Context row **Rule files of parent
folders** (stored as the profile's `ruleWalkUp`, `on` or `off`) also reads the enabled sources
in each folder above the workspace: up to the repository root (the nearest folder holding
`.git`); with no repository, up to your home folder and never past it (a workspace outside
home reads only its own). Farther folders come first and the nearest last, so the closest
file has the final word; each is listed by its path relative to the workspace (`../AGENTS.md`).
Every folder is checked like the workspace (links out of it are skipped), a path on
`permissions.deniedPaths` is skipped, and a file's `globs` are matched against the files of
the folder it sits in. `extraRuleFiles` stay workspace-only. Off reads only the workspace's
own files. This is separate from `config.projectWalkUp`, which decides where `.sypi/*.toml`
settings are read from; the two use the same stopping points but switch independently, since
one widens configuration and the other only guidance text, and rule-file choices live in the
profile.

**Subfolders.** Once the agent has read or changed a file in a subfolder of the workspace, the
enabled sources of that folder, and of the folders between it and the workspace, are read too,
starting with the next request. Reading a file in `packages/web` adds `packages/web/AGENTS.md`.
They are sent after the conversation, so the cached part of the prompt stays the same, and they
share the total limit with the files above. Folders named `node_modules`, `dist`, `build`,
`target` or `vendor` are left out, and so are folders outside the workspace. At most the 64
folders used last are looked at. After a compaction, a folder counts again once a file in it is
used again. `/instructions` does not list these files, because it shows what a new message starts
with.

**Personal file (`rules.userFile`).** The Context row **Personal rule file** (the profile's
`ruleUserFile`, default `rules.md`) names a `.md`, `.mdc` or `.txt` file inside SyPi's home
folder (`SYPI_HOME`, else `~/.sypi`; see [added directories](directories.md)). It is read
before everything else, so a project's files can override it; a missing file is ignored and
an empty name reads none. The name cannot leave that folder.

**Imports.** A rule file (including the personal one) may pull in more files with `@path`
on its own or after a space, ending in `.md`, `.mdc` or `.txt` (`@docs/style.md`,
`@../shared/team.md`, `@~/notes.md`); mentions inside code spans or fenced code are not
imports. The path is relative to the importing file, the import follows its own imports up
to 5 hops (deeper ones are listed as `import depth limit`), each real file loads once, so a
cycle ends, and at most 64 files are imported in all. An import never leaves the repository
root (for the personal file: your home folder or SyPi's folder), links included, and a path
on `permissions.deniedPaths` is refused (`denied path`); other imports still load. Imported
text counts toward the size limits.

**`.cursor/rules`.** A rule applies when its front matter has `alwaysApply: true`, or
when one of its `globs` matches a file in the workspace (a bounded scan of at most
4000 files, six folders deep, skipping hidden folders and `node_modules`). The files a
turn touches are not known when the message is admitted, so "a matching file exists"
stands in for "a matching file is in play". A rule with neither is skipped. Globs
support `*`, `?`, `**` and one level of `{a,b}` (so `src/**/*.{ts,tsx}` works); a glob
with no `/` matches at any depth. Matching is linear-time; a glob longer than 256
characters, with more than 16 wildcards or with malformed braces skips the rule as
`invalid glob`.

**Scoping the other files.** `AGENTS.md`, `CLAUDE.md`, the other single files and
`extraRuleFiles` take the same front matter: when it lists `globs` (and not
`alwaysApply: true`), the file applies only when a matching file exists, by the same
matcher and limits as `.cursor/rules`; otherwise it is skipped with the same reason. A
file with no `globs` is read whole as before, so there is nothing to turn off: remove the
`globs` line (or the source's toggle) to make a file unconditional again.

**Limits.** 32 KiB per file (longer text is cut; `ruleFileMaxBytes`), 96 KiB in all (three
times the file limit when that is larger), 64 files in a folder.
Identical text appears once, under the first name that carried it. Every path is
resolved first (links included, in any directory component): a file or rule folder
whose real location is outside the workspace is skipped as `outside workspace`; links
that stay inside are followed.

**Where you see it.** `/instructions` lists each file as `rule-file: <path>`, with the
reason in brackets when it was cut, left out as a copy of another, or skipped
(`rule-file-skipped`), and the text itself under the heading
"Workspace rule files". An open preview re-reads when a rule file changes (a file
system notification, no polling, when SyPi runs on the same machine as the workspace);
`r` re-reads at any time, and every new message reads the files again.

A front-matter `paths:` (Claude Code) or `applyTo:` (Copilot) list limits a rule like `globs:`.

With `AGENTS.md` on and `CLAUDE.md` off, a folder that has no `AGENTS.md` has its `CLAUDE.md` read
instead. `/instructions` says so, and lists files of the sources that are off; press `u` there to
see what they say and, once all of it was shown, turn them on for the profile in use. Files that
change while you read are shown again first.
