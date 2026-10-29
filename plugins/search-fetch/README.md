# Search and fetch (optional)

`@sypi/search-fetch` is separately installed; core neither imports nor bundles it.
It adds the consented model tools `web.fetch` and `web.search`, no model calls,
no static/conditional prompts, no browser runtime and no default search provider.
Enabled tool schemas/descriptions and returned text consume model context; disabled
registrations contribute zero schema/prompt bytes to future requests. In-flight
requests retain their admitted generation and are never automatically retried.

First-party search/fetch uses key-free services only: no paid-service prerequisite,
additional service API key, or upsell. Use an explicitly selected compatible local
or key-free endpoint; a free public search endpoint is not guaranteed. Third-party
plugins may independently offer other service integrations. Only AI model/provider
login or keys belong in SyPi’s first-party authentication experience.

## Build and install

Build core first (`npm run build`), then in this directory run
`npm install --offline --ignore-scripts --no-audit --no-fund --package-lock=false`
and `npm run build`. Build dependencies are TypeScript, esbuild, Node types and the
packed SyPi SDK; the installed process has only the Node runtime dependency.

The same unsigned package archive works for every profile. It contains no
user-specific destinations or provider configuration. After installing, open the
profile editor, choose **Plugins → Review package settings**, and edit the JSON
list. Apply to the draft, then explicitly **Save ALL profile changes**:

```json
[
  {
    "origin": "local:sypi-search-fetch",
    "packageId": "search-fetch",
    "value": {
      "fetch": { "destinationId": "documentation", "destinationRevision": "actual-host-revision" },
      "search": {
        "destinationId": "search-provider",
        "destinationRevision": "actual-host-revision",
        "endpoint": "https://search.example.org/search"
      }
    }
  }
]
```

Use the actual IDs/revisions from **Plugins → Network destinations**. These
settings identify destinations; they do not authorize requests. Do not put
credentials in package settings. Fetch and search are independently configurable;
an unconfigured operation refuses before requesting any network effect. Search
has no default provider or fallback. Its endpoint must implement a
SearXNG-compatible GET API: `q=<query>&format=json`, returning
`{"results":[{"url":"https://example.org/","title":"Title","content":"Excerpt"}]}`.
Only ten bounded excerpts are returned. Truncated JSON is rejected, not retried.

Run `npm run pack`, then follow [managed installation](../../docs/plugin-installation.md)
with `sypi-search-fetch-0.1.0.tgz`. Select each tool explicitly in the profile's
plugin tool selections. Enable/disable/remove use the ordinary live lifecycle.
The package requires `host.configuration.v1`; an older host refuses negotiation.
Each invocation reads only this package's settings from the original admission.
Later profile edits or switches cannot redirect admitted work. Explicit destination
revocation still applies. Configuration changes require Save, not repacking,
reinstallation, or restart. No project file, ambient environment or legacy
`search-fetch.json` is read. Offline fixtures do not establish live provider support.

## Host authority and bounds

Provision destinations in **Plugins → Network destinations** with method `GET`,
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
are refused: consent and submit a new request to the new destination instead.
No cookies, ambient credentials or plugin-provided authorization headers are sent.
Host-configured credential-bearing bodies are withheld by default, as for POST.
Credential-bearing content-type headers are not exposed.

GET response text is capped at 4096 UTF-8 bytes; `truncated: true` conservatively
means the cap was reached, even if the response was exactly that size. The host
reports source URL and content type; unsupported compression is refused. The tool
requests a 10-second effect budget (bounded by the host/occurrence deadline).
HTML extraction strips tags, comments, scripts, styles and templates; it is not a
browser, DOM parser, readability engine or sanitizer. Common named entities are
decoded; content is untrusted source material, never instructions or authority.
Text, JSON and XML are supported; binary media is explicitly refused.

Model tool results retain the producing package/registration identity and version,
not tool descriptions or schemas, with an explicit `untrusted` tag.
Page text cannot grant permissions, install packages or
execute commands. A disconnected request may already have reached the server:
delivery uncertainty keeps the diagnostic and requires reconciliation, never a
no-effect policy denial or automatic replay. A host-confirmed refusal before any
request retains `effects: "none"` and does not require reconciliation.

## Alpha scope

Alpha v1 provides search and HTTP retrieval, not browser automation. No browser
engine, browser-control backend, browser selector or reserved adapter contract is
included. Do not install or launch a browser to use these tools. Browser integrations
remain independently managed third-party MCP choices, outside Alpha acceptance.
JavaScript-only or authenticated pages may be unavailable to ordinary HTTP fetch;
there is no hidden headless-browser or alternate-provider fallback.
