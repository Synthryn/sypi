# Forgejo (optional)

`@sypi/forgejo` is separately installed; core neither imports nor bundles it. It connects SyPi to
a Forgejo (or Gitea) instance that you choose: pull requests, issues, Actions runs and logs, with
cards in the session panel. It has no model calls, no static or conditional prompt text, and no
default host.

## What it adds

Read tools (no side effects):

| Tool                                        | Returns                                           |
| ------------------------------------------- | ------------------------------------------------- |
| `forgejo.repo.view`                         | description, default branch, counts               |
| `forgejo.pr.list` / `forgejo.pr.view`       | state, author, branches, labels; files and checks |
| `forgejo.pr.diff`                           | the start of the unified diff (at most 4 KB)      |
| `forgejo.issue.list` / `forgejo.issue.view` | issues; one issue with a page of comments         |
| `forgejo.run.list` / `forgejo.run.view`     | Actions runs; one run with jobs and steps         |
| `forgejo.run.logs`                          | the end of a job log (or filtered/step lines)     |

Write tools (`forgejo.pr.comment`, `forgejo.issue.comment`, `forgejo.pr.create`) never send anything
by themselves. They stage the request and show an **Approve** card in the session panel with the
target and the exact text, then wait (up to the call's deadline, about 30 s) for the user. **Post**
sends exactly that request and the tool result tells the model `posted` (with the HTTP status);
**Discard** and a timeout send nothing (`discarded`, `expired`); a refused or unconfirmed POST is
`failed`. `forgejo.pr.create` uses the workspace's current branch (read from `.git`, no git process)
unless `head` is given, and the repository's default branch unless `base` is given.

Slash commands: `/pr [owner/name] [number]` (open pull requests, or one card) and
`/runs [owner/name] [run id]`. Cards show the title, a state chip (`● Open`, `◆ Merged`, `✕ Closed`,
`◌ Draft`), author, `head → base`, check results (`✓ ✗ … !`) and a compact changed-file list. The
plugin view protocol offers text, groups and buttons only, so cards use those, with Unicode status
icons; the existing diff renderer is not reachable from a plugin, so the diff itself is a tool result.

The repository is `repository` (`owner/name`) in a call, else the package setting, else the workspace
`origin` remote when it is on the configured host.

## Configure

Install `sypi-forgejo-0.1.0.tgz` (see [managed installation](../../docs/plugin-installation.md)),
then in the profile editor choose **Plugins → Review package settings**, edit the list, apply to the
draft and **Save ALL profile changes**:

```json
[
  {
    "origin": "local:sypi-forgejo",
    "packageId": "forgejo",
    "value": {
      "baseUrl": "https://git.example.org",
      "repository": "acme/app",
      "read": { "destinationId": "forgejo-read", "destinationRevision": "actual-host-revision" },
      "writes": [
        {
          "destinationId": "forgejo-comment-9",
          "destinationRevision": "actual-host-revision",
          "url": "https://git.example.org/api/v1/repos/acme/app/issues/9/comments"
        }
      ]
    }
  }
]
```

`baseUrl` is required and has no default. `repository` and `writes` are optional.

Create the destinations under **Plugins → Network destinations** (a trusted user operation; the
package cannot grant itself any):

- **Read**: method `GET`, URL prefix `https://git.example.org/api/v1/` with `urlPrefix: true`.
- **Write**: method `POST`. The host only allows an exact URL for `POST` destinations, so each
  endpoint you want the model to be able to propose needs its own destination, for example
  `…/repos/acme/app/pulls` for pull requests and `…/repos/acme/app/issues/9/comments` for
  comments on issue or pull request 9. A write whose URL is not listed is refused before any card is
  shown, and the message names the exact URL to add. Each write needs destination consent from the
  host in addition to the Post button.

Each `network.request` is consented per destination by the host; `tool.invoke` consent applies per
tool as for every package. Redirects are refused; a new host needs a new destination.

## Token and response size

The package never sees a token and never sends an `Authorization` header (the host refuses
plugin-supplied credentials). Store the token for the destinations instead: give each destination
a `credentialReference` (for example `forgejo`), then store the access token once with the runtime's
`client.network.credential.set` (`{ reference: "forgejo", value: "<token>", scheme: "token" }`). The
host adds `Authorization: token <value>` at send time and masks the value in anything it returns.
Public repositories work without a token; 401/403 answers are reported with that hint. Set
`returnCredentialedResponseBody: true` on a credentialed GET destination, otherwise the host
withholds bodies and the tools say so (a POST's status is still reported).

Set `maxResponseBytes` on the read destination (1024 to 49152; default 4096) so API JSON fits, for
example `32768`. Pull-request and issue objects are several KB each, so lists use modest pages
(`limit` defaults to 5 for pull requests and issues, 8 for runs; use `page` to continue). A response
that is still cut off is read tolerantly: complete fields are kept, a field that was cut is left empty,
and the result says `truncated: true` and which parts are missing.

## Limits

- Diffs and logs are bounded by the destination's response cap. Logs request the tail with a `Range`
  header; a server that ignores it returns the start, and `filter` (substring) or `step` narrows the
  lines.
- No cookies, no retries, no redirects; a POST whose delivery is uncertain is reported as such and
  not repeated.

Build as for the other packages: `pnpm install --offline --ignore-workspace --ignore-scripts
--lockfile=false && pnpm run build && pnpm run pack` in this directory. Offline fixtures (hand-written
from the documented API shapes) cover every call; they do not establish compatibility with a
particular Forgejo release.
