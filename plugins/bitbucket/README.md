# Bitbucket (optional)

`@sypi/bitbucket` is separately installed; core neither imports nor bundles it. It connects SyPi to
[Bitbucket Cloud](https://bitbucket.org) through the REST API 2.0: repositories, pull requests, pipelines, and
approvals, comments, merges and pipeline reruns that each wait for your **Send**.

## What it adds

| Surface                    | What it does                                                                                                                                                                                                                                                                                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/bitbucket` (`/bb`)       | A panel for the repository of this checkout: tabs for repositories, pull requests and pipelines, an open / merged / declined filter, one row per item. `/bitbucket [repos\|prs\|pipelines] [open\|merged\|declined] [workspace/repo] [#12\|number]`, words in any order (`/bitbucket #12`, `/bitbucket prs merged`, `/bitbucket pipelines 31`). |
| `bitbucket_read` (model)   | Read-only. A table of repositories (of a workspace), pull requests or pipelines, paged through `next`; or, given a number, one pull request (state, branches, reviewers and approvals, build status, diffstat, description, latest comments) or one pipeline with its steps.                                                                    |
| `bitbucket_update` (model) | `approve`, `unapprove`, `comment`, `merge` (optional `strategy`, `close_source_branch`) on a pull request, or `rerun_pipeline`. **Waits for you** (see below); the host also asks for consent on every call.                                                                                                                                    |

A pull request row shows its author, the date, the build state (`✓ build success`, `✗ build failed`) and
`approved/reviewers`, with the reviewers' names underneath (`✓` approved, `±` asked for changes). Opening it shows
the same as badges, the branches, files and lines changed, the description, each build, the files with their
added and removed lines, the latest comments and the buttons **Approve**, **Unapprove**, **Merge**, **Open** (in
the browser) and a **Comment** field (ctrl+enter, or the arrow beside it, stages the comment). A pipeline opens
with its steps and a **Rerun** button. **Next page** follows Bitbucket's `next` link; **Refresh** returns to the
first page. The panel is one column of single-line rows with whole-row buttons, so it works at 45 columns on a
phone; a client that draws no badges shows them as plain words.

## Connect it

1. In Bitbucket create credentials: an **app password** (Personal settings > App passwords) or an API token, with
   _Repositories: Read_, _Pull requests: Read and Write_ and _Pipelines: Read and Write_ (read-only access needs
   only the read ones).
2. In SyPi run the palette action **Connect an HTTP API**: the address `https://api.bitbucket.org/2.0`, a name
   (for example `bitbucket`), switch the scheme to **basic**, then your Bitbucket **username** and the **password
   or token** (typed separately; the host joins them as `username:secret` and sends Basic authentication).

The setup creates one network destination per method at that address (this package uses `GET`, `POST` and
`DELETE`), writes the package settings into the active profile and stores the credential in SyPi's credential
store. The package never sees the secret (the host does not let a package set `Authorization`). Every request is
also put to you by the host, as for any network effect.

The repository is the one named in the call, else the `origin` remote of this checkout when it is on Bitbucket
(`git@bitbucket.org:workspace/repo.git` and `https://bitbucket.org/workspace/repo.git` both work), else the `repo`
setting. Repositories are listed for the workspace of that repository, else the `workspace` setting.

## Changes are approved twice

`bitbucket_update` never sends on its own. It looks the pull request up (so a wrong number, or a pull request that
is no longer open, fails before anything is shown), then **stages** the change: the panel shows
`Confirm: Comment on #12` with the repository and the pull request's title, the **exact request** (`POST` and the
whole URL) and the exact text or JSON body, and the tool call waits for you. **Send** sends exactly that;
**Discard** (or no answer before the call's deadline) sends nothing and tells the model so. The buttons in the
panel (Approve, Unapprove, Merge, Rerun, the comment field) stage the same card, and each needs **Send**.

| Change         | Request                                                                                                          |
| -------------- | ---------------------------------------------------------------------------------------------------------------- |
| approve        | `POST /repositories/{workspace}/{repo}/pullrequests/{id}/approve`, no body                                       |
| unapprove      | `DELETE` of the same route, no body                                                                              |
| comment        | `POST …/pullrequests/{id}/comments`, `{"content":{"raw":"<text>"}}`                                              |
| merge          | `POST …/pullrequests/{id}/merge`, no body (the repository's strategy) or `merge_strategy`, `close_source_branch` |
| rerun pipeline | `POST /repositories/{workspace}/{repo}/pipelines/` with the pipeline's branch or tag and commit                  |

A proposal no destination of its method covers is refused before the card. A comment holds at most 8000
characters (and 15 000 bytes once JSON-encoded, the host's 16 KiB request cap). A failed send reports "Not
confirmed" and says when the request may nevertheless have been delivered (a lost connection or a 5xx answer):
check Bitbucket before retrying.

## Settings

Package settings (Plugins → Review package settings). Every one has a default; the guided setup writes only
`destinations`.

| Setting          | Default                         | Meaning                                                                              |
| ---------------- | ------------------------------- | ------------------------------------------------------------------------------------ |
| `destinations`   | (from the setup)                | The consented endpoints; the `GET`, `POST` and `DELETE` ones must cover `baseUrl`.   |
| `baseUrl`        | `https://api.bitbucket.org/2.0` | The REST API root.                                                                   |
| `repo`           | none                            | `workspace/repo` used when a call names none and the checkout's origin is elsewhere. |
| `workspace`      | none                            | The workspace whose repositories are listed when no repository is known.             |
| `limit`          | 10 (1–30)                       | Rows a `bitbucket_read` list returns by default.                                     |
| `panelRows`      | 8 (1–20)                        | Rows the panel lists.                                                                |
| `comments`       | 5 (0–20)                        | Comments an open pull request shows (and `bitbucket_read` returns); 0 none.          |
| `textChars`      | 1500 (100–4000)                 | Characters of a description or comment the panel shows.                              |
| `timeoutSeconds` | 30 (1–110)                      | Seconds a request may take.                                                          |

## Limits worth knowing

Every request names the few `fields=` it needs and a `pagelen`, so a page stays far below the host's response cap
(32 KiB for `GET` with the guided setup) and a published view (16 KiB, 128 nodes, 32 children a group). If the host
still cuts a response, the half-read last row is dropped and the result says it is partial. The panel cuts its
lists, comments and texts by half until the view fits.

- Build state in a list costs one request per pull request, for the first 8 rows (newest first); a failed lookup
  leaves that row without a build. The pull request card and `bitbucket_read` of one pull request read it too.
- Bitbucket's pipeline routes take the pipeline's uuid, so a pipeline named by its **number** (the model's `number`,
  `/bitbucket pipelines 31`) is looked up among the latest 100; older ones are reached from the panel's list.
- **Rerun** starts a new pipeline on the same branch or tag and commit. A pipeline that did not run on a branch or
  tag (for example a pull request pipeline) is refused, and a custom pipeline's selector is not carried over.
- Approving needs an open pull request. Declining, creating pull requests, branches and repositories, and
  inline review comments are not part of this package.
