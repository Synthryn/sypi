# Notion

The plugin connects SyPi to
[Notion](https://www.notion.so) through its public REST API (`https://api.notion.com`, version `2022-06-28`,
pinned in every request): search pages and databases, read a page as Markdown, query a database with a
simple filter, and append to or create a page (each held for your **Post**).

## Install

```sh
sypi --plugin install notion
```

Or open `/plugins` in a session, choose **Notion**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface                 | What it does                                                                                                                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/notion` (`/no`)       | A panel with a search field. `/notion <words>` searches, `/notion <link or id>` opens a page or database, `/notion db <link> <property>=<value>` queries a database, `/notion new <title>` drafts a page under the `parent` setting. |
| `notion_search` (model) | Search by title words (or list the latest edits) for pages and/or databases; each row carries the id the other tools take. Read-only.                                                                                                |
| `notion_read` (model)   | Read a page as Markdown (headings, nested lists, to-dos, quotes, callouts, code, tables, links, pictures), continuing from `offset`; given a database, list its rows, narrowed by `property` with `equals` or `contains`. Read-only. |
| `notion_append` (model) | Add Markdown to the end of a page. **Waits for you** (see below).                                                                                                                                                                    |
| `notion_create` (model) | Create a page under a page, or a row in a database, with Markdown content. **Waits for you.**                                                                                                                                        |

In the panel a page opens as Markdown parts (code in code blocks, tables as tables) with **Previous** / **Next**,
**Append**, **New subpage** and **Copy link**; a database opens as a table with a button per row and a
property/value filter. **Append** and **New subpage** open a draft: write Markdown in the field, or press
**Paste selection** / **Paste clipboard** (the client runs `/notion` with the text, and inside a draft that text is
added to it; `/notion cancel` leaves the draft; client setting _Plugins > Terminal clipboard_ asks first). To
save the conversation, press **Save conversation** (it fills the message with a request) and the model calls
`notion_create`. A draft or a tool call holds at most 8000 bytes of Markdown; split longer text into several calls.

## Connect it

1. Create an internal integration at [notion.so/my-integrations](https://www.notion.so/my-integrations) and
   copy its token. Give it the capabilities you want: _Read content_ always, _Update content_ and _Insert
   content_ for append and create.
2. In Notion, open each page or database you want available, then **••• > Connections** and add the
   integration. An integration sees only what is shared with it; anything else answers "not found".
3. In SyPi run the palette action **Connect an HTTP API**: the address `https://api.notion.com`, a name
   (for example `notion`) and the token. Leave the scheme at `Bearer` (the default).

The setup creates one network destination per method at that address (this package uses `GET`, `POST` and
`PATCH`), writes the package settings into the active profile and stores the token in SyPi's credential
store. SyPi adds the `Authorization: Bearer` header to each request itself; the package never sees the token
(the host does not let a package set that header, so the token is a credential of the destination rather than
a package secret). Every request is also put to you by the host (destination, revision and method), as for
any network effect. Search and database queries are `POST` requests but only read.

## Changes are approved twice

A write tool never sends on its own. It looks up the page (or the database's title property), converts the
Markdown to Notion blocks, then **stages** the change: the panel shows `Approve: <action>` with the target,
the block count and a preview of the Markdown limited to 1,500 characters, and the tool call waits for you.
**Post** sends the whole staged change, including any text beyond the preview; **Discard** (or no answer before the call's deadline) sends nothing and tells the model so. Each
write tool also asks the host for consent on every call. The panel's own drafts stage the same card. A card that could not be shown is dropped: the call fails, and nothing can be sent from it later.

A proposal no destination covers is refused before anything is shown. Long text goes out in several requests
(at most 100 blocks and about 13 KB each, the host's 16 KiB request cap); if a later part fails the result says
how many parts were added ("Not confirmed"; check Notion before retrying). A proposal, from a tool or a panel
draft, holds at most 8000 bytes of Markdown and 300 blocks.

## Markdown that becomes blocks

Headings (`#` to `###`; deeper levels become `###`), bullet / numbered / to-do lists (`- [ ]`, `- [x]`)
nested by indentation (Notion takes two levels of nesting in one request, deeper items are flattened), quotes
(`>`), fenced code with a language (mapped to Notion's names, otherwise plain text), `---`, `$$` equations,
pipe tables (the first row is the header), images on their own line, paragraphs, and inline `**bold**`,
`*italic*`, `~~strike~~`, `` `code` `` and `[links](https://…)`. Reading is the reverse; blocks it cannot draw
(AI blocks, synced content beyond three levels) are named as unsupported.

## Settings

Package settings (Settings → Plugins → Package settings). Every one has a default; the guided setup writes only
`destinations`.

| Setting          | Default                  | Meaning                                                                                    |
| ---------------- | ------------------------ | ------------------------------------------------------------------------------------------ |
| `destinations`   | (from the setup)         | The consented endpoints; `GET`, `POST` and `PATCH` ones must cover `baseUrl`.              |
| `baseUrl`        | `https://api.notion.com` | The API root.                                                                              |
| `limit`          | 10 (1–20)                | Results a search or a database query returns by default.                                   |
| `readBlocks`     | 150 (10–500)             | Blocks one page read fetches (nested ones count) before it stops and says so.              |
| `readChars`      | 12000 (200–12000)        | Characters of Markdown one `notion_read` result holds; `offset` continues.                 |
| `parent`         | none                     | Page or database link or id a new page goes under when a call or `/notion new` names none. |
| `timeoutSeconds` | 30 (1–110)               | Seconds a request may take.                                                                |

## Limits worth knowing

The host caps a response (32 KiB for `GET` with the guided setup, 16 KiB for `POST`/`PATCH`). A page is read
25 blocks at a time; a response cut anyway keeps the blocks that arrived whole and is reported as partial.
Notion's file URLs for uploaded files and pictures expire after an hour. Reading follows nesting three levels
deep; a subpage or an inline database is a link, not part of the page.

## Impact

No static prompt text beyond the tool descriptions, no hooks, no model calls of its own.
