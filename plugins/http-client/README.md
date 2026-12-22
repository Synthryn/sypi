# HTTP client

The plugin is a small API
client for the model and for you: send a request, read the response (status, timing, headers, a
pretty-printed body), keep requests in collections with per-collection environments, import them from
`.http` / `.rest` files and curl commands, and compare a response with the one from the previous run.
It has no model calls and no static or conditional prompt text beyond the tool descriptions.

## Install

```sh
sypi --plugin install http-client
```

Or open `/plugins` in a session, choose **HTTP client**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## Tools

| Tool                                    | What it does                                                                                       | Asks             |
| --------------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------- |
| `http.get`                              | `GET` a URL; the response card                                                                     | no               |
| `http.request`                          | Any of GET, POST, PUT, PATCH, DELETE with `headers`, `body` or `json` (JSON text)                  | every call       |
| `http.run`                              | Run a saved request (collection, environment, `vars` overrides); notes what changed since last run | every call       |
| `http.saved.list`                       | A collection's requests, how each last ended, and its environments                                 | no               |
| `http.saved.save` / `http.saved.delete` | Keep or drop a saved request                                                                       | once per session |
| `http.env.set`                          | Set or remove a variable, activate or delete an environment                                        | once per session |
| `http.import`                           | Requests from a `.http`/`.rest` file in the workspace, pasted `.http` text or a `curl` command     | once per session |
| `http.history`                          | Earlier runs of a request and a diff of the response between two of them                           | no               |

Headers are `"Name: value"` lines, variables `"name=value"` lines (a tool schema cannot hold free-form
maps). `url`, header values and bodies may contain `{{name}}`, filled from the collection's active
environment (or the call's `env`, then `vars`). `{{$uuid}}`, `{{$guid}}`, `{{$timestamp}}` and
`{{$isoTimestamp}}` are built in. A name with no value is an error that says which and where; the
process environment is never read.

## The response card

A result is a reader card: the body kind (`json`, `html`, `xml`, `text`, `empty`, `binary`) and the
**status chip** (coloured by class), the request line, `time · size · content type`, a grid of the
details (including "Since last run"), a headers table and the body. JSON and HTML are re-indented;
numbers and strings in JSON stay exactly as sent. Bodies are cut at `bodyChars`; a response the host
cut at the destination's size cap says so and names the setting to raise.

## Reaching an API: destinations and secrets

Core sends every request through a **destination** you consent to: one per method and folder (or exact
URL). Run the palette action **Connect an HTTP API**: give the API address (for example
`https://api.example.com/v1`), a name and, if the API needs one, a token and how it is sent
(`Authorization: Bearer …`, `Authorization: token …` or `X-API-Key: …`). It creates one destination
per method under that address, stores the token as a credential on them and lists them in the package
settings (`destinations`). Run it again for another API: the new destinations are added.

**Secrets never enter this package.** The host adds the credential header when it sends; a request
that sets `Authorization`, `Cookie` or an API-key header is refused, and imports leave those headers
out and say so. Variables are plain text stored in the package's data folder; names that look like
credentials (token, secret, password, api key, auth, cookie, session) are refused. For a value a request itself must carry (an API key in a query string or a body), write
`{{secret.NAME}}`: the host hands over the secret you entered under **Settings → Plugins → Package secrets**
as `<environment>.NAME` for that one call and masks it in what the package returns (headers such as
`Authorization` still come only from the destination's credential). To use a different
token per environment, give each environment its own address (`{{baseUrl}}`) and run the setup for
each: every address has its own destinations and credential.

## `/http`

The panel lists the collection's saved requests (pick one, then Run, Edit, History or Delete), a
**New request** editor (name, method, URL, headers, body), an import field (a `.http` path or a curl
command), the environment (switch, set `name=value`, add one), the last response and a request's
history with the diff of its last two runs. A write (POST, PUT, PATCH, DELETE) run from the panel asks
**Send** first, on top of the host's consent for the destination. `/http <collection>` opens another
collection.

## What the host limits

- Methods: GET, POST, PUT, PATCH, DELETE. HEAD and OPTIONS are not sent (an imported one is kept and
  refused when run). Redirects are not followed: the response says where it pointed.
- Request: body and headers together up to 16 KB; no multipart or file bodies.
- Response: up to 4 KB by default, up to 48 KB when the destination's "Response cap" is raised
  (non-GET responses up to 16 KB); no streaming; gzip is not accepted; the plugin sees headers except
  `Set-Cookie` and authentication challenges.
- The time shown is how long the host's send step took (measured around it), not the server's own timing.

## Settings (package settings, all optional)

| Setting             | Default            | Meaning                                          |
| ------------------- | ------------------ | ------------------------------------------------ |
| `destinations`      | none               | Consented endpoints; written by the guided setup |
| `bodyChars`         | 6000 (200-12000)   | Body characters returned and shown               |
| `historyBodyChars`  | 3000 (200-6000)    | Body characters kept per run for diffs           |
| `headersShown`      | 20 (0-64)          | Response headers listed                          |
| `prettyPrint`       | true               | Re-indent JSON and HTML                          |
| `historyKept`       | 10 (1-30)          | Runs kept per request                            |
| `historyShown`      | 5 (1-10)           | Runs listed                                      |
| `requestsShown`     | 20 (1-40)          | Saved requests listed                            |
| `timeoutSeconds`    | 30 (1-110)         | Time a request may take                          |
| `userAgent`         | `sypi-http-client` | Sent when a request sets none; empty sends none  |
| `defaultCollection` | `default`          | Collection used when a call names none           |

## Tests

Tests run from the repository root with `pnpm test --files plugins/http-client/test/<file>.test.ts`; see CONTRIBUTING.md.
