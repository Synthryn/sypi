# Rule files in the workspace

SyPi reads rule files that already sit at the root of the workspace and adds them to
the instructions of each message, with no import step. Files are only read, never
written, and they are untrusted guidance: they cannot grant tools or permissions.

| Name                              | Read                                                        |
| --------------------------------- | ----------------------------------------------------------- |
| `AGENTS.md`                       | the file (**on by default**)                                |
| `CLAUDE.md`, `GEMINI.md`          | the file                                                    |
| `.cursor/rules`                   | `*.mdc` and `*.md` rules: see below                         |
| `.cursorrules`, `.windsurfrules`  | the file                                                    |
| `.github/copilot-instructions.md` | the file                                                    |
| `.clinerules`                     | the file, or `*.md` / `*.txt` inside it when it is a folder |

**Which are on.** Settings, Profiles, the profile's Context rows, **Rule files to read**:
a comma-separated list of the names above. The default is
`AGENTS.md` only; the others are opt-in because they may be written for another tool.
An empty value reads none. The value is part of the profile (so it exports and
imports with it) and applies from the next message.

**`.cursor/rules`.** A rule applies when its front matter has `alwaysApply: true`, or
when one of its `globs` matches a file in the workspace (a bounded scan of at most
4000 files, six folders deep, skipping hidden folders and `node_modules`). The files a
turn touches are not known when the message is admitted, so "a matching file exists"
stands in for "a matching file is in play". A rule with neither is skipped.

**Limits.** 32 KiB per file (longer text is cut), 96 KiB in all, 64 files in a folder.
Identical text appears once, under the first name that carried it. A link is followed
only when it stays inside the workspace.

**Where you see it.** `/instructions` lists each file as `rule-file: <path>`, with the
reason in brackets when it was cut, left out as a copy of another, or skipped
(`rule-file-skipped`), and the text itself under the heading
"Workspace rule files". An open preview re-reads when a rule file changes (a file
system notification, no polling, when SyPi runs on the same machine as the workspace);
`r` re-reads at any time, and every new message reads the files again.
