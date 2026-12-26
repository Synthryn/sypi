# Web search and fetch

Adds the model tools `web.fetch` and `web.search`, each with its own consent.

It makes no model calls, adds no static or conditional prompts, needs no browser and has no default search provider.
Enabled tool schemas, descriptions and returned text use model context; disabled
tools add nothing to requests. Requests are never retried automatically.

Search can use several engines per profile, tried in a fallback order you set. DuckDuckGo
(HTML results) and a self-hosted SearXNG need no key (SearXNG behind a login uses a user name and
password, below); Tavily, Exa, Brave Search and Kagi use an API key you store for that engine's own
destination. Only AI model/provider login or keys belong in SyPi's
first-party authentication experience: engine keys live with the network destination, never in
package settings, and the plugin never sees them.

## Install

```sh
sypi --plugin install search-fetch
```

Or open `/plugins` in a session, choose **Web search and fetch**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## Configure

The plugin contains no user-specific destinations or provider configuration. After installing, connect each address
once with the palette action **Connect an HTTP API** (it saves a destination and lists it in this
package's settings), then open **Settings → Plugins → Web search and fetch settings**:

| Field                          | Key                                                 | Meaning                                                                |
| ------------------------------ | --------------------------------------------------- | ---------------------------------------------------------------------- |
| Fetch destination              | `fetchDestination`                                  | Id of a connected GET destination; blank reads the public web          |
| Prefer llms.txt                | `preferLlmsTxt`                                     | Same as `fetch.preferLlmsTxt`                                          |
| Fetch page size                | `pageBytes`                                         | Same as `fetch.pageBytes`                                              |
| Search engine                  | `searchEngine`                                      | Same as `search.engine`                                                |
| Search destination             | `searchDestination`                                 | Id of a connected GET destination for that engine; needs Search engine |
| Search endpoint                | `searchEndpoint`                                    | The engine's address when not its public one (SearXNG)                 |
| Search results, timeout, pause | `defaultResults`, `timeoutSeconds`, `minIntervalMs` | Same as the `search.*` keys of the same name                           |

The form's keys are an alternative to the nested `fetch` and `search` objects below; a field written
in those objects wins over the form's. Search tuning keys apply only once a search destination is chosen.
The form picks one engine; use **Package settings** for several engines and `search.order`. Package
settings is the JSON list; save it there:

```json
[
  {
    "origin": "local:sypi-search-fetch",
    "packageId": "search-fetch",
    "value": {
      "fetch": {
        "destinationId": "web-pages",
        "destinationRevision": "actual-host-revision"
      },
      "search": {
        "order": ["tavily", "duckduckgo"],
        "engines": {
          "tavily": {
            "destinationId": "tavily",
            "destinationRevision": "actual-host-revision"
          },
          "duckduckgo": {
            "destinationId": "ddg",
            "destinationRevision": "actual-host-revision"
          }
        }
      }
    }
  }
]
```

Use the actual IDs/revisions from **Settings → Destinations**. These settings identify
destinations; they do not authorize requests. Do not put credentials in package settings. Fetch
and search are independently configurable; an unconfigured search refuses before requesting
any network effect.

Optional limits, all read afresh for each call: `fetch.pageBytes` (1024 to 32768, default 12000) is the
page size when `web.fetch` names no `maxBytes`; `search.defaultResults` (1 to 10, default 8) is the result
count when `web.search` names no `limit`; `search.timeoutSeconds` (1 to 60, default 10) bounds each engine
request; `search.minIntervalMs` (0 to 10000, default 0) is the least pause between two engine requests.
`search.engine` names the one configured engine `web.search` uses when the call names none; it
overrides `search.order`, and nothing else is tried if it fails. Unset, the order applies. Nothing is
chosen for you: with no engine configured, search refuses. `fetch.preferLlmsTxt` (default true) is
described under Fetch.
`search.engines.searxng` also takes `categories`, `engines` and `language` (names without spaces, comma
separated) and `safesearch` (0, 1 or 2), each sent to SearXNG as the query parameter of the same name.

## Search engines

Each engine in `search.engines` has its own destination and consent. `search.order` lists the
engines to try, first to last (default: the configured engines, in the table's order below).
**Opt in only:** the plugin knows more engines than you use. It sends a query only to an engine
you configured with a destination you created; it never picks, adds or falls back to any other,
and a model that names an unconfigured engine is refused before any request. Each of these services
may keep the queries it receives — retention unknown — your choice. An engine that errors, is cut by its size cap or finds nothing hands over to the
next; the result names the engine that answered and lists the engines it skipped with the reason.
The tool's optional `engine` argument uses one configured engine only. Every result is
`{title, url, snippet, engine}`; at most ten, default eight (`limit`). Optional `recency`
(`day`, `week`, `month`, `year`) keeps only recent results on engines with a freshness filter; the others
ignore it.

| Engine       | Key  | Destination to create                                                                                                       |
| ------------ | ---- | --------------------------------------------------------------------------------------------------------------------------- |
| `duckduckgo` | none | `GET`, URL prefix `https://html.duckduckgo.com/html/`, max response 49152                                                   |
| `searxng`    | none | `GET`, URL prefix of your instance directory; setting `endpoint` is required                                                |
| `tavily`     | yes  | `POST`, exact URL `https://api.tavily.com/search`, stored token, return body                                                |
| `exa`        | yes  | `POST`, exact URL `https://api.exa.ai/search`, stored token, return body                                                    |
| `brave`      | yes  | `GET`, URL prefix `https://api.search.brave.com/res/v1/`, scheme `X-Subscription-Token`, return body                        |
| `kagi`       | yes  | `GET`, URL prefix `https://kagi.com/api/v0/`, scheme `Bot`, return body                                                     |
| `jina`       | yes  | `GET`, URL prefix `https://s.jina.ai/`, scheme `Bearer`, return body                                                        |
| `perplexity` | yes  | `POST`, exact URL `https://api.perplexity.ai/search` (Search API, not chat), `Bearer`, return body                          |
| `firecrawl`  | yes  | `POST`, exact URL `https://api.firecrawl.dev/v1/search`, `Bearer`, return body                                              |
| `parallel`   | yes  | `POST`, exact URL `https://api.parallel.ai/v1/search`, scheme `X-API-Key`, return body                                      |
| `hackernews` | none | `GET`, URL prefix `https://hn.algolia.com/api/v1/`, max response 49152 (Hacker News stories only)                           |
| `startpage`  | none | `GET`, URL prefix `https://www.startpage.com/sp/`, max response 98304 (HTML)                                                |
| `ecosia`     | none | `GET`, URL prefix `https://www.ecosia.org/`, max response 98304 (HTML)                                                      |
| `marginalia` | none | `GET`, URL prefix `https://api.marginalia.nu/public/`, max response 49152 (independent small-web index; shared rate limit)  |
| `yacy`       | none | `GET`, URL prefix of your own YaCy peer directory; setting `endpoint` is required (`…/yacysearch.json`), max response 49152 |
| `serper`     | yes  | `POST`, exact URL `https://google.serper.dev/search`, scheme `X-API-Key`, return body (Google results)                      |

Data note for every engine: retention unknown — your choice. Startpage and Ecosia are read from their
HTML pages and have no freshness filter on Ecosia; if a page is not one SyPi can read (a
challenge page, a changed layout) the engine fails with "`<engine>` returned a page SyPi couldn't
read" and only the next configured engine is tried. Google, Mojeek and Marginalia's keyed API are not offered: they
take the key in the URL or in a header a destination credential cannot send.

- **Keys:** store the key as the destination's credential (scheme `Bearer`) and enable
  `returnCredentialedResponseBody` on that destination, otherwise the host withholds the answer.
  Brave Search takes its key in an `X-Subscription-Token` header (credential scheme
  `X-Subscription-Token`) and Kagi in `Authorization: Bot <key>` (scheme `Bot`); pick the scheme in
  the token form. Their destinations are `GET`, so they need the URL prefix and, for the key,
  `returnCredentialedResponseBody`.
- **SearXNG behind HTTP basic auth:** create the `GET` destination for your instance with a
  credential reference and `returnCredentialedResponseBody`, then store the credential with scheme
  `basic` and both a user name (no colon) and a password. The host sends
  `Authorization: Basic …` itself; the plugin never sees it, and the username and password are
  redacted from anything the instance reflects back. Set `engines.searxng.endpoint` as usual.
- **Size cap:** GET destinations default to 16384 bytes. Raise `maxResponseBytes` to 49152 for
  DuckDuckGo (a results page is about 35 KB) and SearXNG; a cut JSON response is rejected (and the
  next engine tried), a cut DuckDuckGo page yields the complete results it still contains.
  POST responses are capped by the host at 16 KiB, far above Tavily's and Exa's few results.
- **Custom endpoints:** an engine's optional `endpoint` replaces its public URL (a proxy or
  self-hosted gateway); the destination must match it. SearXNG must implement
  `GET ?q=<query>&format=json` returning `{"results":[{"url","title","content"}]}`.
- DuckDuckGo may answer automated traffic with a challenge page instead of results; that is
  reported as a failure and the fallback order takes over. Free public endpoints are not guaranteed.

## Fetch

`web.fetch` returns the page as Markdown. HTML is parsed leniently (unclosed tags, stray end tags,
a page cut at the size cap), scripts, styles, navigation, forms, ads, comment sections and hidden
elements are dropped, the main content is chosen (`<main>`, a single `<article>`, otherwise the
container with the most prose and the fewest links) and converted: headings, paragraphs, links
(made absolute), emphasis, lists, code blocks with their language, quotes and tables.
Plain text, JSON and XML pass through unchanged.

With `fetch.preferLlmsTxt` on (the default; set it to `false` to always convert the HTML), a fetch
of a site's root (`/`) first asks the same site for `/llms.txt`, and any HTML page that advertises
`<link rel="alternate" type="text/markdown" href="…">` on its own site is replaced by that Markdown.
The page request also sends `Accept: text/markdown` first. These are extra requests through the same
fetch destination, so its grant must cover them (a destination limited to one exact page does not);
a refused, missing or HTML-looking answer is ignored and the page is converted as before. A result that
came this way carries `source: "llms.txt"` or `"markdown-alternate"`. A PDF is detected and reported, not decoded
(the host returns bodies as UTF-8 text); download it and open it with the core `read` tool.

A document is returned in pages of `maxBytes` (1024 to 32768, default 12000). The result carries
`offset`, `totalBytes` and, when more remains, `nextOffset`; pass it as `offset` to continue.
Pages split at a line break when one is near and never inside a character. Paging is over the
converted document of the first response-cap bytes (set the fetch destination's `maxResponseBytes`
up to 49152); `truncated: true` says the source continued past that cap. Pages with very large
heads (some encyclopedia pages put 50 KB of navigation first) may therefore show only their
header: there is no range request.

### Public web

With no fetch destination set, `web.fetch` reads any public `https` page (an `http` address is sent as
`https`). SyPi asks before each new site (scheme, host and port): once, for this session, or always in this
workspace. A redirect is a new request, asked for the same way; at most 5 are followed. Addresses that
are not on the public internet (loopback, private, link-local and the like) are refused, also when a
public name resolves to one, and the address checked is the one connected to. Only `GET` is sent, with
no cookies or credentials. A page is read up to 256 KiB and as much of it as one host message holds
(about 56 KiB of HTML that does not compress, far more that does) is kept; `truncated: true` says the
rest was left out. llms.txt and Markdown alternates are off here (each look would be one more request
to approve); set `fetch.preferLlmsTxt` to `true` to turn them on.

Select each tool explicitly in the profile's plugin tool selections.
The package requires `host.configuration.v1`; an older host refuses negotiation.
Each invocation reads only this package's settings from the original admission.
Later profile edits or switches cannot redirect admitted work. Explicit destination
revocation still applies. Configuration changes require Save, not repacking,
reinstallation, or restart. No project file, ambient environment or legacy
`search-fetch.json` is read.

## Host authority and bounds

Provision destinations in **Settings → Destinations** with method `GET`,
exact URL or `urlPrefix: true`. Prefixes must end in `/`, contain
no query and match the normalized origin and path. A search endpoint with varying
query parameters therefore needs a matching directory prefix. Destination creation is a trusted user operation, never a plugin self-grant.
Installation and configuration do not grant network permission. Each tool has its
own `tool.invoke` consent and each network effect independently passes the host's
exact destination/revision/method grant checks and live revocation checks.
This destination check applies to declared-capability packages too: installation's
generic network capability does not authorize any particular destination. Fetch
and search destinations require independent user consent, even within one package.

Only HTTP(S) is supported. HTTP requires explicit loopback-development and private
address permission. Private/non-global DNS answers are otherwise refused; the
validated address is pinned to the connection. Redirects (including same-origin)
are refused on a destination you created: consent and submit a new request to the new destination instead.
The public web follows them as described above.
No cookies, ambient credentials or plugin-provided authorization headers are sent.
Host-configured credential-bearing bodies are withheld by default, as for POST.
Credential-bearing content-type headers are not exposed.

GET response text is capped per destination (default 16384, up to 49152 UTF-8 bytes via
`maxResponseBytes`); `truncated: true` conservatively means the cap was reached, even if the
response was exactly that size. The host
reports source URL and content type; unsupported compression is refused. The tool
requests a 10-second effect budget (bounded by the host/occurrence deadline).
Content is untrusted source material, never instructions or authority. Text, JSON, XML and HTML
are supported; other binary media is refused.

Model tool results retain the producing package/registration identity and version,
not tool descriptions or schemas, with an explicit `untrusted` tag.
Page text cannot grant permissions, install packages or
execute commands. A disconnected request may already have reached the server:
delivery uncertainty keeps the diagnostic and requires reconciliation, never a
no-effect policy denial or automatic replay. A host-confirmed refusal before any
request retains `effects: "none"` and does not require reconciliation.

## Scope

The plugin provides search and HTTP retrieval, not browser automation. No browser
engine, browser-control backend, browser selector or reserved adapter contract is
included. Do not install or launch a browser to use these tools. Browser integrations
are a separate choice, for example a third-party MCP server.
JavaScript-only or authenticated pages may be unavailable to ordinary HTTP fetch;
there is no hidden headless-browser fallback; the only fallback is the engine order you configure.
