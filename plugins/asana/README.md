# Asana (optional)

`@sypi/asana` is separately installed; core neither imports nor bundles it. It shows **your Asana tasks** and projects
in a panel built for a phone-width terminal, and lets the model read them and propose changes you approve.

## What it adds

| Surface                | What it does                                                                                                                                                                                                                                                      |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/asana`               | A panel with tabs **My tasks** (your incomplete tasks) and **Projects**. Each task row is one button (`○ title`) and tags: the due date (**Overdue 2d** red, **Today** amber, later dates plain) and its projects. Next and Prev page the list.                   |
| A project              | Open a project from **Projects** to see its incomplete tasks; **Back** returns to the list.                                                                                                                                                                       |
| An opened task         | **Back**, **Open** (the task in your browser), **Complete** or **Reopen**, due date and project tags, the notes, subtasks (each a button that opens it), the newest comments (system events such as "changed the due date" are left out) and a **Comment** field. |
| **New task** field     | On a task list: typing a title stages a new task assigned to you (in that project when a project is open).                                                                                                                                                        |
| `/asana projects`      | Also `tasks`; `/asana 1200000000000001` opens a task by id, `/asana project 1300000000000001` a project, `/asana #2` the second row of the list on screen.                                                                                                        |
| `asana_read` (model)   | Read-only. `kind`: `tasks` (mine), `projects`, `project_tasks` (with `id`) or `task` (with `id`). Results are tables and cards; a list returns `next_offset`, which the model passes back as `offset` for the next page.                                          |
| `asana_update` (model) | `action`: `complete`, `uncomplete`, `comment` (with `id` and `text`) or `create` (with `name`, optional `notes`, `due_on`, `project`). **Asks for your consent on every call** and then waits for your Approve (see below).                                       |

## Connect it

Palette action **Connect an HTTP API** with the address `https://app.asana.com/api/1.0/` and your **personal access token**
as the token (the default bearer scheme: `Authorization: Bearer <token>`). Create the token in Asana under **My settings →
Apps → Developer apps → Personal access tokens**. SyPi keeps the secret and the host adds it to requests to the
destinations the setup creates; the package never sees it.

The setup writes one destination per method; the package uses GET (reads), PUT (complete, reopen) and POST (comments,
new tasks). Every request is also put to you by the host (destination, revision and method), as for any network effect.

## Changes are approved twice

A write tool never sends on its own. It looks the task up, then **stages** the change: the panel shows `Approve: <action>`
with the task, the request line (`PUT …/tasks/<id>`) and the **exact JSON body** that will be sent, and the tool call waits
for you. **Approve** sends exactly that body; **Discard** (or no answer before the call's deadline) sends nothing and
tells the model so. The tool also asks the host for consent on every call. The panel's own **Complete**, **Reopen**,
**Comment** and **New task** fields stage the same card. A change Asana would not make (completing a complete task) is
refused before a card shows, and a proposal that no POST/PUT destination covers is refused up front. A server error after
Approve is reported as "Not confirmed" (a 5xx may still have applied the change: check Asana before retrying).

## Paging and size

Responses default to 16 KiB, so every request names the few fields it needs (`opt_fields`) and a `limit`. Asana pages with
opaque **offset tokens** (`next_page.offset`): the panel keeps the tokens of the pages before, so Prev works, and the
model gets `next_offset`. A row the host cut in half is dropped and the panel and tool say the answer was cut. Comments
come oldest first mixed with system events, so up to three pages of 50 are read to reach the newest.

## Package settings

Profile editor, **Plugins**, **Review package settings**, as a JSON value for package `asana` with origin
`local:sypi-asana`. The guided setup writes `destinations`; the rest are optional.

| Name             | Default             | Meaning                                                                                       |
| ---------------- | ------------------- | --------------------------------------------------------------------------------------------- |
| `destinations`   | (setup)             | `[{destinationId, destinationRevision, method, url}]`                                         |
| `baseUrl`        | the setup's address | the REST API root (the address you typed in the setup)                                        |
| `workspace`      | `""`                | the workspace gid tasks and projects are listed in; empty takes the account's first workspace |
| `limit`          | 10                  | rows a read tool returns when the call gives no limit, 1-25                                   |
| `panelRows`      | 8                   | rows the panel lists, 1-20                                                                    |
| `subtasks`       | 8                   | subtasks an opened task shows, 0-25                                                           |
| `comments`       | 5                   | comments an opened task shows, 0-20                                                           |
| `textChars`      | 1000                | characters of notes or a comment the panel shows, 100-4000                                    |
| `timeoutSeconds` | 30                  | seconds a request may take, 1-110                                                             |

## Limits

- Fixtures in the tests and the fake server follow the shapes Asana's API reference documents; no live account was
  available when this was written, so a variation in a real answer may need a fix.
- One workspace at a time (the first, or `workspace`). My tasks are the tasks assigned to you, not the order of your
  "My tasks" board sections. No search, assignee or section changes, deleting, due-date edits, attachments or custom fields.
- Tasks created from the panel have only a title; the model can add notes, a due date and a project.
- Due dates are plain dates compared with today in UTC; ages do not tick: press **Refresh**.
