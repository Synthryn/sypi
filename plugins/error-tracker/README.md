# Error tracker (optional)

`@sypi/error-tracker` is separately installed; core neither imports nor bundles it. It connects SyPi to a
self-hosted or cloud error-tracking service that offers a Sentry-compatible public REST API (`/api/0/…`
under organizations): list unresolved issues, read one with the stack trace of its newest event, list
events, and resolve, ignore or assign an issue (each held for your **Post**). A stack trace is mapped onto
the files of your workspace, and the **`/errors`** panel groups your unresolved errors by project.

## What it adds

| Surface            | What it does                                                                                                                                                                                                                                                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/errors`          | A panel with **unresolved issues grouped by project** and their counts, the busiest project first; each issue has an **Open** button. `/errors WEB-1A` opens one; `/errors project web` narrows the list (no slug shows all).                                                                                                   |
| An opened issue    | Level, status, event and user counts, the raised exception, the **failing code with the failing line marked**, the frame list, **Open src/app/views.py:42** (the editor pane, at that line), **Ask the agent to fix**, **Copy link**, and status buttons (**→ resolved**, **→ ignored**, **→ unresolved**) that stage a change. |
| Read tools (model) | `errors.project.list`, `errors.issue.list` (project, environment, release filters), `errors.issue.view` (with the stack trace), `errors.event.list`. Results are cards; a view also opens the issue in the panel.                                                                                                               |
| Write tool (model) | `errors.issue.update`: `status`, `inNextRelease`, `assignee`. **It waits for you** (see below).                                                                                                                                                                                                                                 |

## Connect it

Create an auth token in the service with the scopes `project:read`, `event:read` and (to change issues)
`event:write`. Then run the palette action **Connect an HTTP API**: the address of the service (for
example `https://errors.example.org`), a name (for example `error-tracker`) and the token. Keep the
`Bearer` scheme. The setup creates one network destination per method at that address, writes them
into the package settings of the active profile and stores the token in SyPi's credential store. SyPi adds
the token to each request itself; the package never sees it, and lets the destination return response
bodies. Every request is also put to you by the host
(destination, revision and method), as for any network effect.

The API is looked for under `<address>/api/0/`. If the organization is not set in the package settings, the
only organization the token can see is used; with several, the call names them and asks you to set
`organization`.

## Stack traces and your files

`errors.issue.view` and the panel list the frames of the newest event's raised exception, the newest first.
By default only frames of your own code (`inApp`) are listed, falling back to all frames when none is.

A frame's path is mapped to a workspace file: its scheme and query are dropped, `pathMap` rewrites
prefixes (`/app/` → ``), then leading folders are dropped one at a time until a file exists. At least
`mapMinSegments` trailing segments (default 2) must remain, so a bare `index.js` does not match an
unrelated file. A file that resolves outside the workspace (a `..` step or a link that leaves it) is never
read. The failing line is shown from the workspace file with `markGlyph` in front of it; when no file
matches, from the lines the event itself carries, and the panel says which. **Open** needs the editor pane
of your client; without one it says so.

## Changes are approved twice

`errors.issue.update` never sends on its own. It reads the issue, then **stages** the change: the panel
shows `Approve: Update WEB-1A` with a preview (`Status: unresolved → resolved`, `Assignee: none → ana`) and
the tool call waits for you. **Post** sends exactly the previewed `PUT`; **Discard** (or no answer before
the call's deadline) sends nothing and tells the model so. The tool also asks the host for consent on every
call. The panel's own status buttons stage the same card. A proposal no `PUT` destination covers is refused
before anything is shown, and a failure after Post is reported as "Not confirmed" (the change may have
been applied: check the tracker before retrying).

## Tools

An issue is named by its id (`1001`) or short id (`WEB-1A`), a project by slug, name or id.

| Tool                  | Input                                                                                                                                                                        |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `errors.project.list` | `limit`                                                                                                                                                                      |
| `errors.issue.list`   | `project`, `environment`, `release`, `query` (the service's search terms; replaces the default `is:unresolved`), `sort` (`date`, `new`, `freq`, `user`), `limit`             |
| `errors.issue.view`   | `issue`, `environment`                                                                                                                                                       |
| `errors.event.list`   | `issue`, `environment`, `limit`                                                                                                                                              |
| `errors.issue.update` | `issue` and any of `status` (`unresolved`, `resolved`, `ignored`), `inNextRelease` (with `resolved`), `assignee` (username, email, `user:ID`, `team:SLUG`; `none` unassigns) |

A response over the `GET` destination's cap (32 KiB by default; client setting _Destinations > HTTP API
setup > Response cap) is withheld whole by the host, because the destination carries a token: lower `limit`
or `panelFetch`, or raise the cap. Filters run on the service's side. A response the host cut at its size cap keeps the rows that arrived whole
and says it is truncated; a next page offered by the service is reported as "more".

## Settings

Package settings (Plugins → Review package settings). Every one has a default; the guided setup writes
only `destinations`.

| Setting          | Default                                               | Meaning                                                                                |
| ---------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `destinations`   | (from the setup)                                      | The consented endpoints; a `GET` one must cover the API, a `PUT` one to change issues. |
| `baseUrl`        | the address of the `GET` destination                  | The service root (without `/api/0`).                                                   |
| `organization`   | the only organization the token sees                  | Organization slug.                                                                     |
| `project`        | all                                                   | Project (slug, name, id) used when a call names none.                                  |
| `environment`    | all                                                   | Environment used when a call names none.                                               |
| `query`          | `is:unresolved`                                       | The search a list starts from.                                                         |
| `sort`           | `date`                                                | `date`, `new`, `freq` or `user`.                                                       |
| `statsPeriod`    | the service's own                                     | How far back counts reach, such as `24h` or `14d`.                                     |
| `limit`          | 10 (1–25)                                             | Rows a list returns by default.                                                        |
| `panelFetch`     | 30 (5–100)                                            | Issues the panel fetches before grouping them by project.                              |
| `panelItems`     | 5 (1–10)                                              | Issues listed under each project.                                                      |
| `timeoutSeconds` | 30 (1–110)                                            | Seconds a request may take.                                                            |
| `framesShown`    | 8 (1–30)                                              | Frames listed, the newest first.                                                       |
| `inAppOnly`      | true                                                  | Prefer frames of your own code over library frames.                                    |
| `frameContext`   | 3 (0–10)                                              | Lines of code shown before and after the failing line.                                 |
| `localFiles`     | true                                                  | Read workspace files for the failing line (otherwise the event's own lines).           |
| `mapMinSegments` | 2 (1–8)                                               | Fewest trailing path segments that must match a workspace file.                        |
| `pathMap`        | none                                                  | `[{"from": "/app/", "to": ""}]`: prefixes rewritten before a path is looked for.       |
| `markGlyph`      | `>`                                                   | Drawn in front of the failing line (up to 4 characters).                               |
| `openButton`     | true                                                  | The button that opens a mapped frame in the editor.                                    |
| `clientButtons`  | insert, copy                                          | The client-run buttons on an opened issue: **Ask the agent to fix**, **Copy link**.    |
| `fixTemplate`    | see below                                             | The message **Ask the agent to fix** inserts.                                          |
| `levelTones`     | fatal/error danger, warning, info, debug neutral      | Chip colour of a level: `neutral`, `info`, `success`, `warning`, `danger`.             |
| `statusTones`    | unresolved warning, resolved success, ignored neutral | Chip colour of a status.                                                               |

`fixTemplate` default: `Fix this error from {project} ({id}, {count} events): {title}. It is raised at {frame}. Details: {link}`;
the placeholders are `{id}`, `{project}`, `{title}`, `{culprit}`, `{frame}`, `{count}`, `{level}` and `{link}`.
A long title is cut so the message fits a button.

## Impact

No static prompt text beyond the tool descriptions, no hooks, no timers while idle, no model calls of its own.
