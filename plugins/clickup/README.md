# ClickUp (optional)

`@sypi/clickup` is separately installed; core neither imports nor bundles it. It shows **your ClickUp tasks** and lets you
browse workspaces, spaces and lists in a panel built for a phone-width terminal, and lets the model read them and propose
changes you approve.

## What it adds

| Surface                  | What it does                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/clickup` (alias `/cu`) | A panel with tabs **My tasks** (your open tasks across the workspace, soonest due first) and **Workspaces** (workspace → space → list → tasks). Each task row is one button (`○ title`) and tags: the due date (**Overdue 2d** red, **Today** amber, later dates plain), the status (coloured by the status's colour) and the priority. Next and Prev page the list.                  |
| An opened list           | Its open tasks, **Back**, and a **New task** field: typing a title stages a new task assigned to you in that list.                                                                                                                                                                                                                                                                    |
| An opened task           | **Back**, **Open** (the task in your browser), the tags, who it is assigned to and its list, one **status button** per status of its list (the current one marked ●), the due buttons **Today**, **Tomorrow**, **In a week**, **No date** and a **Due date** field, the description, checklists, subtasks (each a button that opens it), the newest comments and a **Comment** field. |
| `/clickup workspaces`    | Also `mine`; `/clickup 86a1b2c3d` opens a task by id, `/clickup list 901100000001` a list, `/clickup #2` the second row of what is on screen. Plain `/clickup` after a task goes back to what it was opened from.                                                                                                                                                                     |
| `clickup_read` (model)   | Read-only. `kind`: `teams`, `spaces` (of a workspace), `lists` (of a space, with folders), `my_tasks`, `tasks` (of a list, with `id`) or `task` (with `id`). Results are tables and cards; task lists return `page` and `has_more`, and the model passes `page + 1` for the next page.                                                                                                |
| `clickup_update` (model) | `action`: `status` (with `id` and `status`), `due` (with `id` and `due_on`, or `none` to clear), `comment` (with `id` and `text`) or `create` (with `list_id`, `name`, optional `description`, `due_on`). **Asks for your consent on every call** and then waits for your Approve (see below).                                                                                        |

## Connect it

Palette action **Connect an HTTP API** with the address `https://api.clickup.com/api/v2/` and your **personal API token**
as the token. ClickUp takes the token bare in the header (`Authorization: pk_…`), so press the scheme button until it
reads **plain** (or set _Destinations > HTTP API setup > Token scheme_ to `plain` to start there); `Bearer` is refused for a
personal token. Create the token in ClickUp under your avatar → **Settings → Apps → API Token**. SyPi keeps the secret and
the host adds it to requests to the destinations the setup creates; the package never sees it.

The setup writes one destination per method; the package uses GET (reads), PUT (status, due date) and POST (comments, new
tasks). Every request is also put to you by the host (destination, revision and method), as for any network effect.

## Changes are approved twice

A write tool never sends on its own. It looks the task up (and, for a status, the statuses its list has), then **stages**
the change: the panel shows `Approve: <action>` with the task, the request line (`PUT …/task/<id>`) and the **exact JSON
body** that will be sent, and the tool call waits for you. **Approve** sends exactly that body; **Discard** (or no answer
before the call's deadline) sends nothing and tells the model so. The tool also asks the host for consent on every call.
The panel's own status and due buttons, **Due date**, **Comment** and **New task** fields stage the same card. A change
ClickUp would not make (a status the list does not have, the status the task already has) is refused before a card shows,
and a proposal that no POST/PUT destination covers is refused up front. A server error after Approve is reported as "Not
confirmed" (a 5xx may still have applied the change: check ClickUp before retrying).

A due date without a time is sent as noon UTC with `due_date_time: false`, the same calendar day in every zone from UTC-12
to UTC+11. Due dates are read in the zone ClickUp reports for your account.

## Paging and size

The package asks the host for its largest response cap, 48 KiB. ClickUp pages task lists by `page` (0, 1, …), 100 to a page, with no way to ask
for fewer or for a smaller task, and a real task answer is a few KiB, so a page is often **cut** by the cap. The package
drops a row the host cut in half, and the panel and tool say the answer was cut (the cut also loses ClickUp's last-page flag,
so **Next** stays on offer). Lists are ordered by due date, so the most urgent come first; to reach the rest, narrow in
ClickUp (a list instead of everything) or open a task by id.

## Package settings

Profile editor, **Plugins**, **Review package settings**, as a JSON value for package `clickup` with origin
`local:sypi-clickup`. The guided setup writes `destinations`; the rest are optional.

| Name             | Default             | Meaning                                                                                 |
| ---------------- | ------------------- | --------------------------------------------------------------------------------------- |
| `destinations`   | (setup)             | `[{destinationId, destinationRevision, method, url}]`                                   |
| `baseUrl`        | the setup's address | the REST API root (the address you typed in the setup)                                  |
| `team`           | `""`                | the workspace id My tasks and the tools read; empty takes the account's first workspace |
| `panelRows`      | 12                  | rows the panel lists, 1-30                                                              |
| `subtasks`       | 8                   | subtasks an opened task shows, 0-25                                                     |
| `comments`       | 5                   | comments an opened task shows, 0-20                                                     |
| `textChars`      | 1000                | characters of a description or a comment the panel shows, 100-4000                      |
| `timeoutSeconds` | 30                  | seconds a request may take, 1-110                                                       |

## Limits

- Fixtures in the tests and the fake server follow the shapes ClickUp's API v2 reference documents; no live account was
  available when this was written, so a variation in a real answer may need a fix.
- My tasks and the tools read one workspace at a time (`team`, else the first). Browsing reaches every workspace.
- Tasks in a closed status are left out of lists. No search, assignee changes, priority or tag edits, deleting, time
  tracking, attachments or custom fields. Tasks created from the panel have only a title; the model can add a description and
  a due date. Custom task ids (`DEV-12`) are not looked up.
- Back shows a list as it was when you left it; press **Refresh** after a change. Due dates are compared with today in your
  account's zone and do not tick: press **Refresh**.
