# Airtable (optional)

`@sypi/airtable` is separately installed; core neither imports nor bundles it. It shows **your Airtable bases, tables and
records** in a panel built for a phone-width terminal, and lets the model read them and propose changes you approve.

## What it adds

| Surface                    | What it does                                                                                                                                                                                                                                                        |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/airtable` (alias `/at`)  | A panel listing your **bases** (each a button, tagged with what the token may do). A base opens to its **tables**, a table to its **records**, a record to its **fields**. **Back** returns one level, read again.                                                  |
| A table's records          | A table of the primary field and the next fields (four columns by default); on a narrow screen the client stacks the rows into cards. Each row also has a button (`1. Ana Lindqvist`) that opens the record. **Prev** and **Next** page by Airtable's offset token. |
| **Search** field           | Words typed here become a `filterByFormula` that finds them (any case) in the table's fields; **Clear search** shows everything again.                                                                                                                              |
| An opened record           | **Back**, **Open** (the record in your browser), **Delete**, every field that has a value in the table's order, and a **Change fields** box.                                                                                                                        |
| **New record** field       | On a table: `Field: value` lines (a line that does not start with a field name continues the value above it, so long text may have line breaks) stage a new record.                                                                                                 |
| `/airtable app… tbl… rec…` | Opens a base, a table or a record by id; `/airtable search <words>` searches the table on screen, `/airtable #2` opens the second row of the list on screen, `/airtable bases` lists the bases.                                                                     |
| `airtable_read` (model)    | Read-only. `kind`: `bases`, `tables` (with `base`; fields and their types), `records` (with `base` and `table`; `search`, `formula`, `fields`, `limit`, `offset`) or `record` (with `id`). A list returns `next_offset`, which the model passes back as `offset`.   |
| `airtable_update` (model)  | `action`: `create`, `update` (with `id`) or `delete` (with `id`), on a `base` and `table`; `fields` is a list of `{name, value}`. **Asks for your consent on every call** and then waits for your Approve (see below).                                              |

## Connect it

Palette action **Connect an HTTP API** with the address `https://api.airtable.com/v0/` and your **personal access token**
as the token (the default bearer scheme: `Authorization: Bearer <token>`). Create the token at
`https://airtable.com/create/tokens` with the scopes `data.records:read`, `data.records:write` and `schema.bases:read`,
and give it access to the bases you want. SyPi keeps the secret and the host adds it to requests to the destinations the
setup creates; the package never sees it.

The setup writes one destination per method; the package uses GET (reads), POST (new records), PATCH (changes) and DELETE
(removals). Every request is also put to you by the host (destination, revision and method), as for any network effect.

## Changes are approved twice

A write tool never sends on its own. It looks the record up, converts the values by the field's type, then **stages** the
change: the panel shows `Approve: <action>` with the table and record, the request line (`PATCH …/<base>/<table>/<record>`) and
the **exact JSON body** that will be sent, and the tool call waits for you. **Approve** sends exactly that body; **Discard**
(or no answer before the call's deadline) sends nothing and tells the model so. The tool also asks the host for consent on
every call. The panel's own **Delete** button, **New record** and **Change fields** boxes stage the same card; a delete
card says it has no body and cannot be undone here, and the **Delete** button asks for a second tap when your client is set
to confirm destructive buttons.

Values are text and are converted by the table's field type: numbers and currency become JSON numbers, checkboxes take
yes or no, multiple selects and record links take comma-separated lists (links take record ids), dates are `YYYY-MM-DD`.
A value Airtable computes (formula, rollup, created time, autonumber) or that needs a file is refused before a card shows,
and so is an unknown field. When the schema answer was cut by the size cap and the table is past the cut, the card shows
`"typecast": true` and Airtable converts the values itself. A server error after Approve is reported as "Not confirmed"
(a 5xx may still have applied the change: check Airtable before retrying).

## Paging and size

The package asks for the host's largest response cap (48 KiB) for base schemas; every list still names a `pageSize` and the few `fields[]` it needs (the panel asks for its
columns, the model for the first six fields unless it names its own); Airtable would otherwise return every field. Lists
page by Airtable's opaque **offset tokens**: the panel keeps the tokens of the pages before, so Prev works, and the model
gets `next_offset`. A row the host cut in half is dropped and the panel and tool say the answer was cut. A base's schema
(`/meta/bases/<base>/tables`) cannot be narrowed: a base with very many fields may be cut, and the tables past the cut are
then not listed.

## Package settings

Profile editor, **Plugins**, **Review package settings**, as a JSON value for package `airtable` with origin
`local:sypi-airtable`. The guided setup writes `destinations`; the rest are optional.

| Name             | Default             | Meaning                                                     |
| ---------------- | ------------------- | ----------------------------------------------------------- |
| `destinations`   | (setup)             | `[{destinationId, destinationRevision, method, url}]`       |
| `baseUrl`        | the setup's address | the Web API root (the address you typed in the setup)       |
| `limit`          | 10                  | rows a read tool returns when the call gives no limit, 1-25 |
| `panelRows`      | 8                   | rows the panel lists, 1-20                                  |
| `columns`        | 4                   | field columns the panel's records table shows, 1-6          |
| `fields`         | 20                  | fields an opened record shows, 1-60                         |
| `textChars`      | 1000                | characters of one field value the panel shows, 100-4000     |
| `timeoutSeconds` | 30                  | seconds a request may take, 1-110                           |

## Limits

- Fixtures in the tests and the fake server follow the shapes Airtable's Web API reference documents; no live account was
  available when this was written, so a variation in a real answer may need a fix.
- Linked-record fields show Airtable's record ids, not the linked records' names. Attachments, collaborators, buttons and
  other computed fields are shown as text and cannot be changed from here; percent fields are not changed (their JSON
  scale is not settled here). One record is created, changed or deleted per approval; there is no batch write.
- The panel searches the table's first eight fields only; use the model's `formula` for anything finer.
