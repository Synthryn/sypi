# GitLab

The plugin connects SyPi to
[GitLab](https://gitlab.com) (gitlab.com or your own server) through the REST API v4: merge requests, issues
and pipelines of a project, and comments and job retries that wait for your **Post**.

## Install

```sh
sypi --plugin install gitlab
```

Or open `/plugins` in a session, choose **GitLab**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface                    | What it does                                                                                                                                                                                                                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/gitlab` (`/gl`)          | A panel for the project of this checkout: tabs for merge requests, issues and pipelines, a state filter, one row per item. `/gitlab [mrs\|issues\|pipelines] [state] [group/name] [!12\|#7\|number]`, words in any order (`/gitlab !12`, `/gitlab issues closed`, `/gitlab pipelines failed`, `/gitlab pipelines 9001`). |
| `gitlab_read` (model)      | Read-only. A table of merge requests, issues or pipelines; or, given a number, one merge request (state, branches, diff stats, pipeline status, description, latest comments), one issue, or one pipeline with its jobs.                                                                                                 |
| `gitlab_mr_create` (model) | A merge request from a branch (default: the workspace's branch) into a target (default: the project's default branch), optionally a draft. Pushes the branch first when GitLab does not have it. **Waits for you**; the host asks for consent on every call.                                                             |
| `gitlab_comment` (model)   | A comment on a merge request or an issue. **Waits for you** (see below); the host also asks for consent on every call.                                                                                                                                                                                                   |

In the panel a merge request opens as a card: state, draft, pipeline and conflict badges, the branches, files
and lines changed, the description, the files with their added and removed lines, the latest comments, **Open in
browser**, a button to its pipeline and a **Comment** field (ctrl+enter, or the arrow beside it, stages the
comment). A pipeline opens with its jobs; a failed job has a **Retry** button. The panel is one column of
single-line rows with whole-row buttons, so it works at 45 columns on a phone; a client that draws no badges
shows them as plain words.

## Address kind

The model can read `@gitlab/<group>/<project>/merge_requests[/<n>]`, `.../issues[/<n>]` and
`.../pipelines[/<id>]` as text (leave the project out for this checkout's); a list takes
`?state=opened|closed|merged|all&limit=<n>`. A merge request's `.../merge_requests/<n>/diff` lists its changed
files with added and removed lines, `.../diff/all` is the whole unified diff and `.../diff/<i>` one file (1-based,
the number in that list; GitLab returns at most 99 files). A merge request or issue takes `?comments=0` to leave
its comments out. Bare `@gitlab` lists these views. It is a read-only tool (`address`) that uses the same
read destination as `gitlab_read`, asks for the same consent, and exists only while the package is
enabled.

## Connect it

1. In GitLab create a personal access token (_Preferences > Access tokens_): scope `read_api` to read, `api` to
   also comment and retry jobs. A project or group access token works the same.
2. In SyPi run the palette action **Connect an HTTP API**: the address `https://gitlab.com/api/v4` (your server:
   `https://<host>/api/v4`), a name (for example `gitlab`) and the token. Leave the scheme at `Bearer` (the
   default): GitLab accepts a personal access token as `Authorization: Bearer <token>`.

The setup creates one network destination per method at that address (this package uses `GET` and `POST`),
writes the package settings into the active profile and stores the token in SyPi's credential store. SyPi adds
the `Authorization` header to each request itself; the package never sees the token. Every request is also put to
you by the host (destination, revision and method), as for any network effect.

The project is the one named in the call, else the `origin` remote of this checkout when it is on the connected
GitLab (`git@host:group/sub/name.git` and `https://host/group/sub/name.git` both work, subgroups included), else
the `project` setting. Self-hosted GitLab served under a path (`https://host/gitlab/api/v4`) works for the API
but its remotes are not matched to a project: name the project or set `project`.

A project path goes into the route the way GitLab spells it, `/projects/group%2Fname`; the host accepts an encoded
slash inside a path segment of a folder destination (never a dot segment, a backslash or double encoding). A
numeric id works too.

## Changes are approved twice

`gitlab_comment` never sends on its own. It looks the merge request or issue up (so a wrong number fails before
anything is shown), then **stages** the comment: the panel shows `Approve: Comment on !12` with the project, the
item's title, the request, and the exact text, and the tool call waits for you. **Post** sends exactly that text;
**Discard** (or no answer before the call's deadline) sends nothing and tells the model so. A comment typed in the
panel and a **Retry** press stage the same card. A proposal no `POST` destination covers is refused before the card. A card that could not be shown is dropped: the call fails, and nothing can be sent from it later.

`gitlab_mr_create` stages the same way: the card names `source → target` and the request, and shows the title and
description exactly as sent (a draft gets the `Draft: ` title prefix). When the source branch is not on GitLab, the card
also lists `git push -u origin <branch>`, which runs in the workspace only on **Post** (argv only, no shell) and only when
the checkout's `origin` is the project; if the push fails, no merge request is created. A branch that already exists on
GitLab is not pushed, so unpushed commits on it are not sent.

A comment holds at most 8000 characters (and 15 000 bytes once JSON-encoded, the host's 16 KiB request cap). A
failed send reports "Not confirmed" and says when the request may nevertheless have been delivered (a lost
connection or a 5xx answer): check GitLab before retrying.

## Settings

Package settings (Settings → Plugins → Package settings). Every one has a default; the guided setup writes only
`destinations`.

| Setting          | Default                     | Meaning                                                                                              |
| ---------------- | --------------------------- | ---------------------------------------------------------------------------------------------------- |
| `destinations`   | (from the setup)            | The consented endpoints; the `GET` and `POST` ones must cover `baseUrl`.                             |
| `baseUrl`        | `https://gitlab.com/api/v4` | The REST API root.                                                                                   |
| `project`        | none                        | `group/name` (or the numeric id) used when a call names none and the checkout's origin is elsewhere. |
| `limit`          | 10 (1–30)                   | Rows a `gitlab_read` list returns by default.                                                        |
| `panelRows`      | 8 (1–20)                    | Rows the panel lists.                                                                                |
| `comments`       | 5 (0–20)                    | Comments an open merge request or issue shows (and `gitlab_read` returns); 0 none.                   |
| `textChars`      | 1500 (100–4000)             | Characters of a description or comment the panel shows.                                              |
| `timeoutSeconds` | 30 (1–110)                  | Seconds a request may take.                                                                          |

## Limits worth knowing

The host caps a response (32 KiB for `GET` with the guided setup, 16 KiB for `POST`; the setup's response cap
setting raises the `GET` cap to 48 KiB) and a published view (16 KiB, 128 nodes). GitLab's objects are large, so a
list of ten merge requests can reach the cap: the half-read last row is dropped and the result says it is partial.
Diff stats are counted from the files that arrived (the first 30, and only as much of their diffs as the cap
allowed), so a big change shows "partial" next to the line counts; the file count GitLab itself gives is exact.
The panel cuts its lists, comments and texts by half until the view fits. Retrying is for failed jobs only.
Merge, close, approve and creating issues are not part of this package.

## Impact

No static prompt text beyond the tool descriptions, no hooks, no model calls of its own.
