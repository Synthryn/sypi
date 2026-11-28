# Forgejo (optional)

`@sypi/forgejo` is separately installed; core neither imports nor bundles it. It connects SyPi to a
Forgejo (or Gitea-compatible) instance that you choose: pull requests with their diff and reviews,
issues, Actions runs and logs, the commit status of the checkout, and the writes around them, each
behind an approval card. It has no model calls, no static or conditional prompt text, no default host
and no timers: it reads when you or the agent ask, and when a run settles.

## What it adds

Read tools (no side effects):

| Tool                                        | Returns                                                           |
| ------------------------------------------- | ----------------------------------------------------------------- |
| `forgejo.repo.view`                         | description, default branch, counts                               |
| `forgejo.pr.list` / `forgejo.pr.view`       | table; one pull request (the branch's own without a number)       |
| `forgejo.pr.files` / `forgejo.pr.diff`      | changed files; the start of the unified diff (at most 32 KB)      |
| `forgejo.pr.comments`                       | reviews (verdict, summary) and inline comments with file and line |
| `forgejo.commit.status`                     | the combined checks of a commit (default: the checkout's HEAD)    |
| `forgejo.issue.list` / `forgejo.issue.view` | issues; one issue with a page of comments                         |
| `forgejo.run.list` / `forgejo.run.view`     | Actions runs; one run with jobs, steps and its first failed log   |
| `forgejo.run.logs`                          | the end of a job log (or filtered/step lines)                     |

`forgejo.pr.view`, `forgejo.issue.view` and `forgejo.run.view` also draw their card in the session panel.

Write tools stage the request and wait for you; they never send anything by themselves:

| Tool                                           | Sends                                                                                                                                                    |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `forgejo.pr.create`                            | a pull request from the current branch (or `head`) to the default branch                                                                                 |
| `forgejo.pr.comment` / `forgejo.issue.comment` | a comment (a pull request's conversation goes through the issue endpoint)                                                                                |
| `forgejo.pr.merge`                             | a merge; the preview names the method, the checks and the commit text; it pins the head commit that was shown, so a push in between makes Forgejo refuse |
| `forgejo.issue.create`                         | an issue; label names are looked up in the repository first                                                                                              |
| `forgejo.run.rerun`                            | a re-run of an Actions run (needs a Forgejo with the re-run endpoint)                                                                                    |

An approval is a card in the session panel with the target and the exact text. **Post** sends exactly
that request and the tool result tells the model `posted` (with the HTTP status); **Discard** and a
timeout (the call's deadline minus three seconds) send nothing (`discarded`, `expired`); a refused or
unconfirmed POST is `failed` and is not offered again.

## The `/forge` panel

`/forge [pulls|issues|runs|status] [open|closed|all] [owner/name] [number or link]`

- A list (pull requests, issues or Actions) with tabs, a state filter, paging and one button per item.
- A pull request: state, check and conflict chips, checks and files tables, one diff per file, the
  reviews with their inline comments, **Merge**. An issue: chips, body, comments. A run: chips, jobs
  table, the log of the first failed job (a button per job shows another), **Re-run**.
- **Merge** and **Re-run** stage the same approval card as the tools; nothing is sent until **Post**.
- A link to a pull request or issue on your Forgejo host works as the argument, and the context menu
  of a link offers **Show in Forgejo panel**.
- `/forge status` reads the checks of HEAD and shows them in the status line.

To keep the panel beside the conversation, name `forgejo` in the client setting _Plugins > Panels
docked in a sidebar_.

## The status segment

When a run settles, when `/forge` runs and on `/forge status`, the plugin reads the checks of the
commit HEAD points at (from `.git`, no git process) and shows them as a chip in the status line,
toned by state (`ci failing`, `ci passing`, `ci running`). It publishes again only when the text
changes, hides when there is nothing to report (no checks, no remote on this host, an error) and
never polls.

## Settings

Package settings (profile editor → Plugins → Review package settings), all optional except the
connection:

| Setting                                     | Default                    | Meaning                                                                |
| ------------------------------------------- | -------------------------- | ---------------------------------------------------------------------- |
| `baseUrl`, `read`, `writes`, `repository`   | set by the guided setup    | the connection (below)                                                 |
| `pageSize`                                  | 5                          | rows a list tool returns                                               |
| `panelRows`                                 | 8                          | rows the panel lists per page                                          |
| `reviewComments`                            | 5                          | inline review comments shown (0 hides the reviews)                     |
| `diffFiles` / `diffLines`                   | 3 / 40                     | files whose diff the card draws (0 none) / lines of each               |
| `logLines`                                  | 30                         | lines of a job log the run card draws, from the end                    |
| `mergeMethod`                               | `merge`                    | `merge`, `rebase`, `rebase-merge`, `squash`, `fast-forward-only`       |
| `deleteBranch`                              | `false`                    | whether a merge deletes the branch                                     |
| `status`                                    | `state`                    | `off`, `state` (`ci failing`) or `counts` (`ci 2 passing · 1 failing`) |
| `statusLabel`, `statusWords`, `statusTones` | `ci`, passing/failing/…, … | the word, the state words and the tone of each state                   |
| `statusOnSettle`                            | `true`                     | read the checks again when a run settles                               |
| `labels`                                    | Merge, Re-run, Refresh, …  | the words on the panel's buttons                                       |

## Connect

Install `sypi-forgejo-0.1.0.tgz` (see [managed installation](../../docs/plugin-installation.md)),
then run the palette action **Connect a Git API** and type the instance's API address
(`https://git.example.org/api/v1`; the instance address alone works too), the repository, the pull
request numbers you want to comment on and an access token. The guided setup creates the network
destinations (including, unless you turn it off in the form, one `POST` directory destination for the
repository's API prefix, which the form discloses), writes the package settings and stores the token for them. By hand, the settings look
like this:

```json
{
  "baseUrl": "https://git.example.org/api/v1",
  "repository": "acme/app",
  "read": {
    "destinationId": "forgejo-read",
    "destinationRevision": "<revision>"
  },
  "writes": [
    {
      "destinationId": "forgejo-repo",
      "destinationRevision": "<revision>",
      "url": "https://git.example.org/api/v1/repos/acme/app/",
      "urlPrefix": true
    }
  ]
}
```

- **Read**: method `GET`, URL prefix `<baseUrl>/` with `urlPrefix: true`.
- **Write**: method `POST`. The guided setup makes one destination per exact endpoint (pull requests,
  issues, and comments per listed number) and, when you give a repository, one at
  `<baseUrl>/repos/<owner>/<name>/` with a URL prefix, listed with `"urlPrefix": true` in `writes`,
  which covers merging, re-running and commenting on a number you did not list. Turn the form's
  directory toggle off (or the `forgeSetup.directoryWrites` setting) to keep only the exact endpoints. A write no destination covers is refused before
  any card is shown, and the message names the URL. Each write also needs destination consent from
  the host in addition to the Post button.

The package never sees the token and never sends an `Authorization` header: the host adds
`Authorization: token <value>` at send time. Set `returnCredentialedResponseBody: true` on a
credentialed read destination (the guided setup does) and `maxResponseBytes` high enough for API JSON
(for example `32768`). A response that is still cut off is read tolerantly: complete fields are kept,
a cut field is left empty and the result says `truncated: true`. Redirects are refused.

## Limits

- Forgejo's Actions API varies by version: the run list and jobs need a recent release, job logs and
  re-run may answer 404 on older ones (the plugin says so, it does not guess).
- Forgejo's pull request list has no head filter, so the branch's own pull request is found among
  the first 50 open ones.
- Diffs and logs are bounded by the destination's response cap; a panel frame stays under 56 KB.
- No cookies, no retries, no redirects; a POST whose delivery is uncertain is reported as such and
  never repeated.

Build as for the other packages: `pnpm install --force && rm -f pnpm-lock.yaml && pnpm run build &&
pnpm run pack` in this directory. The tests run the plugin against a fake Forgejo on loopback, with
response bodies written from the shapes in Forgejo's swagger; they do not establish compatibility
with a particular Forgejo release.
