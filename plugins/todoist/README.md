# Todoist (optional)

`@sypi/todoist` is separately installed; core neither imports nor bundles it. It shows **your Todoist tasks** (Today,
Upcoming, projects, labels) in a panel built for a phone-width terminal, and lets the model read them and propose
changes you approve. It uses the [Todoist REST API v2](https://developer.todoist.com/rest/v2/).

## What it adds

| Surface                  | What it does                                                                                                                                                                                                                                                                                                                         |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/todoist` (`/td`)       | A panel with tabs **Today** (due today and overdue), **Upcoming** (the next days), **Projects** and **Labels**. A task row is one button (`○ title`) and tags: the due date (**Overdue 2d** red, **Today** amber, repeating tasks say "repeats"), the priority (**p1** red, **p2** amber, **p3** blue; p4 is plain) and its project. |
| A project or a label     | Open one from its tab to see its active tasks; **Back** returns to the list.                                                                                                                                                                                                                                                         |
| An opened task           | **Back**, **Open** (the task in your browser), **Complete**, the **p1 p2 p3 p4** buttons, due date, priority, project and label tags, the description, the newest comments, a **Rename** field, a **Due** field and a **Comment** field.                                                                                             |
| New task field           | On a task list: typing a title stages a new task (in that project, with that label). On **Today** it is due today. The **Due** field above it keeps Todoist's natural-language date ("tomorrow 5pm", "every mon") for the next new task; it goes through unchanged as `due_string`.                                                  |
| Completed here           | A task you complete from the panel is listed under **Completed here** with a **Reopen** button that stages the reopen (Todoist's API lists active tasks only, so a completed task can no longer be opened by id).                                                                                                                    |
| `/todoist upcoming`      | Also `projects`, `labels`, `today`; `/todoist project <name or id>`, `/todoist label <name>`, `/todoist 2995104339` opens a task by id, `/todoist #2` the second row of the list on screen.                                                                                                                                          |
| `todoist_read` (model)   | Read-only. `kind`: `today`, `upcoming`, `projects`, `labels`, `project_tasks` (with `id`), `label_tasks` (with `label`) or `task` (with `id`, adds the description and comments). Results are tables and cards; a list returns `next_offset`, which the model passes back as `offset`.                                               |
| `todoist_update` (model) | `action`: `complete`, `reopen`, `update` (`content`, `description`, `due_string`, `priority` p1 to p4, `labels`), `comment` (`text`), `create` (`content` and the same fields, `project_id`) or `create_many` (`items`: up to 25 tasks). **Asks for your consent on every call** and then waits for your Approve (see below).        |

## Connect it

Palette action **Connect an HTTP API** with the address `https://api.todoist.com/rest/v2/` and your **API token** as the
token (the default bearer scheme: `Authorization: Bearer <token>`). Find the token in Todoist under **Settings →
Integrations → Developer**. SyPi keeps the secret and the host adds it to requests to the destinations the setup
creates; the package never sees it.

The package uses `GET` (reads) and `POST` (every change: create, edit, close, reopen, comment). Every request is also
put to you by the host (destination, revision and method), as for any network effect.

## Changes are approved twice

A write tool never sends on its own. It looks the task up, then **stages** the change: the panel shows
`Approve: <action>` with the task, the request line (`POST …/tasks/<id>`) and the **exact JSON body** that will be sent
(`(no request body)` for complete and reopen), and the tool call waits for you. **Approve** sends exactly that body;
**Discard** (or no answer before the call's deadline) sends nothing and tells the model so. The tool also asks the host
for consent on every call. The panel's own **Complete**, **p1..p4**, **Rename**, **Due**, **Comment** and **New task**
fields stage the same card. An edit that changes nothing is refused before a card shows, and a proposal that no `POST`
destination covers is refused up front. A server error after Approve is reported as "Not confirmed" (a 5xx may still
have applied the change: check Todoist before retrying).

**One approval for a todo list.** `create_many` takes up to 25 tasks (for example the model's own todo list). The card
lists every body and **Approve** sends them one request at a time, in order. If one fails the rest are not sent and the
result says how many were created ("created 2 of 5; stopped at …"): check Todoist before retrying. A list too long to
show on one card (8000 bytes) is refused up front.

## Priority and dates

Todoist's API numbers priority the other way round (4 is urgent). The package speaks the names the apps use: `p1`
(urgent, red) to `p4` (normal), and the card shows the number Todoist receives. Due dates in a request are
`due_string`, Todoist's own natural language; what it understands is Todoist's to decide, a phrase it refuses comes
back as the error of that request. `no date` clears a due date. Date-only comparisons use the date Todoist reports (in
your account's time zone) against today in UTC, so around midnight the "Overdue" count can be a day off; press **Refresh**.

## Size

Responses default to 16 KiB and Todoist's v2 lists cannot be trimmed to fewer fields, so about 20 tasks fit one answer.
A row the host cut in half is dropped and the panel and tool say the answer was cut. Todoist's v2 lists do not page: the
panel pages (Next and Prev) through what was read, and the model's `offset` does the same.

## Package settings

Profile editor, **Plugins**, **Review package settings**, as a JSON value for package `todoist` with origin
`local:sypi-todoist`. The guided setup writes `destinations`; the rest are optional.

| Name             | Default             | Meaning                                                          |
| ---------------- | ------------------- | ---------------------------------------------------------------- |
| `destinations`   | (setup)             | `[{destinationId, destinationRevision, method, url}]`            |
| `baseUrl`        | the setup's address | the REST API root (the address you typed in the setup)           |
| `limit`          | 10                  | rows a read tool returns when the call gives no limit, 1-25      |
| `panelRows`      | 8                   | rows the panel lists, 1-20                                       |
| `comments`       | 5                   | comments an opened task shows, 0-20                              |
| `textChars`      | 1000                | characters of a description or comment the panel shows, 100-4000 |
| `upcomingDays`   | 7                   | days ahead the Upcoming view looks, 1-30                         |
| `timeoutSeconds` | 30                  | seconds a request may take, 1-110                                |

## Limits

- Fixtures in the tests and the fake server follow the shapes Todoist's REST v2 reference documents; no live account was
  available when this was written, so a variation in a real answer may need a fix.
- Todoist is moving integrations to its unified API v1; this package targets v2 (`https://api.todoist.com/rest/v2/`).
- Active tasks only: completed tasks are not listed or served by id (reopen one from **Completed here**, or by id with
  the tool). No sections, sub-task lists, reminders, deleting, moving between projects, or attachments.
- Times are shown as Todoist reports them (floating times as written, zoned times in their zone); recurring tasks show
  "repeats" and their words in the opened task.
