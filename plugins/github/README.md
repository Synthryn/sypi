# GitHub

The plugin connects SyPi to
GitHub or a GitHub Enterprise server: issues, pull requests (with checks and review comments),
Actions runs and logs, code search and releases, with a pull request card in the session panel. It
has no model calls, no static or conditional prompt text.

## Install

```sh
sypi --plugin install github
```

Or open `/plugins` in a session, choose **GitHub**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

Read tools (no side effects; results are tables, key/value grids, a diff or command output, which
the session draws as cards):

| Tool                                          | Returns                                                           |
| --------------------------------------------- | ----------------------------------------------------------------- |
| `github.repo.view`                            | description, default branch, visibility, counts                   |
| `github.pr.list` / `github.pr.view`           | pull requests; one with branches, size, check summary, files      |
| `github.pr.files` / `github.pr.diff`          | changed files; the start of the unified diff (32 KB)              |
| `github.pr.checks` / `github.pr.comments`     | check runs and statuses; line-level review comments               |
| `github.issue.list` / `github.issue.view`     | issues (pull requests excluded, `query` searches); one + comments |
| `github.run.list` / `github.run.view`         | Actions runs; one run with its jobs and how far steps got         |
| `github.run.logs`                             | the end of a job log, optionally only lines containing `filter`   |
| `github.search.code`                          | code search in the repository (or `allRepositories`)              |
| `github.release.list` / `github.release.view` | releases; one with notes and assets (latest without a `tag`)      |

Tools that take a pull request `number` default to **the open pull request of the branch the checkout
is on** (read from `.git`, no git process).

Write tools (`github.issue.create`, `github.issue.comment`, `github.pr.comment`, `github.pr.create`,
`github.pr.review`, `github.pr.update`, `github.pr.merge`, `github.pr.checkout`) never send anything by themselves. They stage the request and show an **Approve**
card in the session panel with the target and the exact text, then wait (up to the call's deadline)
for the user. **Post** sends exactly that request and the tool result tells the model `posted` (with
the HTTP status and the new object's URL); **Discard** and a timeout send nothing (`discarded`,
`expired`); a refused or unconfirmed request is `failed`. `github.pr.review` takes a verdict
(`COMMENT`, `APPROVE`, `REQUEST_CHANGES`), a summary and line comments on the new side of the diff.

`github.pr.update` changes a pull request's `title`, `body`, `base` and `state` (`open` or `closed`) in one `PATCH`,
and can add `reviewers` (review requests) and `labels`; the card lists every request and **Post** sends them in
that order, stopping at the first failure and saying what already went through. Draft state is not offered: the REST API cannot change it.
`github.pr.merge` merges a pull request (`method`: `merge`, `squash` or `rebase`, default `merge`; optional `commitTitle` and
`commitMessage`) with one `PUT …/pulls/N/merge` after you press **Post**. Through destinations it needs a `PUT` destination for exactly that URL.
`github.pr.checkout` runs `git fetch origin +refs/pull/N/head:refs/sypi/pr-N-fetched`, creates `pr-N` there or moves it
only when no local commit or change is lost (it follows a force-pushed pull request), and runs `git checkout pr-N` in the
workspace (argv only, no shell; the program is `gitCommand`) after the user presses **Run**. The checkout's `origin` must be the
repository, a failed fetch stops before the checkout, and nothing is ever pushed.

Slash commands: `/pr [owner/name] [number]` (the card of the current branch's pull request, or the
named one; the open pull requests when the branch has none) and `/runs [owner/name] [run id]`. `/green [owner/name] [number]` (hidden by default; remove `green` from `pluginViews.hiddenCommands` to show it) reads the checks of the branch's pull request: when all pass it says CI is green, while some run it asks you to run it again, and on failure it shows a button that puts a fix-and-recheck instruction naming the failing checks in the message box for the agent to loop on (it uses `github.pr.checks`; nothing is posted or pushed by the plugin). The
card shows the title, a state chip (`● Open`, `◆ Merged`, `✕ Closed`, `◌ Draft`), author,
`head → base`, size, mergeability, check results (`✓ ✗ … !`), the first review comments and the changed
files. Plugin views offer text, groups and buttons only, so cards use those with Unicode status icons.

The repository is `repository` (`owner/name`) in a call, else the package setting, else the
workspace `origin` remote when it is on the configured host.

## Address kind

The model can read `@github/<owner>/<repo>/issues[/<n>]`, `@github/<owner>/<repo>/pulls[/<n>]` and a
pull request's diff as text:

- `.../pulls/<n>/diff` lists the changed files with their added and removed lines; `.../diff/all` is the
  whole unified diff; `.../diff/<i>` is one file (1-based, the number in that list).
- A list takes `?state=open|closed|all&limit=<n>&author=<user>&label=<name>`. A pull request list narrowed by
  author or label comes from GitHub's search, which does not report branches.
- A single issue or pull request takes `?comments=0` to leave its comments out.
- Bare `@github` and `@github/<owner>/<repo>` list these views. The owner and repository may be left out
  (`@github/pulls/7`) when the package setting or this checkout's `origin` names one.

It is a read-only tool (`address`) that uses the same `gh` login or read destination as the other
reads, asks for the same consent, and exists only while the package is enabled.

## Two ways to reach GitHub

1. **The GitHub CLI** (preferred when it is signed in). The package runs `gh api` itself with fixed
   arguments (never a shell; a POST body goes in on stdin) and uses the login you already have
   (`gh auth login`), so there is no token to store. Plugin processes get no inherited
   environment, so `gh` is found on `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/snap/bin`
   (override with `ghCommand`) and is started with your real `HOME`; a login kept only in a desktop
   keyring or in `GH_TOKEN` (neither is visible to plugin processes) is not seen; on Linux,
   `gh auth login --insecure-storage` keeps the login where the plugin can read it. `gh` talks to
   GitHub directly: those requests do **not** go through SyPi's network destinations. Job logs need
   this way.
2. **A stored token** over network destinations. Run the palette action **Connect a Git API** and
   give the API root (`https://api.github.com`, or `https://ghe.example.com/api/v3`), a repository,
   the pull request or issue numbers you want to comment on or review, and a token. It creates one
   consented `GET` destination for the API root and one exact-URL `POST` destination per write
   endpoint (this package takes exact URLs only, so the setup adds no directory destination), stores the token under a credential reference (the host adds `Authorization: token …`; the
   package never sees or sends one), and writes the package settings. Nothing but the host you name is
   reachable, and each network request is consented per destination.

`auth` chooses: `auto` (default) uses `gh` when it is installed and signed in for the host, otherwise
the token destinations; `gh` and `token` force one.

## Settings

Package settings (Settings → **Plugins** → **Package settings** → **GitHub settings**; the guided setup writes
`baseUrl`, `repository`, `read` and `writes` for you). Every key is optional:

| Key                   | Default      | Meaning                                                                                                                                                            |
| --------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `auth`                | `auto`       | `auto`, `gh` or `token`                                                                                                                                            |
| `host`                | `github.com` | host `gh` talks to; derived from `baseUrl` (`api.` dropped) when that is set                                                                                       |
| `ghCommand`           | `gh`         | program run as the GitHub CLI (no spaces)                                                                                                                          |
| `gitCommand`          | `git`        | program run as git for `github.pr.checkout` (no spaces)                                                                                                            |
| `repository`          | none         | default `owner/name` when a call names none                                                                                                                        |
| `pageSize`            | `10`         | rows a list returns without `limit` (1 to 30)                                                                                                                      |
| `panelComments`       | `5`          | review comments the pull request card lists (0 to 20; 0 skips the request)                                                                                         |
| `timeoutSeconds`      | `30`         | longest a `gh` call may run (5 to 300)                                                                                                                             |
| `logBytes`            | `2097152`    | most bytes of a job log read before it is cut (65536 to 16777216)                                                                                                  |
| `cacheEnabled`        | `true`       | answer repeated reads from memory; any write clears the cache                                                                                                      |
| `cacheSoftTtlSeconds` | `300`        | a cached read is answered as is this long, then answered while it refreshes (0 to 86400)                                                                           |
| `cacheHardTtlSeconds` | `604800`     | past this a cached read is fetched again first (0 to 2592000)                                                                                                      |
| `baseUrl`             | none         | API root for the token way, no trailing slash                                                                                                                      |
| `read`                | none         | `{destinationId, destinationRevision}` of the `GET` destination (prefix `<baseUrl>/`)                                                                              |
| `writes`              | `[]`         | exact-URL destinations: `{destinationId, destinationRevision, url, method}`; `method` is `POST` (default) or `PATCH`, and a destination allows only its own method |

An unknown key is refused rather than ignored. A write whose URL has no destination is refused before
any card is shown, naming the exact URL to add (for example `…/repos/acme/app/issues/7/comments`,
`…/pulls`, `…/issues`, `…/pulls/7/reviews`). `github.pr.update` over destinations needs a `PATCH` destination for
`…/pulls/7`, plus `POST` ones for `…/pulls/7/requested_reviewers` and `…/issues/7/labels` when those are used.

## Limits

- Response bodies: the destination's `maxResponseBytes` (the guided setup sets 32768) or, for `gh`,
  256 KB (2 MB for logs). A cut list keeps its complete entries and drops the one cut mid-way; the
  result says `truncated: true`.
- Job logs are served by a redirect that destinations refuse, so they work only through `gh`.
- No cookies, no retries; a POST whose delivery is uncertain is reported as such and not repeated.
- Code search needs a login (GitHub refuses it anonymously). Anonymous reads of public repositories
  work through a token-less destination, with GitHub's low rate limit.

Compatibility with every GitHub Enterprise release is not guaranteed. Tests run from the repository root with `pnpm test --files plugins/github/test/<file>.test.ts`; see CONTRIBUTING.md.
