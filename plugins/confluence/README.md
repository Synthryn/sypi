# Confluence

The plugin connects SyPi to
[Confluence Cloud](https://www.atlassian.com/software/confluence) through its REST APIs (v2 for pages and spaces,
v1 only for CQL search, which v2 does not have): search pages, list spaces, read a page as Markdown, and create or
append to a page (each held for your **Post**).

## Install

```sh
sypi --plugin install confluence
```

Or open `/plugins` in a session, choose **Confluence**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface                        | What it does                                                                                                                                                                                                                                                                         |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/confluence` (`/cf`, `/wiki`) | A panel with a search field. `/confluence <words>` searches, `/confluence <page link or id>` opens a page, `/confluence spaces` lists spaces (pick one to see its latest pages), `/confluence cql <query>` runs CQL, `/confluence new <title>` drafts a page in the `space` setting. |
| `confluence_search` (model)    | Search by words (CQL text search over pages; no words lists the latest edits), in one space, or run a CQL query. Each row carries the id the other tools take. Read-only.                                                                                                            |
| `confluence_read` (model)      | Read a page as Markdown (headings, nested lists, tasks, code, tables, links, panels), continuing from `offset`. Read-only.                                                                                                                                                           |
| `confluence_write` (model)     | `mode: "append"` adds Markdown to the end of a page; `mode: "create"` makes a page in a space under an optional parent. **Waits for you** (see below).                                                                                                                               |

In the panel a page opens as Markdown parts (code in code blocks, tables as tables) with **Previous** / **Next**,
**Append**, **New subpage**, **Copy link** and **Open in browser**. **Append** and **New subpage** open a draft: write
Markdown in the field, or press **Paste selection** / **Paste clipboard** (the client runs `/confluence` with the
text, and inside a draft that text is added to it; `/confluence cancel` leaves the draft). **Save conversation** fills
the message with a request, and the model calls `confluence_write`. A draft holds at most 6000 bytes: the most one
approval card shows whole.

## Connect it (Confluence Cloud)

1. Create an API token at [id.atlassian.com/manage-profile/security/api-tokens](https://id.atlassian.com/manage-profile/security/api-tokens).
2. In SyPi run the palette action **Connect an HTTP API**: the address `https://your-site.atlassian.net`, a name
   (for example `confluence`), switch the scheme to **basic**, then your Atlassian **email** and the **token**
   (typed separately; the host joins them as `email:token` and sends Basic authentication).

The setup creates one network destination per method at that address (this package uses `GET`, `POST` and `PUT`),
writes the package settings into the active profile and stores the credential in SyPi's credential store. The
package never sees the token (the host does not let a package set `Authorization`). Every request is also put to you
by the host, as for any network effect. Search is a `GET`. Data Center and Server have no `/wiki/api/v2`; this
package is for Cloud.

## Changes are approved twice

A write tool never sends on its own. It looks up the page or the space, converts the Markdown to Confluence storage
format, then **stages** the change: the panel shows `Approve: <action>` with the space, the parent (for a new page)
or the page (for an append) and the **exact Markdown**, and the tool call waits for you. **Post** sends exactly the
previewed change; **Discard** (or no answer before the call's deadline) sends nothing and tells the model so. The tool
also asks the host for consent on every call. The panel's own drafts stage the same card. A card that could not be shown is dropped: the call fails, and nothing can be sent from it later.

- **Append** has no server-side append in the API, so Post reads the page again, adds the new markup after its last
  block and writes it back as the next version (a page edited since the preview keeps those edits; one edited
  between the read and the write is refused as a version conflict and nothing is lost). A page the host had to cut
  at its response cap, or one whose body plus the new text would not fit one 16 KiB request, is refused before the
  card: it could not be rewritten whole.
- **Create** needs a space key (`space` in the call, the draft's field, or the `space` setting) or a parent page
  (whose space is used). A parent in another space than the one named is refused.

## What reading and writing map

Reading: headings, paragraphs, bold, italic, strike, code, links, line breaks, bullet and numbered lists (nested),
task lists, tables (a header row of `th` cells becomes the header), `pre`, quotes, rules, page and attachment links,
mentions, emoticons, status lozenges, and the macros **info / note / warning / tip / panel** (a quote with its title),
**code / noformat**, **expand** (its title, then its body). Any other macro appears as
`[Unsupported Confluence macro: name]` (its body, if it has one, follows). Pages served in Atlassian document format
read the same way; an unknown node shows as `[Unsupported Confluence node: type]`.

Writing: headings, paragraphs, `**bold**`, `*italic*`, `~~strike~~`, `` `code` ``, `[links](https://…)`, `[title](page:SPACE/Title)`
(a page link), `![alt](https://…)`, bullet / numbered lists (nested), to-dos (`- [x]`, `- [ ]`, which become tasks;
nested to-dos are flattened), quotes, `---`, pipe tables (the first row is the header) and fenced code (the language
becomes the code macro's when Confluence has it).

## Settings

Package settings (Settings > Plugins tab > Package settings > Confluence settings). Every one has a default; the guided setup writes only
`destinations`.

| Setting          | Default             | Meaning                                                                               |
| ---------------- | ------------------- | ------------------------------------------------------------------------------------- |
| `destinations`   | (from the setup)    | The consented endpoints; `GET`, `POST` and `PUT` ones must cover the site.            |
| `site`           | the setup's address | The site root (`https://name.atlassian.net`); a `/wiki` folder at the end is dropped. |
| `limit`          | 10 (1–25)           | Results a search returns by default.                                                  |
| `readChars`      | 12000 (200–12000)   | Characters of Markdown one `confluence_read` result holds; `offset` continues.        |
| `space`          | none                | Space key a new page goes in, and a search is narrowed to, when a call names none.    |
| `timeoutSeconds` | 30 (1–110)          | Seconds a request may take.                                                           |

## Limits worth knowing

The host caps a response (the setup's **Response cap**, 32 KiB by default for `GET`, up to 48 KiB; 16 KiB for `POST`/`PUT`) and a
request body at 16 KiB. A page that does not fit the cap is read as far as it arrived and reported as cut. Search
returns pages only (not blog posts, comments or attachments). Macros that render live content (page trees, Jira
lists, includes) cannot be shown; they appear as unsupported.

## Impact

No static prompt text beyond the tool descriptions, no hooks, no model calls of its own.
