# Plane (optional)

`@sypi/plane` is separately installed; core neither imports nor bundles it. It connects SyPi to a
[Plane](https://plane.so) workspace (Plane Cloud or self-hosted) through Plane's public REST API
(`/api/v1/workspaces/{slug}/...`): read your work items, move them, comment on them and link one to the
session you are working in.

## What it adds

| Surface              | What it does                                                                                                                                                                               |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/plane`             | A panel with **your open work items grouped by state**; each has **Open** and **Link** buttons. `/plane PROJ-12` opens one; `/plane link PROJ-12` and `/plane unlink` manage the link.     |
| Read tools (model)   | `plane.project.list`, `plane.state.list`, `plane.cycle.list`, `plane.module.list`, `plane.item.list` (filters), `plane.item.search`, `plane.item.view` (with comments). Results are cards. |
| Write tools (model)  | `plane.item.create`, `plane.item.update`, `plane.item.comment`, `plane.state.create`, `plane.state.update`. **Each waits for you** (see below).                                            |
| `plane.link` (model) | Link an item to the session, or unlink it. Changes nothing in Plane.                                                                                                                       |
| Status line          | The linked item (`WEB-12 · In Progress`) while the session that sent the last message is linked.                                                                                           |
| Request hooks        | Note the linked item to the model on each request (one line); show the status segment of the session that spoke.                                                                           |

## Connect it

Palette action **Connect a work tracker**: the server address, the workspace slug (from your Plane
address, `https://app.plane.so/<slug>/`) and an API key (Plane: profile settings → Personal Access
Tokens). The setup creates the network destinations, writes the package settings into the active
profile and stores the key. SyPi keeps the key and sends it only as the `X-API-Key` header to the
destinations that name it; the package never sees it.

The destinations are the whole of what the package may reach:

| Destination     | Method | URL prefix                           |
| --------------- | ------ | ------------------------------------ |
| `tracker-read`  | GET    | `<server>/api/v1/`                   |
| `tracker-post`  | POST   | `<server>/api/v1/workspaces/<slug>/` |
| `tracker-patch` | PATCH  | `<server>/api/v1/workspaces/<slug>/` |

Every request is also put to you by the host (destination, revision and method), as for any
network effect. Changing the server or workspace means running the setup again.

## Changes are approved twice

A write tool never sends on its own. It looks up the ids it needs (project, state, labels, members, the
item), then **stages** the change: the panel shows `Approve: <action>` with the target and a preview
(`State: In Progress → Done`), and the tool call waits for you. **Post** sends exactly the previewed
request; **Discard** (or no answer before the call's deadline) sends nothing and tells the model so.
Each write tool also asks the host for consent on every call. The panel's own **→ State** buttons on an
opened item stage the same card.

A proposal that no write destination covers is refused before anything is shown. A server error after
Post is reported as "Not confirmed" (the change may have been applied: check Plane before retrying).

## Tools

Items are named by their Plane identifier (`WEB-12`), projects by identifier, name or id, states and
labels by name, people by `me`, display name or email. A wrong name is refused with the names that exist.

| Tool                 | Input                                                                                                                       |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `plane.project.list` | `limit`                                                                                                                     |
| `plane.state.list`   | `project`                                                                                                                   |
| `plane.cycle.list`   | `project`, `view` (`all`, `current`, `upcoming`, `completed`, `draft`)                                                      |
| `plane.module.list`  | `project`                                                                                                                   |
| `plane.item.list`    | `project`, `state` (name or group), `assignee`, `label`, `cycle`, `module`, `priority`, `limit`; filters apply together     |
| `plane.item.search`  | `query` (words in the title, workspace-wide or in `project`), `limit`                                                       |
| `plane.item.view`    | `identifier`: fields, description, newest comments                                                                          |
| `plane.item.create`  | `project`, `title`, `description`, `state`, `priority`, `assignees`, `labels`                                               |
| `plane.item.update`  | `identifier`, and any of `title`, `description`, `state`, `priority`, `assignees`, `labels` (the last two replace the list) |
| `plane.item.comment` | `identifier`, `body`                                                                                                        |
| `plane.state.create` | `project`, `name`, `group`, `color`, `description`                                                                          |
| `plane.state.update` | `project`, `state`, and any of `name`, `group`, `color`, `description`                                                      |
| `plane.link`         | `identifier`, or `unlink: true`                                                                                             |

Plane's list endpoint has no server-side filters, so `plane.item.list` pages through a project's items
(newest changes first) and filters them here: it scans at most `scanPages` pages of `perPage` items per
project and says when more were left unscanned. A cycle or module filter needs one project. Plane limits
a key to 60 requests a minute; the panel scan costs a few requests per project.

## Linking an item to the session

`/plane link PROJ-12`, the panel's **Link** button or the `plane.link` tool bind the session to an item
(kept in the package's data folder, per session). While linked, each model request carries one line
naming the item, its state and title, and the status line shows it. `/plane unlink` removes both. The
status line is the package's own contribution, so it shows one item at a time: the one for the session
that sent the last message.

## Package settings

Profile editor, **Plugins**, **Review package settings**, as a JSON value for package `plane` with origin
`local:sypi-plane`. The guided setup writes the first four; the rest are optional.

| Name               | Default                       | Meaning                                                                        |
| ------------------ | ----------------------------- | ------------------------------------------------------------------------------ |
| `baseUrl`          | (setup)                       | the server, `http(s)://host` without a path                                    |
| `workspace`        | (setup)                       | the workspace slug                                                             |
| `read`             | (setup)                       | the GET destination `{destinationId, destinationRevision}`                     |
| `writes`           | (setup)                       | `[{destinationId, destinationRevision, url, method}]` for POST and PATCH       |
| `project`          | `""`                          | project (identifier or name) used when a call names none; empty: every project |
| `limit`            | 10                            | rows a list returns when the call gives no limit, 1-20                         |
| `perPage`          | 50                            | work items fetched per page while filtering, 10-100                            |
| `scanPages`        | 2                             | pages scanned per project while filtering, 1-5                                 |
| `openGroups`       | `started, unstarted, backlog` | state groups the panel counts as open, in the order it lists them              |
| `panelProjects`    | 6                             | projects the panel and an all-projects list scan, 1-20                         |
| `panelItems`       | 5                             | items listed under each state in the panel, 1-10                               |
| `commentsShown`    | 5                             | comments an item view returns, 0-10                                            |
| `descriptionChars` | 1500                          | characters of a description kept, 100-4000                                     |
| `linkInPrompt`     | `true`                        | note the linked item to the model on each request                              |
| `statusSegment`    | `true`                        | show the linked item in the status line                                        |
| `segmentFormat`    | `{identifier} · {state}`      | status line text; `{identifier}`, `{state}`, `{title}`                         |
| `stateColors`      | per group                     | colour a new state gets when none is named, by group (`#RRGGBB`)               |

## Limits

- Targets Plane's v1 API. Fixtures in the tests follow the shapes its reference documents; no live
  server was available when this was written, so a self-hosted version that differs may need a fix.
- Work item descriptions are plain text going in (paragraphs and line breaks become HTML) and plain text
  coming out; rich formatting, attachments, relations and custom fields are not handled.
- Responses are capped by the destination (32 KiB from the guided setup); a cut-off list keeps what
  arrived whole and says so.
- Deleting items or states is not offered.
