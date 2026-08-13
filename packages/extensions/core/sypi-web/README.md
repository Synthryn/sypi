# @synthryn/sypi-web

Key-free web access for SyPi through one `web` tool. `op:fetch` converts a URL
to readability-cleaned, boilerplate-stripped, length-capped Markdown. HTML uses
`@extractus/article-extractor` and a built-in Markdown serializer. PDF uses
`unpdf`. `op:search` returns ranked results from an ordered **chain** of
backends.

**No API keys exist in this extension.** The default path needs no
configuration or browser. Search selection, a local SearXNG URL, and the
ordered `browserFallbacks` list live in the active profile's `web` section;
none is a credential. Browser downloads happen only after confirmation in
Settings > tools > browser runtimes. A page fetch never starts an install.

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
profile. Chrome-family and Lightpanda runs are forced through a loopback proxy.
That proxy resolves and checks every HTTP request, redirect, subresource, and
HTTPS tunnel, then connects to the checked IP to prevent DNS rebinding. It
rejects private/internal destinations with the host classifier. Browser child
processes receive only a small non-secret environment allowlist; provider
credentials and ambient proxy variables are not inherited. Crawl4AI is a
user-managed legacy integration and retains its initial-target guard, so it is
never enabled by default. Browser requests use the honest `sypi-web` User-Agent.

## Browser runtimes

Settings separates installation from activation. `Enter` confirms a managed
download, `Space` enables or disables a ready runtime, and `Shift+Up/Down`
orders enabled fallbacks. Removal also requires confirmation. Fixed versions,
archive sizes, licenses, hashes, and the install location are shown before a
download. Installs live under `<state>/web/browsers/<runtime>/<version>` and are
written atomically after exact byte-count and SHA-256 checks.

| Runtime                             | Delivery                           | Platforms                               | Status                                                 |
| ----------------------------------- | ---------------------------------- | --------------------------------------- | ------------------------------------------------------ |
| Google Chrome                       | detected system install            | macOS, Linux, Windows                   | available when found                                   |
| Chromium                            | detected system install            | macOS, Linux, Windows                   | available when found                                   |
| Microsoft Edge                      | detected system install            | macOS, Linux, Windows                   | available when found                                   |
| Brave                               | detected system install            | macOS, Linux, Windows                   | available when found                                   |
| Vivaldi                             | detected system install            | macOS, Linux, Windows                   | available when found                                   |
| Chrome Headless Shell 152.0.7977.42 | managed, 93-114 MiB download       | macOS arm64/x64, Linux x64, Windows x64 | compatibility option                                   |
| Lightpanda 0.3.3                    | managed, 63-138 MiB download       | macOS and Linux arm64/x64               | experimental beta; AGPL-3.0-only; telemetry forced off |
| Crawl4AI                            | user-managed Python and Playwright | macOS and Linux                         | external integration; no SyPi download                 |
| Obscura 0.2.0                       | catalog metadata only              | all five target platforms               | security blocked; cannot install or enable             |

Chrome Headless Shell uses the host archive extractor (`unzip` on macOS/Linux,
`tar.exe` on Windows) and may need platform libraries. Lightpanda has incomplete
Web API coverage and no native Windows binary. SyPi sets
`LIGHTPANDA_DISABLE_TELEMETRY=true` every time it runs. Obscura is small enough
to reconsider, but 0.2.0 remains blocked for open memory/runtime denial-of-
service defects and an outbound identity limitation. Its catalog row explains
the block instead of offering an unsafe download.

Beyond the two base ops, the tool adds three usage-shaped behaviors, all token-lean and still key-free. **`op:research`** is a search-then-extract combo: it runs the configured search backend, then fetches the full content of the top-_k_ hits (`topK`, default 3, cap 5) in one call, appending the remaining hits as plain snippets. **Tiered fetch escalation** makes the default `op:fetch` plain-HTTP-first: only when the response carries SPA/anti-bot markers (an empty JS shell, a Cloudflare-style "just a moment" / "enable JavaScript" challenge) does it try ready runtimes in the user's `browserFallbacks` order. One browser failure advances to the next. Nothing is downloaded at fetch time; with no ready runtime, the tool returns the plain page plus a Settings remedy. Domains that needed a browser are remembered under the product state dir (`<state>/web/spa-domains.json`, never the repo), so the next fetch on that host can skip the wasted plain hop. **The llms.txt preference** means a root-URL `op:fetch` first probes `<origin>/llms.txt` and, when a site publishes that curated agent manifest, returns it instead of scraping the rendered homepage (`llmsTxt: false` forces the raw page; soft-404 HTML and missing files fall through silently). **`op:map`** (lower priority) inventories a site's URLs from its sitemap, discovered via an explicit sitemap URL, `Sitemap:` lines in `robots.txt`, or the conventional `/sitemap.xml`, following one level of `<sitemapindex>` nesting, returning a bounded, deduped list (`limit` default 50, cap 200) without fetching any of the pages themselves.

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
from a tool call or Settings. When already available and explicitly enabled,
the crawler starts on the first Crawl4AI call and is reaped on idle or
`session_shutdown`.

Upstream also provides a REST image (`docker run -d -p 11235:11235
unclecode/crawl4ai`) and a Node SDK. This extension uses a local crawl4ai
Python process over stdio, not the REST port. The Docker image is not a
supported deployment.

**Crawl4AI contract.** Crawl4AI is optional and absent from the default web
path. SyPi does not create a Python environment, download Python packages or
browser binaries, or update them automatically. No versioned,
integrity-checked external-input manifest has been approved.

A configured but unavailable backend refuses with a Settings remedy. An
existing user-managed environment can run on supported POSIX platforms. Tool
execution never probes, writes, downloads, or prompts to install it.
