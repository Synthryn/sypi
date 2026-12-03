# Saved prompts

A saved prompt is a Markdown file you reuse as a slash command. Put `review.md` in your prompts
folder and `/review src/app.ts security` puts the filled-in text in the composer; you read it and
press Enter. Nothing is sent for you.

## Where prompts live

| Folder  | Default                           | Setting                                       |
| ------- | --------------------------------- | --------------------------------------------- |
| Global  | `prompts/` in the SyPi home       | `prompts.directory`                           |
| Project | `.sypi/prompts/` in the workspace | `prompts.projectDirectory` (empty reads none) |
| Other   | see below                         | `commands.foreignDirs`                        |

A project prompt wins over a global one of the same name, and any prompt in your own folders wins
over one read from another setup's folder. A name a built-in command already uses is left to the
built-in.

### Folders kept by other setups

Prompts saved in `.claude/commands`, `.codex/prompts`, `.opencode/commands` or
`.agents/commands` also become commands, read in the workspace (as project prompts) and in your
home folder (as global ones). `commands.foreignDirs` switches each folder on or off, edited as
`{".codex/prompts": false}` (all four are on by default; other names are refused). Only the `*.md`
files directly inside are read, as plain text with the same `description`, `arguments` and
`$ARGUMENTS` placeholders; anything else in their front matter is ignored. The folders come after
your own, so a prompt of yours wins a name clash. They are read-only: the manager tags their
prompts `from <folder>`, offers no Delete for them, and **Edit** opens a copy that **Save** writes
into your own folder (refused if you already have a prompt of that name); the original file is
never changed.

## The file

```markdown
---
description: Review a file for a kind of issue
arguments: <file> [focus]
---

Review $1 for $2 issues. Be concise.
```

- `description` is shown in the `/` popover, the palette and the manager (default: the first line).
- `arguments` is the hint after the command (default: the placeholders the text uses, such as `$1 $2`).
- Only those two lines of front matter are read, as plain text.

Placeholders: `$1`, `$2`... one argument each; `$ARGUMENTS` or `$@` all of them; `${@:2}` from the
second on. Quotes group words (`/review "my file.ts"`). A prompt without placeholders gets the
arguments appended after a blank line.

## Use

- Type `/`: every prompt is listed with its description and arguments, and in the command palette.
- `/prompts <name> [arguments]` does the same as `/<name> [arguments]`.
- `/prompts` opens the manager: search (name, description, text), preview, **Use** (Enter),
  **New** (Alt+N), **Edit** (Alt+E), **Duplicate** (Alt+D), **Delete** (Alt+X, asks first) and
  **Open file** (the program in `prompts.openCommand`, else the system opener). A new prompt is
  saved globally or, when a project folder is set, in the project. In the editor Alt+S saves, Esc
  leaves.
- `/prompts new <name>` and `/prompts edit <name>` open the editor on that name.
- Files changed outside SyPi (an editor, git) are picked up while it runs; no restart.

## Trust

Prompt files are text. A prompt runs no program, sets no setting, grants no approval and chooses no
model: its text only lands in the composer. A repository's prompts are read like its other files:
only regular files of at most 64 KiB (symlinks and larger files are skipped), and the folders and
the open command (`prompts.directory`, `prompts.extraDirectories`, `prompts.projectDirectory`, `prompts.openCommand`) can only be
set in your own settings, never by a project file. Names are letters, digits, `.`, `-`, `_`, so a
prompt never leaves its folder.

## Settings

All under **Interface -> Prompt templates** (`prompts.*`): `enabled` (off removes the commands and
the manager), the folders (`extraDirectories` adds up to eight absolute folders read after your own;
a prompt in your own or the project's folder wins over one of the same name there), `width` of the manager, and every label and hint. `commands.foreignDirs` is on the same page.
