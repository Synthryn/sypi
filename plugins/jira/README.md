# Jira

The plugin connects SyPi to Jira through the REST
API: **Jira Cloud** (`*.atlassian.net`, REST v3) and **Jira Data Center / Server** (REST v2). Read your issues, search
by JQL, move them through their workflow, comment, create issues and link one to the session you are working in.

## Install

```sh
sypi --plugin install jira
```

Or open `/plugins` in a session, choose **Jira**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface                                                                                      | What it does                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/jira` (`/ji`, `/issues-jira`)                                                              | A panel with **your open issues grouped by status**; each has **Open** and **Link** buttons, and there is a button per saved query. An opened issue shows its fields, description (markdown), newest comments and one **→ Status** button per available transition. |
| `/jira jql <query>`                                                                          | Runs any JQL and shows the result in the panel. `/jira search <words>` searches text, `/jira preset <name>` runs a saved query, `/jira refresh` repeats the last one.                                                                                               |
| `/jira ENG-12`                                                                               | Opens one issue.                                                                                                                                                                                                                                                    |
| `/jira comment ENG-12 <text>`, `/jira move ENG-12 <status>`, `/jira create [ENG:] <summary>` | Stage a change for your approval (see below).                                                                                                                                                                                                                       |
| `/jira link ENG-12`, `/jira unlink`                                                          | Link an issue to the session, or drop the link.                                                                                                                                                                                                                     |
| Read tools (model)                                                                           | `jira_search` (JQL, preset, words), `jira_get` (fields, description as markdown, comments). Results are cards.                                                                                                                                                      |
| Write tools (model)                                                                          | `jira_comment`, `jira_transition`, `jira_create`. **Each waits for you** (see below).                                                                                                                                                                               |
| `jira_link` (model)                                                                          | Link an issue to the session, or unlink it; returns a git branch name for it (`eng-12-fix-the-header`). Changes nothing in Jira.                                                                                                                                    |
| Status line                                                                                  | The linked issue (`ENG-12 · In Progress`), coloured by its status category, while the session that sent the last message is linked.                                                                                                                                 |
| Request hooks                                                                                | Note the linked issue to the model on each request (one line); show the status segment of the session that spoke.                                                                                                                                                   |

## Connect it

Palette action **Connect an HTTP API** with your site address (`https://your-site.atlassian.net`, or your Data Center
address including its context path, such as `https://jira.example.org/jira`) and the token. SyPi keeps the token and
sends it only in the `Authorization` header of requests to the destinations the setup creates; the package never sees it.

| Jira                 | Scheme   | What to enter                                                                                                                                               |
| -------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Data Center / Server | `Bearer` | a **personal access token** (profile → Personal Access Tokens)                                                                                              |
| Cloud                | `basic`  | your **email** and an **API token** (id.atlassian.com → Security → API tokens), typed in the setup's two fields; the host sends `Basic base64(email:token)` |

The setup writes one destination per method at the address; the package uses GET (reads) and POST (comment,
transition, create). Every request is also put to you by the host (destination, revision and method), as for any
network effect. The flavor is taken from the address (`*.atlassian.net` is Cloud, anything else Data Center); set
`flavor` to override it.

## Changes are approved twice

A write tool never sends on its own. It looks up what it needs (the issue, the available transitions), then **stages**
the change: the panel shows `Approve: <action>` with the target and a preview (`Status: In Progress → Done`), and the
tool call waits for you. **Post** sends exactly the previewed request; **Discard** (or no answer before the call's
deadline) sends nothing and tells the model so. Each write tool also asks the host for consent on every call. The
panel's own **→ Status** buttons and the `/jira comment|move|create` forms stage the same card. A card that could not be shown is dropped: the call fails, and nothing can be sent from it later.

A proposal that no POST destination covers is refused before anything is shown. A server error after Post is reported
as "Not confirmed" (a 5xx may still have applied the change: check Jira before retrying).

## Tools

Issues are named by key (`ENG-12`).

| Tool              | Input                                                                                                                                                     |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `jira_search`     | one of `jql`, `preset` (a name from `jqlPresets`) or `text` (words; limited to the default project when one is set); `limit`. With none: your open issues |
| `jira_get`        | `key`: fields, description as markdown, newest comments                                                                                                   |
| `jira_comment`    | `key`, `body` (markdown)                                                                                                                                  |
| `jira_transition` | `key`, `transition` (a transition name or id, or the name of the status it leads to; a wrong one is refused with the available ones)                      |
| `jira_create`     | `project` (default `project` setting), `summary`, `description`, `type` (default `issueType`), `priority`, `labels`                                       |
| `jira_link`       | `key`, or `unlink: true`                                                                                                                                  |

## Linking an issue to the session (and a branch)

`/jira link ENG-12`, the panel's **Link** button or the `jira_link` tool bind the session to an issue (kept in the
package's data folder, per session). While linked, each model request carries one line naming the issue, its status and
summary, and the status line shows it. `/jira unlink` removes both. The link answer includes a branch name made from
the key and the summary (`eng-12-fix-the-header`), the convention Jira's own development panel recognises, so a branch
created with it shows up on the issue. The package cannot see the working tree, so it suggests the name; it does not
run git.

An unreadable links file is renamed to `links.json.corrupt-<time>` and a new one is started.

## Package settings

Profile editor, **Settings → Plugins → Package settings**, as a JSON value for package `jira` with origin
`local:sypi-jira`. The guided setup writes `destinations`; the rest are optional.

| Name               | Default                                             | Meaning                                                                         |
| ------------------ | --------------------------------------------------- | ------------------------------------------------------------------------------- |
| `destinations`     | (setup)                                             | `[{destinationId, destinationRevision, method, url}]`                           |
| `site`             | the setup's address                                 | the site root, `https://host[/context]`, no query                               |
| `flavor`           | `auto`                                              | `auto`, `cloud` (REST v3) or `datacenter` (REST v2)                             |
| `project`          | `""`                                                | project key used when a call names none; empty: every project                   |
| `issueType`        | `Task`                                              | issue type a created issue gets when none is named                              |
| `jqlPresets`       | `{}`                                                | `{ "Name": "JQL" }`, up to 12: a panel button each and the `preset` of a search |
| `limit`            | 10                                                  | rows a search returns when the call gives no limit, 1-20                        |
| `panelFetch`       | 50                                                  | issues the panel fetches before grouping them by status, 10-100                 |
| `panelItems`       | 5                                                   | issues listed under each status in the panel, 1-10                              |
| `commentsShown`    | 5                                                   | comments an issue view returns, 0-10                                            |
| `descriptionChars` | 1500                                                | characters of a description kept, 100-4000                                      |
| `timeoutSeconds`   | 30                                                  | seconds a request may take, 1-110                                               |
| `linkInPrompt`     | `true`                                              | note the linked issue to the model on each request                              |
| `statusSegment`    | `true`                                              | show the linked issue in the status line                                        |
| `segmentFormat`    | `{identifier} · {state}`                            | status line text; `{identifier}`, `{state}`, `{title}`                          |
| `tones`            | `true`                                              | colour the status line and panel chips by status category                       |
| `stateTones`       | new `info`, indeterminate `warning`, done `success` | tone per status category (`neutral`, `info`, `success`, `warning`, `danger`)    |
| `clientButtons`    | `["insert", "copy"]`                                | the panel buttons that fill the message with the key or copy the link           |

## Limits

- A Jira Data Center version whose REST responses differ from Jira's documented shapes may not work.
- Cloud descriptions and comments are Atlassian documents: they are shown as markdown (headings, emphasis, links, lists,
  code, quotes, tables, mentions; media as `[attachment]`) and written as documents from markdown paragraphs, headings,
  bullet and numbered lists, code blocks, bold, inline code and links. Data Center text is wiki markup: shown as markdown
  (headings, emphasis, code, links, lists), and **sent as you wrote it**, so write wiki markup there.
- Cloud search uses `/rest/api/3/search/jql`, which pages by token and reports no total; the panel and `jira_search` say
  "more than shown" when Jira says the page was not the last.
- Assignees, editing fields, attachments, worklogs, sprints and custom fields are not handled; deleting is not offered.
- Responses are capped by the destination (the guided setup's cap); a cut-off list keeps what arrived whole and says so.
