# Deployments (optional)

`@sypi/deploy` is separately installed; core neither imports nor bundles it. It shows the deployments of the
project in your workspace on **Vercel**, **Netlify**, **Fly.io** and **Cloudflare Pages**: recent deployments
with status, branch, commit, URL and age, the build log (tail, searchable), and **promote / roll back /
redeploy** behind your approval.

## What it adds

| Surface                         | What it does                                                                                                                                                                    |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/deploy` (`/deploys`, `/ship`) | A panel for the first project found. `/deploy fly`, `/deploy vercel`, `/deploy <project>` or `/deploy <provider>:<project>` picks another; a choice in the panel does the same. |
| `deploy_status` (model)         | The newest deployments of each project: state, target, branch, commit, message, URL, age. Read only.                                                                            |
| `deploy_logs` (model)           | The build log of one deployment (the newest by default), filtered by a search text and cut to the last lines. Read only.                                                        |

The model has **no** tool that changes a deployment. Promote, roll back and redeploy exist only as panel buttons.

## Which projects it finds

From files in the workspace, read directly (links are not followed, files over 256 KiB are skipped):

| Provider   | Files                                                                                                                          |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Vercel     | `.vercel/project.json` (project and team id, from `vercel link`), else `vercel.json` (the project is looked up by folder name) |
| Netlify    | `.netlify/state.json` (site id, from `netlify link`); a lone `netlify.toml` is found but needs the site id (`netlify link`)    |
| Fly.io     | `app = "…"` at the top of `fly.toml`                                                                                           |
| Cloudflare | `wrangler.toml` with `pages_build_output_dir` (a Worker without it is not Pages) and its `name`                                |

The setting `projects` adds or overrides projects: `[{ "provider": "netlify", "name": "site", "id": "<site id>" }]`
(`team` is a Vercel team id or a Cloudflare account id). The panel also says, as a chip, when the provider's CLI
(`vercel`, `netlify`, `fly`, `wrangler`) is on `PATH`; nothing is run to find out.

## Connect each provider

Create an API token at the provider, then run the palette action **Connect an HTTP API** once per provider,
with the token as the credential (scheme `Bearer`):

| Provider   | Address                                | Token                                  |
| ---------- | -------------------------------------- | -------------------------------------- |
| Vercel     | `https://api.vercel.com`               | Account settings → Tokens              |
| Netlify    | `https://api.netlify.com`              | User settings → Applications → PAT     |
| Fly.io     | `https://api.fly.io`                   | `fly tokens create deploy` / org token |
| Cloudflare | `https://api.cloudflare.com/client/v4` | API token with _Pages: Read/Edit_      |

The setup creates one destination per method at that address and stores the token in SyPi's credential store;
SyPi adds it to each request, the package never sees it. Every request is also put to you by the host
(destination, revision and method). Reading needs the `GET` destination; Fly's reads are GraphQL queries, so
Fly needs `POST`. Actions need `POST`. With no destination covering a request, the panel and the tools say
which address to connect; nothing is sent.

## Approval

A press on **Promote to production**, **Roll back to this** or **Redeploy** only **stages** the change: the
panel shows `Approve: <what> on <provider> · <project> (<branch> @ <commit>).` with **Approve** and **Cancel**.
Nothing is sent before Approve; Approve sends exactly that one request, once (a second press has nothing to
send). The host asks for consent for the network request on top. A failure is reported as `Not done: …`; a
network failure of a write adds that it may have been delivered, so check the dashboard before retrying.

| Provider   | Promote                                                                           | Roll back                                                 | Redeploy                                                                          |
| ---------- | --------------------------------------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Vercel     | `POST /v10/projects/{id}/promote/{dpl}`                                           | `POST /v9/projects/{id}/rollback/{dpl}`                   | `POST /v13/deployments?forceNew=1` (that deployment's source)                     |
| Netlify    | `POST …/deploys/{id}/restore` (publishes it; this is also how Netlify rolls back) | the same                                                  | `POST /sites/{site}/builds` (a fresh build of the site, not of the chosen deploy) |
| Cloudflare | not offered                                                                       | `POST …/deployments/{id}/rollback`                        | `POST …/deployments/{id}/retry`                                                   |
| Fly.io     | not offered                                                                       | `fly deploy --app A --image <that release's image> --yes` | the same, with the chosen release                                                 |

Fly has no API to move a release, so its actions run the Fly CLI (no shell; the setting `flyCommand` names it,
`cliTimeoutSeconds` bounds it). The CLI uses its own login (`fly auth login` or `FLY_API_TOKEN`), not the stored
token. Fly deployments have no branch or commit; the panel shows the release description, and the log is the
app's newest lines rather than a release's.

## The host caps a response

A GET response reaches a package cut at the host's cap (16 KiB by default; a destination's `maxResponseBytes`
or a manifest `maxResponseBytes` change it, at most 48 KiB). The package keeps every row that arrived whole and
drops the half-read last one; the panel then says that some deployments or older log lines are missing (the
tools set `truncated`). `limit` still defaults to 5 (at most 10) and logs still ask the provider for a small
page (Vercel 50 events, Cloudflare 60 lines), which keeps a result well inside the cap. A destination that
withholds credentialed response bodies is reported in words; allow credentialed bodies for these destinations.

## Open URL

The detail shows the deployment's URL with a **Copy URL** and an **Open** button (client-run buttons, no host
effect: `client:open:<url>`). The first press asks you to allow the site (for example `https://vercel.com`) for
this package; after that Open hands the address to your browser. Over SSH there is no browser to start on your
side, so the address is copied instead. Only `https` addresses (and `http` on `localhost`) are opened.

## Settings

| Setting             | Default | What it does                                                                                      |
| ------------------- | ------- | ------------------------------------------------------------------------------------------------- |
| `limit`             | 5       | Deployments listed per project (1–10)                                                             |
| `logLines`          | 100     | Log lines kept from the end (10–200)                                                              |
| `timeoutSeconds`    | 30      | Seconds an API request may take (1–110)                                                           |
| `cliTimeoutSeconds` | 300     | Seconds the Fly CLI may run (10–900)                                                              |
| `messageChars`      | 48      | Characters of the commit message in the table (10–120)                                            |
| `cloudflareAccount` | ""      | Account id; empty uses the single account the token sees (several accounts need this)             |
| `flyCommand`        | `fly`   | The Fly CLI: a program name or a path                                                             |
| `projects`          | []      | Extra or overriding projects: `{provider, name, id?, team?}` (at most 16)                         |
| `destinations`      |         | Written by the guided setup; list entries are `{destinationId, destinationRevision, method, url}` |

## Limits

- Deployment lists are the newest few per project, not a history browser.
- Netlify's build log endpoint (`/deploys/{id}/log`) is not part of its published API reference; an answer in
  another shape is shown as text, and a refusal is reported.
- The provider APIs are exercised here against offline fixtures in their documented shapes, not live accounts.

## Development

`pnpm exec vitest run --config vitest.base.ts plugins/deploy/test` from the repository root (offline: a fake host
serves a fixture per provider and records every request, so the tests also pin the exact requests an approval
sends and that nothing is sent without one).
