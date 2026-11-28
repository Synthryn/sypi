# Snippets (optional)

`@sypi/snippets` is separately installed; core neither imports nor bundles it. It is your personal
library of reusable text, code and prompt fragments: search it, preview a snippet, fill in its
variables and put it in the message you are writing. The model can read it too. It makes no model
calls and adds no prompt text beyond the tool descriptions.

## Storage

Each snippet is a markdown file in the package's data folder, `<folder>/<name>.md`, so you can edit,
copy and back them up with ordinary tools:

```
---
description: Daily standup note
tags: daily, team
language: markdown
---
Standup {{date}} for {{project|sypi}}
Done: {{done}}
```

The header is optional (a plain `.md` file is a snippet named after the file). Folders go up to three
levels; names, folders and tags use letters, digits, space, dot, dash and underscore. At most 500
snippets of 12,000 bytes each are kept; a file it cannot read is listed in the panel, never lost.

## Variables

`{{name}}` is asked for in the panel's form; `{{name|fallback}}` falls back when left empty.
Filled automatically: `{{date}}`, `{{time}}`, `{{datetime}}`, `{{timestamp}}` (ISO) and `{{workspace}}`
(the folder's name). Anything else is a form field, so `{{clipboard}}`, `{{selection}}` and `{{file}}`
are fields you paste into: a package cannot read your clipboard or selection. Insert appears once every
field has a value or fallback.

## `/snip`

| You type                   | What happens                                                                                  |
| -------------------------- | --------------------------------------------------------------------------------------------- |
| `/snip`                    | The panel: search, a folder or tag filter, the list, **New snippet**, import and export       |
| `/snip <name>`             | The panel with that snippet selected (a unique partial name works; a clash lists the matches) |
| `/snip save <name> <text>` | Keeps the text after the name (`"a name"` in quotes, `folder/name` for a folder)              |
| `/snip import <path>`      | Reads a `.md` file or the `.md` files of a folder inside the workspace; a bundle is split     |
| `/snip export [path]`      | Writes every snippet as one markdown bundle; the host shows the diff and asks first           |

The chosen snippet shows a code preview (cut at `previewLines`), its form, then **Insert** (puts the
filled text in the unsent message) and **Copy**. A button's text travels in the button itself and is
limited to about 220 bytes; a longer snippet offers **Insert reference** instead, a sentence telling
the model to read it with `snippets.get`. **Edit** opens a form (`\n` in the text field is a new
line, for longer text use `/snip save` or edit the file); **Delete** asks first.

To save something you selected or a code block you copied: copy it, then `/snip save <name> ` and
paste. The `snippets.save` tool lets the model save one the same way.

## Tools

| Tool            | What it does                                                                               | Asks       |
| --------------- | ------------------------------------------------------------------------------------------ | ---------- |
| `snippets.list` | Name, folder, tags and description of matching snippets (`query`, `tag`, `folder`)         | no         |
| `snippets.get`  | One snippet with its variables filled from `values` (`"name=value"`), built-ins, fallbacks | no         |
| `snippets.save` | Keep a snippet; an existing name is refused unless `overwrite`                             | every call |

## Settings

Package settings (`hostSettings`), all optional: `listShown` (1-40, default 12), `previewLines` (1-60,
14), `sort` (`folder`, `name` or `recent`), `defaultFolder` (where a snippet saved without a folder
goes), `dateFormat` (tokens `YYYY YY MM DD`, default `YYYY-MM-DD`), `timeFormat` (`HH mm ss`, default
`HH:mm`), `insertLabel`, `copyLabel`, `referenceLabel`, `referenceTemplate` (`{name}` is the snippet) and
`exportPath` (default `snippets-export.md`).

## Import and export format

A bundle is the same markdown, each snippet starting with `---` and a `name:` line (and `folder:` when
it has one) in its header; the text runs to the next header. A line of your own text that is exactly
`---` followed by a `name:` line would start a new snippet. One export holds at most 24 KB; narrow it
with the panel's folder or tag filter.

## Permissions

`presentation.publish` for the panel and `workspace.write` for export (every write asks, with the
diff). Import reads only files that resolve inside the workspace. Nothing is sent over the network.
