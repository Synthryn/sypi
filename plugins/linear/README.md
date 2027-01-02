# Linear

The plugin connects SyPi to
[Linear](https://linear.app) through its public GraphQL API (`https://api.linear.app/graphql`): search and
list issues with server-side filters, read one with its comments, create, update and comment (each held for
your **Post**), see **your issues grouped by state** in a panel and link one to the session you are working
in.

## Install

```sh
sypi --plugin install linear
```

Or open `/plugins` in a session, choose **Linear**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface               | What it does                                                                                                                                                                                       |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/linear`             | A panel with **your open issues grouped by state**; each has **Open** and **Link** buttons. `/linear ENG-12` opens one; `/linear link ENG-12` and `/linear unlink` manage the link.                |
| Read tools (model)    | `linear.team.list`, `linear.state.list`, `linear.cycle.list`, `linear.project.list`, `linear.issue.list` (filters), `linear.issue.search`, `linear.issue.view` (with comments). Results are cards. |
| Write tools (model)   | `linear.issue.create`, `linear.issue.update`, `linear.issue.comment`. **Each waits for you** (see below).                                                                                          |
| `linear.link` (model) | Link an issue to the session, or unlink it. Changes nothing in Linear.                                                                                                                             |
| Status line           | The linked issue (`ENG-12 · In Progress`) as a chip coloured by its state type, while the session that sent the last message is linked.                                                            |
| Request hooks         | Note the linked issue to the model on each request (one line); show the status segment of the session that spoke.                                                                                  |
| Panel buttons         | **Insert in message** (the identifier) and **Copy link** on an opened issue, run by the client (client settings _Plugins > Buttons that fill the message_).                                        |

## Connect it

Create a personal API key in Linear (Settings → Account → Security & access → Personal API keys). Then run
the palette action **Connect an HTTP API**: the address `https://api.linear.app`, a name (for example
`linear`) and the key as the token. Press the scheme button until it reads `plain`: Linear takes a
personal API key bare in the `Authorization` header, so a `Bearer` or `token` prefix is refused as
unauthenticated (set _Destinations > HTTP API setup > Token scheme_ to `plain` to start there). The setup creates one network destination per
method at that address, writes the package settings into the active profile and stores the key in SyPi's
credential store. SyPi adds the key to the request itself; the package never sees it, and the key is not
a package secret because the host does not let a package set an `Authorization` header.

Every GraphQL document, queries included, is a `POST` to the endpoint, so only the `POST` destination
is used. Every request is also put to you by the host (destination, revision and method), as for any
network effect. Another workspace or a self-hosted gateway means another address and the `endpoint`
setting.

## Changes are approved twice

A write tool never sends on its own. It looks up the ids it needs (team, state, labels, assignee, project,
the issue), then **stages** the change: the panel shows `Approve: <action>` with the target and a preview
(`State: In Progress → Done`; a changed description is drawn as a diff), and the tool call waits for you.
**Post** sends exactly the previewed mutation; **Discard** (or no answer before the call's deadline) sends
nothing and tells the model so. Each write tool also asks the host for consent on every call. The panel's
own **→ State** buttons on an opened issue stage the same card. A card that could not be shown is dropped: the call fails, and nothing can be sent from it later.

A proposal no destination covers is refused before anything is shown. A failure after Post is reported as
"Not confirmed" (the change may have been applied: check Linear before retrying). A description change
is refused when the host cut the current description at its size cap, because the diff would be wrong.

## Tools

Issues are named by their identifier (`ENG-12`), teams by key or name, states by name or type, people by
`me`, display name or email, labels and projects by name. A wrong name is refused with the names that exist.

| Tool                   | Input                                                                                                                                              |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `linear.team.list`     | `limit`                                                                                                                                            |
| `linear.state.list`    | `team`                                                                                                                                             |
| `linear.cycle.list`    | `team`, `view` (`all`, `current`, `upcoming`, `completed`)                                                                                         |
| `linear.project.list`  | `team`                                                                                                                                             |
| `linear.issue.list`    | `team`, `state` (name or type), `assignee` (`me`, `none`, name, email), `label`, `cycle` (name, number, `current`), `project`, `priority`, `limit` |
| `linear.issue.search`  | `query` (full text) and the same filters                                                                                                           |
| `linear.issue.view`    | `identifier`                                                                                                                                       |
| `linear.issue.create`  | `team`, `title`, `description` (Markdown), `state`, `priority`, `assignee`, `labels`, `project`                                                    |
| `linear.issue.update`  | `identifier` and any of the create fields (`labels` replaces the list, `assignee: "none"` unassigns)                                               |
| `linear.issue.comment` | `identifier`, `body` (Markdown)                                                                                                                    |
| `linear.link`          | `identifier`, or `unlink: true`                                                                                                                    |

Filters run on Linear's side, so a list is exact however many issues the workspace has. A response the host
cut at its size cap keeps the rows that arrived whole and says it is truncated.

Session links are kept in `links.json` in the package's data folder. An unreadable links file is renamed to
`links.json.corrupt-<time>` and a new one is started.

## Settings

Package settings (Settings > Plugins tab > Package settings > Linear settings). Every one has a default; the guided setup writes
only `destinations`.

| Setting            | Default                             | Meaning                                                                         |
| ------------------ | ----------------------------------- | ------------------------------------------------------------------------------- |
| `destinations`     | (from the setup)                    | The consented endpoints; a `POST` one must cover `endpoint`.                    |
| `endpoint`         | `https://api.linear.app/graphql`    | The GraphQL endpoint.                                                           |
| `team`             | none                                | Team key used when a call names none.                                           |
| `limit`            | 10 (1–20)                           | Rows a list returns by default.                                                 |
| `panelFetch`       | 50 (10–100)                         | Issues the panel fetches before grouping them.                                  |
| `panelItems`       | 5 (1–10)                            | Issues listed under each state in the panel.                                    |
| `commentsShown`    | 5 (0–10)                            | Comments an issue view returns.                                                 |
| `descriptionChars` | 1500 (100–4000)                     | Characters of a description kept.                                               |
| `timeoutSeconds`   | 30 (1–110)                          | Seconds a request may take.                                                     |
| `openTypes`        | started, unstarted, backlog, triage | State types that count as open in the panel, in the order listed.               |
| `linkInPrompt`     | true                                | Note the linked issue to the model on each request.                             |
| `statusSegment`    | true                                | Show the linked issue in the status line.                                       |
| `tones`            | true                                | Colour the status line and the panel's chips by state type.                     |
| `segmentFormat`    | `{identifier} · {state}`            | Status line text; `{identifier}`, `{state}`, `{title}`.                         |
| `stateTones`       | see below                           | Chip colour of a state type: `neutral`, `info`, `success`, `warning`, `danger`. |
| `clientButtons`    | insert, copy                        | The client-run buttons on an opened issue.                                      |

Default tones: triage `warning`, backlog `neutral`, unstarted `info`, started `warning`, completed
`success`, canceled `danger`.

## Impact

No static prompt text beyond the tool descriptions. With an issue linked, one line (at most 400
characters) is added to each model request. No model calls of its own.
