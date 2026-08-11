# @synthryn/sypi-web

Key-free web access for SyPi through one `web` tool. `op:fetch` converts a URL
to readability-cleaned, boilerplate-stripped, length-capped Markdown. HTML uses
`@extractus/article-extractor` and a built-in Markdown serializer. PDF uses
`unpdf`. `op:search` returns ranked results from an ordered **chain** of
backends.

**No API keys exist in this extension.** The default path needs no
configuration. Local self-hosted backends (SearXNG and Crawl4AI) are selected
by _name_ in the active profile's `web` section. `fetchBackend`,
`searchBackend`, `searchChain`, and `searxngUrl` contain selection or local URL
values, never credentials.

**The search chain.** The default order is `native` → `ddg` → `ddg-lite` →
`mojeek`. The first backend that returns results wins. A thrown request and an
empty result are both misses because a soft block can return HTTP 200 with no
results.

When every backend misses, the tool returns each backend and its reason. It
does not return a bare "no results", which would hide blocked endpoints. A
zero-result page with an anti-bot marker is a refusal. Markers are checked only
on zero-result pages, so a search for "captcha" is not treated as a challenge.

`web.searchChain` sets the full order. `web.searchBackend` selects one backend
and disables fallback. Self-hosted backends are absent from the default chain
because they require a service managed by the user.

**The `native` leg** asks the active model provider to run server-side search
when that provider supports it. Three provider rows are currently matched by
provider id and model API shape. An OpenAI-compatible proxy is not asked for a
tool it does not provide.

The leg collects **no credential of its own**. It reuses the configured model
credential. Subscription OAuth is excluded because those requests use the
interactive session's first-party client identity. A side request would
misrepresent its caller. Providers without native search use the keyless scrape
legs. A native row with a stale wire format fails closed into the next leg.
Structural scrape parsers treat markup changes as an empty result, never as a
wrong result. Two independent indexes are scraped so a block on one endpoint
does not block the other.

**The network boundary.** Every real fetch uses the host's fail-closed SafeHttp
guard (`ctx.safeHttpGet`). The guard refuses non-http(s) schemes, loopback,
RFC-1918, link-local, multicast, unique-local, and v4-mapped IPv6 addresses. It
also refuses the 169.254.169.254 cloud-metadata endpoint, re-validates after
DNS resolution and every redirect, and bounds each response body. The parity
suite checks the frozen legacy SSRF policy across its full decision matrix.

Two exemptions use a raw transport: the provider-native leg gets its base URL
from the host model registry, and self-hosted SearXNG gets its base URL from the
profile. Crawl4AI URLs pass through a local guard mirror before the browser
starts because browser redirects cannot be checked per hop. Crawl4AI therefore
remains opt-in. All traffic uses an honest `sypi-web/…` User-Agent.

**The optional Crawl4AI power tier** (JS-heavy / anti-bot pages, Crawl4AI-driven SERP) has no managed installer: SyPi does not create a venv or download Python packages or Chromium until an approved versioned, integrity-checked input manifest exists. A configured unavailable backend gives the plain-backend remedy; a user-managed local environment may be used on supported POSIX platforms. There is no `/crawl4ai-install` command. The crawler process spawns lazily only when that configured backend is available, is reaped after an idle TTL and on `session_shutdown`, and the default tier never provisions or launches it.

Beyond the two base ops, the tool adds three usage-shaped behaviors, all token-lean and still key-free. **`op:research`** is a search-then-extract combo: it runs the configured search backend, then fetches the full content of the top-_k_ hits (`topK`, default 3, cap 5) in one call, appending the remaining hits as plain snippets. **Tiered fetch escalation** makes the default `op:fetch` plain-HTTP-first: only when the response carries SPA/anti-bot markers (an empty JS shell, a Cloudflare-style "just a moment" / "enable JavaScript" challenge) does it escalate to the headless-browser tier, and only when Crawl4AI is already provisioned, so a plain fetch never silently kicks off the install (if markers appear with no browser available it returns the plain page plus a note). Domains that needed the browser are remembered under the product state dir (`<state>/web/spa-domains.json`, never the repo), so the next fetch on that host escalates directly and skips the wasted plain hop; the detection mechanism is reimplemented from its description, not copied from any AGPL source. **The llms.txt preference** means a root-URL `op:fetch` first probes `<origin>/llms.txt` and, when a site publishes that curated agent manifest, returns it instead of scraping the rendered homepage (`llmsTxt: false` forces the raw page; soft-404 HTML and missing files fall through silently). **`op:map`** (lower priority) inventories a site's URLs from its sitemap, discovered via an explicit sitemap URL, `Sitemap:` lines in `robots.txt`, or the conventional `/sitemap.xml`, following one level of `<sitemapindex>` nesting, returning a bounded, deduped list (`limit` default 50, cap 200) without fetching any of the pages themselves.

**Self-hosted backends: SearXNG.** The SearXNG leg is a key-free HTTP JSON API.
Enable it with `web.searchChain: searxng` or `web.searchBackend: searxng`, then
set `web.searxngUrl` to the instance base URL, such as
`http://localhost:8080`. The URL is not a credential.

The leg calls `GET /search?q=…&format=json` directly. `search.formats` must
include `json`; the default is `html`, and a disabled format returns HTTP 403.
The remedy is to add `json` to `search.formats` and restart. `server.limiter`
defaults to `false`, which suits a local single-agent instance. When enabled,
the JSON API allows about four requests per hour per IP and maps HTTP 429 to
that limiter state. The HTML UI keeps its normal budget.

A named-volume Docker install is available:
`docker run -d --name searxng -p 8080:8080 -e SEARXNG_BASE_URL=http://localhost:8080 -e SEARXNG_SECRET=$(openssl rand -hex 32) -v searxng-data:/etc/searxng searxng/searxng`.
Edit `search.formats` and `server.limiter` in the mounted
`/etc/searxng/settings.yml`, then restart. Public instances are unreliable
because most operators disable `format=json`; this leg targets an instance
under local control.

**Self-hosted backends: Crawl4AI.** Crawl4AI is the headless-browser tier. It
uses a user-managed POSIX install with a Python virtual environment, the
`crawl4ai` package, and Playwright Chromium. SyPi provisions none of these
without explicit consent. The crawler starts on the first Crawl4AI call and is
reaped on idle or `session_shutdown`.

Upstream also provides a REST image (`docker run -d -p 11235:11235
unclecode/crawl4ai`) and a Node SDK. This extension uses a local crawl4ai
Python process over stdio, not the REST port. The Docker image is not a
supported deployment.

**Crawl4AI contract.** Crawl4AI is optional and absent from the default web
path. SyPi does not create a Python environment, download Python packages or
browser binaries, or update them automatically. No versioned,
integrity-checked external-input manifest has been approved.

A configured but unavailable backend refuses with a plain-backend remedy. An
existing user-managed environment can run on supported POSIX platforms. The
exact disclosure is required before an injected or future managed provisioner
takes a material action. Declined or altered consent produces no state,
process, notification, or install call.
