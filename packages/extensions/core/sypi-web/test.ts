import { describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHarness } from "../../../../test/harness.ts";
import {
  Crawl4aiManager,
  CRAWL4AI_PROVISIONING_CONTRACT,
  CRAWL4AI_REQUIREMENTS,
  crawl4aiInstalled,
  crawl4aiPaths,
  crawl4aiPlatformRefusal,
  Crawl4aiUnavailableError,
  defaultSpawner,
  runCrawl4aiInstall,
  SERVER_PY,
  type Crawl4aiSpawner,
  type ExecLike,
} from "./crawl4ai.ts";
import { capChars, decodeEntities, htmlToMarkdown } from "./markdown.ts";
import { extensionStateDir, SafeHttpError } from "@synthryn/sypi-coding-agent/extension-api";
// The real SafeHttp guard, exercised with an injected transport/resolver so no
// network is touched. Not on the extension-api surface yet, hence the reach
// into the product source from this test only.
import { MAX_SAFE_HTTP_REDIRECTS, safeHttpGet } from "../../../coding-agent/src/core/safe-http.ts";
import {
  assertPublicTarget,
  type WebIo,
  type WebIoResolver,
  type WebIoTransport,
} from "./guard.ts";
import {
  baseHeaders,
  DEFAULT_MAX_CHARS,
  fetchPage,
  MAX_FETCH_BYTES,
  MAX_MAX_CHARS,
  type PageResult,
  USER_AGENT,
} from "./content.ts";
import {
  ddgSearch,
  parseDdgHtml,
  parseDdgLiteHtml,
  parseMojeekHtml,
  SearchBlockedError,
  searxngHttpError,
  searxngSearch,
} from "./search.ts";
import { runSearchChain, SearchChainError, type ChainEntry } from "./chain.ts";
import {
  NATIVE_SEARCH_SPECS,
  nativeAccess,
  nativeSearch,
  nativeSearchRefusal,
  type NativeSearchAccess,
} from "./native.ts";
import { fetchLlmsTxt, isRootUrl } from "./llms.ts";
import { mapSite, parseSitemapLocs } from "./sitemap.ts";
import {
  CHALLENGE_MARKER_MAX_CHARS,
  isKnownSpaDomain,
  looksLikeSpaOrChallenge,
  rememberSpaDomain,
  SPA_DOMAIN_TTL_MS,
  SPA_EMPTY_SHELL_CHARS,
  tieredFetch,
} from "./tiered.ts";
import extension, { DEFAULT_SEARCH_CHAIN, formatResults, registerWeb, webConfig } from "./index.ts";

// ---------------------------------------------------------------------------
// Test doubles: an injected transport + resolver. No real network, ever.
// ---------------------------------------------------------------------------

interface FakeRoute {
  status?: number;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
}

interface RecordedRequest {
  url: string;
  headers: Record<string, string>;
  method?: string;
  body?: string;
}

/**
 * The fake network's transport accepts the wide init (method + body) so the
 * SAME object drives the real SafeHttp guard and the package's raw-transport
 * seams without casts.
 */
interface FakeNetwork {
  transport: WebIoTransport;
  resolve: WebIoResolver;
}

function fakeNetwork(
  routes: Record<string, FakeRoute>,
  hosts?: Record<string, string[]>,
): { network: FakeNetwork; requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];
  const network: FakeNetwork = {
    transport: (url, init) => {
      const record: RecordedRequest = { url, headers: init.headers, method: init.method };
      if (init.body !== undefined) record.body = init.body;
      requests.push(record);
      const route = routes[url];
      if (route === undefined) {
        return Promise.reject(new Error(`fake transport: no route for ${url}`));
      }
      const body = route.body ?? null;
      return Promise.resolve(
        new Response(body, { status: route.status ?? 200, headers: route.headers ?? {} }),
      );
    },
    resolve: (hostname) => Promise.resolve(hosts?.[hostname] ?? ["93.184.216.34"]),
  };
  return { network, requests };
}

/**
 * The package's injected surface: the REAL host SafeHttp guard driving a fake
 * transport/resolver, so every fetch below exercises the shipped fail-closed
 * policy with zero network.
 */
function fakeIO(
  routes: Record<string, FakeRoute>,
  hosts?: Record<string, string[]>,
): { io: WebIo; requests: RecordedRequest[] } {
  const { network, requests } = fakeNetwork(routes, hosts);
  return {
    io: {
      safeHttpGet: (request) => safeHttpGet(request, network),
      transport: network.transport,
      resolve: network.resolve,
    },
    requests,
  };
}

/** Hand-built single-page PDF containing one text object. */
function minimalPdf(text: string): Uint8Array {
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R " +
      "/Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n",
  ];
  const stream = `BT /F1 24 Tf 72 700 Td (${text}) Tj ET`;
  objects.push(`4 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`);
  objects.push("5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n");
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const object of objects) {
    offsets.push(body.length);
    body += object;
  }
  const xrefAt = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const at of offsets) body += `${String(at).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}

const ARTICLE_HTML = `<!doctype html><html><head><title>My Great Article</title></head><body>
<nav>Home | About | nav-boilerplate</nav>
<article><h1>My Great Article</h1>
<p>First paragraph with a <a href="https://example.com/x">useful link</a> and <strong>bold</strong> text.</p>
<h2>Section two</h2>
<p>${"Body sentence about interesting things. ".repeat(30)}</p>
<pre><code>const x = 1;</code></pre>
<ul><li>alpha</li><li>beta</li></ul>
</article>
<footer>Copyright footer-boilerplate 2026</footer>
</body></html>`;

const DDG_HTML = `<div class="results">
<div class="result results_links results_links_deep web-result">
  <h2 class="result__title">
    <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fguide&amp;rut=abc">Example &amp; Guide</a>
  </h2>
  <a class="result__snippet" href="//duckduckgo.com/l/?uddg=x">Best <b>guide</b> to examples.</a>
</div>
<div class="result result--ad">
  <a rel="nofollow" class="result__a" href="https://duckduckgo.com/y.js?ad_provider=x">Sponsored Thing</a>
  <a class="result__snippet" href="#">Buy now.</a>
</div>
<div class="result results_links results_links_deep web-result">
  <a rel="nofollow" class="result__a" href="https://direct.example/page">Direct Result</a>
  <a class="result__snippet" href="#">Second snippet.</a>
</div>
</div>`;

/** The lite endpoint quotes attributes with apostrophes and lays results out as a table. */
const DDG_LITE_HTML = `<html><body><table>
<tr><td><a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fone.example%2Fa&amp;rut=z" class='result-link'>Lite One</a></td></tr>
<tr><td class='result-snippet'>First lite snippet.</td></tr>
<tr><td><a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Ftwo.example%2Fb" class='result-link'>Lite Two</a></td></tr>
<tr><td class='result-snippet'>Second lite snippet.</td></tr>
</table></body></html>`;

/** Mojeek wraps each result title in a heading; bare anchors are navigation. */
const MOJEEK_HTML = `<html><body>
<a href="https://www.mojeek.com/preferences">Preferences</a>
<ul class="results-standard">
<li><h2><a href="https://one.example/m" title="one">Mojeek One</a></h2><p class="s">A snippet.</p></li>
<li><h2><a href="https://two.example/m">Mojeek Two</a></h2></li>
<li><h2><a href="/internal/path">Relative Thing</a></h2></li>
</ul></body></html>`;

// ---------------------------------------------------------------------------
// SSRF policy
// ---------------------------------------------------------------------------

describe("sypi-web ssrf", () => {
  // Driven through the REAL host SafeHttp guard over an injected transport:
  // the fake io's safeHttpGet IS safeHttpGet, so these exercise the shipped
  // fail-closed policy (scheme, literals, DNS rebinding, redirect revalidation).

  it("denies non-http(s) schemes", async () => {
    const { io, requests } = fakeIO({});
    for (const raw of ["ftp://example.com/file", "file:///etc/passwd", "gopher://example.com/"]) {
      await expect(
        io.safeHttpGet({ url: raw, headers: {}, maxBytes: 1_000_000 }),
        raw,
      ).rejects.toThrow(SafeHttpError);
    }
    expect(requests).toHaveLength(0); // refused before any request went out
  });

  it("blocks loopback, private, link-local and metadata literals", async () => {
    const { io, requests } = fakeIO({});
    for (const raw of [
      "http://127.0.0.1/",
      "http://127.8.9.1/",
      "http://localhost:8080/",
      "http://api.localhost/",
      "http://10.1.2.3/",
      "http://172.16.0.1/",
      "http://172.31.255.255/",
      "http://192.168.1.1/",
      "http://169.254.169.254/latest/meta-data/",
      "http://0.0.0.0/",
      "http://[::1]/",
      "http://[fe80::1]/",
      "http://[fc00::1]/",
      "http://[fd12:3456::1]/",
      "http://[::ffff:10.0.0.1]/",
    ]) {
      await expect(
        io.safeHttpGet({ url: raw, headers: {}, maxBytes: 1_000_000 }),
        raw,
      ).rejects.toThrow(SafeHttpError);
    }
    expect(requests).toHaveLength(0);
  });

  it("allows public addresses and hostnames statically", async () => {
    const allowed = [
      "https://example.com/page",
      "http://172.32.0.1/",
      "http://8.8.8.8/",
      "http://[2606:4700::1111]/",
    ];
    const { io } = fakeIO(Object.fromEntries(allowed.map((url) => [url, { body: "ok" }])));
    for (const raw of allowed) {
      await expect(
        io.safeHttpGet({ url: raw, headers: {}, maxBytes: 1_000_000 }),
        raw,
      ).resolves.toMatchObject({
        status: 200,
      });
    }
  });

  it("re-validates after DNS resolution (rebinding defense)", async () => {
    const { io } = fakeIO({}, { "internal.example": ["10.0.0.5"] });
    await expect(
      io.safeHttpGet({ url: "http://internal.example/", headers: {}, maxBytes: 1_000_000 }),
    ).rejects.toThrow(SafeHttpError);
    // even one private address among public ones is a refusal
    const mixed = fakeIO({}, { "mixed.example": ["93.184.216.34", "192.168.0.1"] });
    await expect(
      mixed.io.safeHttpGet({ url: "http://mixed.example/", headers: {}, maxBytes: 1_000_000 }),
    ).rejects.toThrow(SafeHttpError);
  });

  it("re-validates every redirect hop", async () => {
    const toLoopback = fakeIO({
      "https://ok.example/": { status: 302, headers: { location: "http://127.0.0.1/admin" } },
    });
    await expect(
      toLoopback.io.safeHttpGet({ url: "https://ok.example/", headers: {}, maxBytes: 1_000_000 }),
    ).rejects.toThrow(SafeHttpError);

    const toPrivateDns = fakeIO(
      {
        "https://ok.example/": { status: 301, headers: { location: "https://internal.example/" } },
      },
      { "ok.example": ["93.184.216.34"], "internal.example": ["10.0.0.5"] },
    );
    await expect(
      toPrivateDns.io.safeHttpGet({ url: "https://ok.example/", headers: {}, maxBytes: 1_000_000 }),
    ).rejects.toThrow(SafeHttpError);

    const toScheme = fakeIO({
      "https://ok.example/": { status: 302, headers: { location: "ftp://evil.example/" } },
    });
    await expect(
      toScheme.io.safeHttpGet({ url: "https://ok.example/", headers: {}, maxBytes: 1_000_000 }),
    ).rejects.toThrow(SafeHttpError);
  });

  it("follows validated redirects and caps the hop count", async () => {
    const { io, requests } = fakeIO({
      "https://a.example/": { status: 301, headers: { location: "https://b.example/final" } },
      "https://b.example/final": { body: "made it" },
    });
    const result = await io.safeHttpGet({
      url: "https://a.example/",
      headers: {},
      maxBytes: 1_000_000,
    });
    expect(result.url).toBe("https://b.example/final");
    expect(new TextDecoder().decode(result.body)).toBe("made it");
    expect(requests).toHaveLength(2);

    const loop = fakeIO({
      "https://loop.example/": { status: 302, headers: { location: "https://loop.example/" } },
    });
    await expect(
      loop.io.safeHttpGet({ url: "https://loop.example/", headers: {}, maxBytes: 1_000_000 }),
    ).rejects.toThrow(`more than ${MAX_SAFE_HTTP_REDIRECTS} redirects`);
  });

  it("rejects garbage URLs", async () => {
    const { io } = fakeIO({});
    await expect(
      io.safeHttpGet({ url: "not a url", headers: {}, maxBytes: 1_000_000 }),
    ).rejects.toThrow(SafeHttpError);
  });
});

// ---------------------------------------------------------------------------
// Markdown rendering
// ---------------------------------------------------------------------------

describe("sypi-web markdown", () => {
  it("converts cleaned HTML to compact markdown", () => {
    const md = htmlToMarkdown(
      '<h2>Head</h2><p>Text with <a href="https://x.example/">link</a> and <strong>bold</strong>.</p>' +
        "<ul><li>one</li><li>two</li></ul><pre><code>a &amp;&amp; b</code></pre>",
    );
    expect(md).toContain("## Head");
    expect(md).toContain("[link](https://x.example/)");
    expect(md).toContain("**bold**");
    expect(md).toContain("- one");
    expect(md).toContain("```\na && b\n```");
    expect(md).not.toContain("<");
  });

  it("decodes entities and caps length with a marker", () => {
    // &#x2192; (→) rather than a pictograph: still exercises hex entities.
    expect(decodeEntities("&lt;a&gt; &amp; &#189; &#x2192;")).toBe("<a> & ½ →");
    const capped = capChars("x".repeat(100), 10);
    expect(capped.truncated).toBe(true);
    expect(capped.totalChars).toBe(100);
    expect(capped.text).toContain("showing 10 of 100 chars");
    expect(capChars("short", 10)).toEqual({ text: "short", truncated: false, totalChars: 5 });
  });
});

// ---------------------------------------------------------------------------
// Fetch pipeline (HTML, PDF, text, caps, honest UA)
// ---------------------------------------------------------------------------

describe("sypi-web fetch pipeline", () => {
  it("turns an HTML page into boilerplate-free markdown", async () => {
    const { io, requests } = fakeIO({
      "https://site.example/post": {
        headers: { "content-type": "text/html; charset=utf-8" },
        body: ARTICLE_HTML,
      },
    });
    const page = await fetchPage("https://site.example/post", DEFAULT_MAX_CHARS, io);
    expect(page.contentType).toBe("html");
    expect(page.markdown).toContain("# My Great Article");
    expect(page.markdown).toContain("https://site.example/post");
    expect(page.markdown).toContain("[useful link](https://example.com/x)");
    expect(page.markdown).toContain("**bold**");
    expect(page.markdown).not.toContain("nav-boilerplate");
    expect(page.markdown).not.toContain("footer-boilerplate");
    // honest identity: truthfully sypi-web, impersonating nobody
    expect(requests[0]?.headers["user-agent"]).toBe(USER_AGENT);
    expect(USER_AGENT.startsWith("sypi-web")).toBe(true);
    // No version segment to go stale against package.json.
    expect(USER_AGENT).not.toMatch(/\d+\.\d+/u);
    expect(USER_AGENT).not.toContain("personal Pi");
    expect(USER_AGENT).not.toContain("Mozilla");
    expect(baseHeaders()["user-agent"]).toBe(USER_AGENT);
  });

  it("caps HTML output at maxChars", async () => {
    const { io } = fakeIO({
      "https://site.example/post": { headers: { "content-type": "text/html" }, body: ARTICLE_HTML },
    });
    const page = await fetchPage("https://site.example/post", 200, io);
    expect(page.truncated).toBe(true);
    expect(page.markdown).toContain("refetch with a higher maxChars");
  });

  it("extracts text from a PDF", async () => {
    const { io } = fakeIO({
      "https://site.example/doc.pdf": {
        headers: { "content-type": "application/pdf" },
        body: minimalPdf("Hello PDF"),
      },
    });
    const page = await fetchPage("https://site.example/doc.pdf", DEFAULT_MAX_CHARS, io);
    expect(page.contentType).toBe("pdf");
    expect(page.markdown).toContain("Hello PDF");
    expect(page.markdown).toContain("1 page");
  });

  it("passes plain text through squeezed", async () => {
    const { io } = fakeIO({
      "https://site.example/robots.txt": {
        headers: { "content-type": "text/plain" },
        body: "User-agent: *\n\n\n\nDisallow:   /private\n",
      },
    });
    const page = await fetchPage("https://site.example/robots.txt", DEFAULT_MAX_CHARS, io);
    expect(page.contentType).toBe("text");
    expect(page.markdown).toContain("Disallow: /private");
  });

  it("throws on HTTP errors", async () => {
    const { io } = fakeIO({ "https://site.example/gone": { status: 404, body: "nope" } });
    await expect(fetchPage("https://site.example/gone", DEFAULT_MAX_CHARS, io)).rejects.toThrow(
      "HTTP 404",
    );
  });

  it("refuses an oversized streamed response before buffering", async () => {
    const { io } = fakeIO({
      "https://site.example/huge": { body: new Uint8Array(MAX_FETCH_BYTES + 1) },
    });
    await expect(fetchPage("https://site.example/huge", DEFAULT_MAX_CHARS, io)).rejects.toThrow(
      `blocked: response exceeds ${MAX_FETCH_BYTES} byte cap`,
    );
  });
});

// ---------------------------------------------------------------------------
// Search backends
// ---------------------------------------------------------------------------

describe("sypi-web search", () => {
  it("parses DDG results, decodes uddg redirects, and drops ads", () => {
    const items = parseDdgHtml(DDG_HTML, 5);
    expect(items).toHaveLength(2);
    expect(items[0]).toEqual({
      title: "Example & Guide",
      url: "https://example.com/guide",
      snippet: "Best guide to examples.",
    });
    expect(items[1]?.url).toBe("https://direct.example/page");
    expect(parseDdgHtml(DDG_HTML, 1)).toHaveLength(1);
    expect(parseDdgHtml("<html>anomaly page</html>", 5)).toHaveLength(0);
  });

  it("drops DDG redirects to non-http schemes", () => {
    const html =
      '<a class="result__a" href="https://duckduckgo.com/l/?uddg=file%3A%2F%2F%2Fetc%2Fpasswd">' +
      "Local file</a>";
    expect(parseDdgHtml(html, 5)).toEqual([]);
  });

  it("queries a local SearXNG instance when selected", async () => {
    const { io, requests } = fakeIO({
      "http://127.0.0.1:8888/search?q=pi+agent&format=json": {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          results: [
            { url: "https://a.example/", title: "A", content: "first" },
            { url: "https://b.example/", title: "B" },
            { bogus: true },
          ],
        }),
      },
    });
    const items = await searxngSearch("pi agent", 5, "http://127.0.0.1:8888", io);
    expect(items).toEqual([
      { title: "A", url: "https://a.example/", snippet: "first" },
      { title: "B", url: "https://b.example/", snippet: "" },
    ]);
    expect(requests[0]?.url).toContain("format=json");
  });

  it("maps SearXNG 403 to the settings.yml json-format gate", async () => {
    const { io } = fakeIO({
      "http://127.0.0.1:8888/search?q=x&format=json": { status: 403, body: "" },
    });
    await expect(searxngSearch("x", 5, "http://127.0.0.1:8888", io)).rejects.toThrow(
      "search.formats",
    );
    await expect(searxngSearch("x", 5, "http://127.0.0.1:8888", io)).rejects.toThrow("403");
    expect(searxngHttpError("http://127.0.0.1:8888/", 403)).toContain("search.formats");
  });

  it("maps SearXNG 429 to the limiter window, not a generic rate-limit", async () => {
    const { io } = fakeIO({
      "http://127.0.0.1:8888/search?q=x&format=json": { status: 429, body: "" },
    });
    await expect(searxngSearch("x", 5, "http://127.0.0.1:8888", io)).rejects.toThrow(
      "server.limiter",
    );
    await expect(searxngSearch("x", 5, "http://127.0.0.1:8888", io)).rejects.toThrow("4");
    expect(searxngHttpError("http://127.0.0.1:8888/", 429)).toContain("server.limiter");
  });

  it("explains a non-JSON SearXNG 200 response as a formats-gate miss", async () => {
    const { io } = fakeIO({
      "http://127.0.0.1:8888/search?q=x&format=json": {
        headers: { "content-type": "text/html" },
        body: "<html><body>SearXNG</body></html>",
      },
    });
    await expect(searxngSearch("x", 5, "http://127.0.0.1:8888", io)).rejects.toThrow(
      "did not return JSON",
    );
    await expect(searxngSearch("x", 5, "http://127.0.0.1:8888", io)).rejects.toThrow(
      "search.formats",
    );
  });

  it("sends the SearXNG JSON API request shape and normalizes a trailing-slash base URL", async () => {
    const { io, requests } = fakeIO({
      "http://127.0.0.1:8888/search?q=pi+agent&format=json": {
        body: JSON.stringify({ results: [] }),
      },
    });
    await searxngSearch("pi agent", 5, "http://127.0.0.1:8888/", io);
    expect(requests[0]?.url).toBe("http://127.0.0.1:8888/search?q=pi+agent&format=json");
    expect(requests[0]?.method).toBe("GET");
    expect(requests[0]?.headers["accept"]).toBe("application/json");
    expect(searxngHttpError("http://127.0.0.1:8888/", 503)).toContain("503");
  });

  it("formats results compactly and explains empty results", () => {
    const text = formatResults([{ title: "T", url: "https://u.example/", snippet: "s" }]);
    expect(text).toBe("1. T — https://u.example/\n   s");
    expect(formatResults([])).toContain("no results");
  });

  it("parses the lite endpoint's apostrophe-quoted result table", () => {
    const items = parseDdgLiteHtml(DDG_LITE_HTML, 5);
    expect(items).toEqual([
      { title: "Lite One", url: "https://one.example/a", snippet: "First lite snippet." },
      { title: "Lite Two", url: "https://two.example/b", snippet: "Second lite snippet." },
    ]);
    expect(parseDdgLiteHtml(DDG_LITE_HTML, 1)).toHaveLength(1);
  });

  it("parses Mojeek's heading-wrapped results and skips its navigation links", () => {
    const items = parseMojeekHtml(MOJEEK_HTML, 5);
    expect(items).toEqual([
      { title: "Mojeek One", url: "https://one.example/m", snippet: "A snippet." },
      { title: "Mojeek Two", url: "https://two.example/m", snippet: "" },
    ]);
  });

  it("reports an anti-bot page as a refusal, not as an empty result", async () => {
    const { io } = fakeIO({
      "https://html.duckduckgo.com/html/?q=x": {
        headers: { "content-type": "text/html" },
        body: "<html><body><h1>Just a moment...</h1>Verify you are human</body></html>",
      },
    });
    await expect(ddgSearch("x", 5, io)).rejects.toBeInstanceOf(SearchBlockedError);
    await expect(ddgSearch("x", 5, io)).rejects.toThrow("anti-bot");
  });

  it("does not read a block marker inside real results as a block", async () => {
    // A search FOR the marker word returns pages containing it; only a
    // zero-result page is a candidate block.
    const { io } = fakeIO({
      "https://html.duckduckgo.com/html/?q=captcha": {
        headers: { "content-type": "text/html" },
        body: DDG_HTML,
      },
    });
    await expect(ddgSearch("captcha", 5, io)).resolves.toHaveLength(2);
  });

  it("reports a genuinely empty result page as empty, not as a block", async () => {
    const { io } = fakeIO({
      "https://html.duckduckgo.com/html/?q=x": {
        headers: { "content-type": "text/html" },
        body: "<html><body>No results found for that query.</body></html>",
      },
    });
    await expect(ddgSearch("x", 5, io)).resolves.toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The search chain
// ---------------------------------------------------------------------------

const HIT = { title: "T", url: "https://u.example/", snippet: "" };

function leg(backend: string, run: ChainEntry["run"]): ChainEntry {
  return { backend, run };
}

describe("sypi-web search chain", () => {
  it("returns the first leg that produces results", async () => {
    const tried: string[] = [];
    const result = await runSearchChain([
      leg("a", () => {
        tried.push("a");
        return Promise.reject(new Error("blocked"));
      }),
      leg("b", () => {
        tried.push("b");
        return Promise.resolve([HIT]);
      }),
      leg("c", () => {
        tried.push("c");
        return Promise.resolve([HIT]);
      }),
    ]);
    expect(result.backend).toBe("b");
    expect(result.misses).toEqual([{ backend: "a", reason: "blocked" }]);
    expect(tried).toEqual(["a", "b"]); // the winning leg stops the chain
  });

  it("treats an empty answer as a miss, because a soft block looks exactly like one", async () => {
    const result = await runSearchChain([
      leg("a", () => Promise.resolve([])),
      leg("b", () => Promise.resolve([HIT])),
    ]);
    expect(result.backend).toBe("b");
    expect(result.misses).toEqual([{ backend: "a", reason: "no results" }]);
  });

  it("fails with every reason rather than an empty result", async () => {
    const error = await runSearchChain([
      leg("a", () => Promise.reject(new Error("HTTP 429"))),
      leg("b", () => Promise.resolve([])),
    ]).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SearchChainError);
    expect((error as SearchChainError).message).toContain("a: HTTP 429");
    expect((error as SearchChainError).message).toContain("b: no results");
  });

  it("says so when the configured chain is empty", async () => {
    await expect(runSearchChain([])).rejects.toThrow("configured chain is empty");
  });

  it("stops on abort instead of working through the remaining legs", async () => {
    const controller = new AbortController();
    const tried: string[] = [];
    const error = await runSearchChain(
      [
        leg("a", () => {
          tried.push("a");
          controller.abort();
          return Promise.reject(new Error("cancelled"));
        }),
        leg("b", () => {
          tried.push("b");
          return Promise.resolve([HIT]);
        }),
      ],
      controller.signal,
    ).catch((caught: unknown) => caught);
    expect((error as Error).message).toBe("cancelled");
    expect(tried).toEqual(["a"]);
  });
});

// ---------------------------------------------------------------------------
// The provider-native leg
// ---------------------------------------------------------------------------

const ANTHROPIC_ACCESS: NativeSearchAccess = {
  provider: "anthropic",
  api: "anthropic-messages",
  modelId: "claude-test",
  baseUrl: "https://api.example",
  apiKey: "k",
  oauth: false,
};

describe("sypi-web provider-native search", () => {
  it("refuses without a model, provider row, or matching API", () => {
    expect(nativeSearchRefusal(undefined)).toContain("no active model");
    expect(nativeSearchRefusal({ ...ANTHROPIC_ACCESS, provider: "deepseek" })).toContain(
      "no native search",
    );
    expect(nativeSearchRefusal({ ...ANTHROPIC_ACCESS, api: "openai-completions" })).toContain(
      "no native search",
    );
    expect(nativeSearchRefusal({ ...ANTHROPIC_ACCESS, api: "" })).toContain("no API shape");
  });

  it("never reuses a subscription credential for a side request", () => {
    expect(nativeSearchRefusal({ ...ANTHROPIC_ACCESS, oauth: true })).toContain("subscription");
    expect(nativeSearchRefusal({ ...ANTHROPIC_ACCESS, apiKey: undefined })).toContain(
      "no anthropic API credential",
    );
  });

  it("asks each provider on its own wire shape and reads its result list", async () => {
    const { io, requests } = fakeIO({
      "https://api.example/v1/messages": {
        body: JSON.stringify({
          content: [
            { type: "text", text: "summary" },
            {
              type: "web_search_tool_result",
              content: [
                { type: "web_search_result", title: "A", url: "https://a.example/" },
                { type: "web_search_result", url: "https://b.example/" },
                { type: "other" },
              ],
            },
          ],
        }),
      },
      "https://oai.example/responses": {
        body: JSON.stringify({
          output: [
            { type: "web_search_call" },
            {
              type: "message",
              content: [
                {
                  annotations: [
                    { type: "url_citation", title: "C", url: "https://c.example/" },
                    { type: "file_citation", url: "https://skip.example/" },
                  ],
                },
              ],
            },
          ],
        }),
      },
      "https://g.example/v1beta/models/gemini-test:generateContent": {
        body: JSON.stringify({
          candidates: [
            {
              groundingMetadata: {
                groundingChunks: [
                  { web: { uri: "https://d.example/", title: "D" } },
                  { retrievedContext: {} },
                ],
              },
            },
          ],
        }),
      },
    });

    expect(await nativeSearch("q", 5, ANTHROPIC_ACCESS, io)).toEqual([
      { title: "A", url: "https://a.example/", snippet: "" },
      { title: "https://b.example/", url: "https://b.example/", snippet: "" },
    ]);
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.headers["x-api-key"]).toBe("k");
    expect(requests[0]?.body).toContain("web_search_20250305");

    expect(
      await nativeSearch(
        "q",
        5,
        {
          provider: "openai",
          api: "openai-responses",
          modelId: "gpt-test",
          baseUrl: "https://oai.example/",
          apiKey: "k2",
          oauth: false,
        },
        io,
      ),
    ).toEqual([{ title: "C", url: "https://c.example/", snippet: "" }]);
    expect(requests[1]?.headers["authorization"]).toBe("Bearer k2");

    expect(
      await nativeSearch(
        "q",
        5,
        {
          provider: "google",
          api: "google-generative-ai",
          modelId: "gemini-test",
          baseUrl: "https://g.example",
          apiKey: "k3",
          oauth: false,
        },
        io,
      ),
    ).toEqual([{ title: "D", url: "https://d.example/", snippet: "" }]);
    expect(requests[2]?.headers["x-goog-api-key"]).toBe("k3");
  });

  it("fails the leg on an HTTP error rather than returning nothing", async () => {
    const { io } = fakeIO({ "https://api.example/v1/messages": { status: 401, body: "nope" } });
    await expect(nativeSearch("q", 5, ANTHROPIC_ACCESS, io)).rejects.toThrow("HTTP 401");
  });

  it("carries no key slot of its own — every spec is fed the model credential", () => {
    for (const spec of NATIVE_SEARCH_SPECS) {
      expect(JSON.stringify(spec.headers("SENTINEL"))).toContain("SENTINEL");
    }
  });

  it("does not touch the credential store for a provider with no native search", async () => {
    let asked = 0;
    const registry = {
      isUsingOAuth: (): boolean => {
        asked += 1;
        return false;
      },
      getApiKeyAndHeaders: (): Promise<{ ok: true }> => {
        asked += 1;
        return Promise.resolve({ ok: true });
      },
    };
    const access = await nativeAccess({
      model: { provider: "deepseek", api: "openai-completions", id: "m", baseUrl: "https://x" },
      modelRegistry: registry,
    } as unknown as Parameters<typeof nativeAccess>[0]);
    expect(asked).toBe(0);
    expect(access?.apiKey).toBeUndefined();
    expect(nativeSearchRefusal(access)).toContain("no native search");
  });

  it("falls from the declared cheap OpenRouter model to the injected keyless leg", async () => {
    let credentialLookups = 0;
    const access = await nativeAccess({
      model: {
        provider: "openrouter",
        api: "openai-completions",
        id: "deepseek/deepseek-v4-flash",
        baseUrl: "https://openrouter.ai/api/v1",
      },
      modelRegistry: {
        isUsingOAuth: (): boolean => {
          credentialLookups += 1;
          return false;
        },
        getApiKeyAndHeaders: (): Promise<{ ok: true }> => {
          credentialLookups += 1;
          return Promise.resolve({ ok: true });
        },
      },
    } as unknown as Parameters<typeof nativeAccess>[0]);
    const refusal = nativeSearchRefusal(access);
    const { io, requests } = fakeIO({
      "https://html.duckduckgo.com/html/?q=cheap%20model": {
        headers: { "content-type": "text/html" },
        body: DDG_HTML,
      },
    });

    const result = await runSearchChain([
      leg("native", () => Promise.reject(new Error(refusal))),
      leg("ddg", () => ddgSearch("cheap model", 5, io)),
    ]);

    expect(refusal).toContain("provider openrouter has no native search");
    expect(credentialLookups).toBe(0);
    expect(result.backend).toBe("ddg");
    expect(result.misses).toEqual([{ backend: "native", reason: refusal }]);
    expect(requests.map((request) => request.url)).toEqual([
      "https://html.duckduckgo.com/html/?q=cheap%20model",
    ]);
  });

  it("reports a subscription credential as such instead of resolving a key", async () => {
    const access = await nativeAccess({
      model: {
        provider: "anthropic",
        api: "anthropic-messages",
        id: "m",
        baseUrl: "https://api.example",
      },
      modelRegistry: {
        isUsingOAuth: (): boolean => true,
        getApiKeyAndHeaders: (): never => {
          throw new Error("must not be called");
        },
      },
    } as unknown as Parameters<typeof nativeAccess>[0]);
    expect(access?.oauth).toBe(true);
    expect(nativeSearchRefusal(access)).toContain("subscription");
  });

  it("has no access at all when the host exposes no model", async () => {
    expect(await nativeAccess({})).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Config + tool wiring (temp PI_CODING_AGENT_DIR via the harness)
// ---------------------------------------------------------------------------

describe("sypi-web config", () => {
  it("defaults to plain fetch + the keyless search chain without settings", () => {
    expect(webConfig(undefined)).toEqual({
      fetchBackend: "plain",
      searchChain: DEFAULT_SEARCH_CHAIN,
    });
    // Nothing self-hosted is assumed, and nothing in the default chain has a key slot.
    expect(DEFAULT_SEARCH_CHAIN).not.toContain("searxng");
    expect(DEFAULT_SEARCH_CHAIN).not.toContain("crawl4ai");
  });

  it("keeps default web behavior independent of missing Crawl4AI", async () => {
    const h = createHarness();
    const { io } = fakeIO({
      "https://site.example/post": {
        headers: { "content-type": "text/html" },
        body: ARTICLE_HTML,
      },
      "https://html.duckduckgo.com/html/?q=pi%20agent": {
        headers: { "content-type": "text/html" },
        body: DDG_HTML,
      },
    });
    let provisionCalls = 0;
    const crawler = new Crawl4aiManager({
      isInstalled: () => false,
      provision: async () => {
        provisionCalls += 1;
      },
    });
    registerWeb(h.pi, io, crawler);

    const fetched = await h.callTool("web", { op: "fetch", url: "https://site.example/post" });
    const searched = await h.callTool("web", { op: "search", query: "pi agent" });

    expect(fetched.isError).toBeFalsy();
    expect(searched.isError).toBeFalsy();
    expect(provisionCalls).toBe(0);
    expect(crawler.running).toBe(false);
  });

  it("reads backend selection (never keys) from host-resolved settings", () => {
    const config = webConfig({
      searchBackend: "searxng",
      searxngUrl: "http://127.0.0.1:8888",
    });
    expect(config.searxngUrl).toBe("http://127.0.0.1:8888");
    expect(config.searchChain).toEqual(["searxng"]);
    expect(config.fetchBackend).toBe("plain");
  });

  it("falls back to the pinned backend when every searchChain name is unrecognised", () => {
    const config = webConfig({ searchChain: ["bing"], searchBackend: "searxng" });
    // Never the public default: the user declined it by naming engines.
    expect(config.searchChain).toEqual(["searxng"]);
  });

  it("pins the chain to one backend when the profile names one", () => {
    // A chosen engine is not silently topped up with public endpoints the user declined.
    expect(webConfig({ searchBackend: "searxng" }).searchChain).toEqual(["searxng"]);
  });

  it("takes an explicit chain in order and drops unknown names", () => {
    expect(webConfig({ searchChain: ["mojeek", "nonsense", "ddg"] }).searchChain).toEqual([
      "mojeek",
      "ddg",
    ]);
  });

  it("falls back to the default chain when every configured name is unknown", () => {
    expect(webConfig({ searchChain: ["nope"] }).searchChain).toEqual(DEFAULT_SEARCH_CHAIN);
  });
});

describe("sypi-web tool", () => {
  it("registers exactly one tool and loads as an extension", async () => {
    const h = createHarness();
    await h.load(extension);
    expect([...h.tools.keys()]).toEqual(["web"]);
  });

  it("dispatches op:fetch and op:search through the injected transport", async () => {
    const h = createHarness();
    const { io } = fakeIO({
      "https://site.example/post": { headers: { "content-type": "text/html" }, body: ARTICLE_HTML },
      "https://html.duckduckgo.com/html/?q=pi%20agent": {
        headers: { "content-type": "text/html" },
        body: DDG_HTML,
      },
    });
    registerWeb(h.pi, io);

    const fetched = await h.callTool("web", { op: "fetch", url: "https://site.example/post" });
    expect(fetched.isError).toBeFalsy();
    expect(fetched.content[0]?.text).toContain("My Great Article");
    expect(fetched.details).toMatchObject({ op: "fetch", backend: "plain", status: 200 });

    const searched = await h.callTool("web", { op: "search", query: "pi agent" });
    expect(searched.isError).toBeFalsy();
    expect(searched.content[0]?.text).toContain("1. Example & Guide — https://example.com/guide");
    expect(searched.details).toMatchObject({ op: "search", backend: "ddg", count: 2 });
  });

  it("surfaces SSRF refusals as tool errors", async () => {
    const h = createHarness();
    const { io, requests } = fakeIO({});
    registerWeb(h.pi, io);
    const result = await h.callTool("web", {
      op: "fetch",
      url: "http://169.254.169.254/latest/meta-data/",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("blocked");
    expect(requests).toHaveLength(0); // refused before any request went out
  });

  it("errors on missing url/query", async () => {
    const h = createHarness();
    registerWeb(h.pi, fakeIO({}).io);
    expect((await h.callTool("web", { op: "fetch" })).isError).toBe(true);
    expect((await h.callTool("web", { op: "search", query: "  " })).isError).toBe(true);
  });

  it("routes search to SearXNG when the profile selects it", async () => {
    const h = createHarness();
    h.scopedSettings.set("web", {
      searchBackend: "searxng",
      searxngUrl: "http://127.0.0.1:8888",
    });
    const { io } = fakeIO({
      "http://127.0.0.1:8888/search?q=x&format=json": {
        body: JSON.stringify({ results: [{ url: "https://a.example/", title: "A" }] }),
      },
    });
    registerWeb(h.pi, io);
    const result = await h.callTool("web", { op: "search", query: "x" });
    expect(result.isError).toBeFalsy();
    expect(result.details).toMatchObject({ backend: "searxng", count: 1 });
  });

  it("fails clearly when searxng is selected without a URL", async () => {
    const h = createHarness();
    h.scopedSettings.set("web", { searchBackend: "searxng" });
    registerWeb(h.pi, fakeIO({}).io);
    const result = await h.callTool("web", { op: "search", query: "x" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("searxngUrl");
  });

  it("surfaces the SearXNG formats-gate 403 as an actionable tool error", async () => {
    const h = createHarness();
    h.scopedSettings.set("web", {
      searchBackend: "searxng",
      searxngUrl: "http://127.0.0.1:8888",
    });
    const { io } = fakeIO({
      "http://127.0.0.1:8888/search?q=x&format=json": { status: 403, body: "" },
    });
    registerWeb(h.pi, io);
    const result = await h.callTool("web", { op: "search", query: "x" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("searxng:");
    expect(result.content[0]?.text).toContain("search.formats");
  });

  it("falls through to the next keyless backend when the first is blocked", async () => {
    const h = createHarness();
    const { io, requests } = fakeIO({
      "https://html.duckduckgo.com/html/?q=x": {
        headers: { "content-type": "text/html" },
        body: "<html>Just a moment...</html>",
      },
      "https://lite.duckduckgo.com/lite/?q=x": {
        headers: { "content-type": "text/html" },
        body: DDG_LITE_HTML,
      },
    });
    registerWeb(h.pi, io);
    const result = await h.callTool("web", { op: "search", query: "x" });
    expect(result.isError).toBeFalsy();
    expect(result.details).toMatchObject({ backend: "ddg-lite", count: 2 });
    // The native leg is refused offline, so no request went to a provider.
    expect(requests.map((r) => r.url)).toEqual([
      "https://html.duckduckgo.com/html/?q=x",
      "https://lite.duckduckgo.com/lite/?q=x",
    ]);
  });

  it("names every failed backend rather than reporting no results", async () => {
    const h = createHarness();
    const blocked = { headers: { "content-type": "text/html" }, body: "<html>captcha</html>" };
    const { io } = fakeIO({
      "https://html.duckduckgo.com/html/?q=x": blocked,
      "https://lite.duckduckgo.com/lite/?q=x": blocked,
      "https://www.mojeek.com/search?q=x": { status: 429, body: "" },
    });
    registerWeb(h.pi, io);
    const result = await h.callTool("web", { op: "search", query: "x" });
    expect(result.isError).toBe(true);
    const text = result.content[0]?.text ?? "";
    expect(text).toContain("native:");
    expect(text).toContain("ddg:");
    expect(text).toContain("ddg-lite:");
    expect(text).toContain("mojeek:");
    expect(text).not.toBe("no results");
  });

  it("runs op:research through the same chain", async () => {
    const h = createHarness();
    const { io } = fakeIO({
      "https://html.duckduckgo.com/html/?q=x": { status: 500, body: "" },
      "https://lite.duckduckgo.com/lite/?q=x": {
        headers: { "content-type": "text/html" },
        body: DDG_LITE_HTML,
      },
      "https://one.example/a": { headers: { "content-type": "text/html" }, body: ARTICLE_HTML },
      "https://two.example/b": { headers: { "content-type": "text/html" }, body: ARTICLE_HTML },
    });
    registerWeb(h.pi, io);
    const result = await h.callTool("web", { op: "research", query: "x", topK: 2 });
    expect(result.isError).toBeFalsy();
    expect(result.details).toMatchObject({ backend: "ddg-lite", count: 2 });
  });
});

// ---------------------------------------------------------------------------
// Crawl4AI tier: install command, lazy spawn, idle reap, session_shutdown
// ---------------------------------------------------------------------------

interface FakeCrawlProc {
  killed: boolean;
  sent: Array<{ id: number; url: string }>;
  lineHandlers: Array<(line: string) => void>;
  exitHandlers: Array<() => void>;
  errorHandlers: Array<(error: Error) => void>;
}

/** Fake spawner: answers each request via `respond(url)`, records everything. */
function fakeCrawler(respond: (url: string) => Record<string, unknown>): {
  spawner: Crawl4aiSpawner;
  procs: FakeCrawlProc[];
} {
  const procs: FakeCrawlProc[] = [];
  const spawner: Crawl4aiSpawner = () => {
    const proc: FakeCrawlProc = {
      killed: false,
      sent: [],
      lineHandlers: [],
      exitHandlers: [],
      errorHandlers: [],
    };
    procs.push(proc);
    return {
      send: (line) => {
        const request = JSON.parse(line) as { id: number; url: string };
        proc.sent.push(request);
        queueMicrotask(() => {
          const payload = JSON.stringify({ id: request.id, ...respond(request.url) });
          for (const handler of proc.lineHandlers) handler(payload);
        });
      },
      onLine: (handler) => {
        proc.lineHandlers.push(handler);
      },
      onExit: (handler) => {
        proc.exitHandlers.push(handler);
      },
      onError: (handler) => {
        proc.errorHandlers.push(handler);
      },
      kill: () => {
        proc.killed = true;
        for (const handler of proc.exitHandlers) handler();
      },
    };
  };
  return { spawner, procs };
}

const CRAWL_OK = {
  ok: true,
  markdown: "# Crawled Page\n\nRendered body text.",
  html: "",
  status: 200,
  error: "",
};

function crawlProfile(h: ReturnType<typeof createHarness>, web: Record<string, unknown>): void {
  h.scopedSettings.set("web", web);
}

describe("sypi-web crawl4ai", () => {
  it("states the POSIX provisioning boundary and Windows remedy", () => {
    expect(crawl4aiPlatformRefusal("darwin")).toBeUndefined();
    expect(crawl4aiPlatformRefusal("linux")).toBeUndefined();
    expect(crawl4aiPlatformRefusal("win32")).toBe(
      "crawl4ai is not supported on Windows yet — use the built-in plain web backend",
    );
  });

  it("registers no slash command; provisioning is automatic, not a command", async () => {
    const h = createHarness();
    await h.load(extension);
    expect(h.commands.has("crawl4ai-install")).toBe(false);
    expect(h.commands.size).toBe(0);
    // still exactly ONE tool
    expect([...h.tools.keys()]).toEqual(["web"]);
  });

  it("refuses unmanaged external provisioning before a probe, write, or download", async () => {
    createHarness(); // temp PI_CODING_AGENT_DIR for crawl4aiPaths()
    const paths = crawl4aiPaths();
    const calls: Array<{ command: string; args: string[] }> = [];
    const exec: ExecLike = (command, args) => {
      calls.push({ command, args });
      return Promise.resolve({ stdout: "", stderr: "", code: 0 });
    };
    const notes: string[] = [];
    await expect(runCrawl4aiInstall(exec, paths, (message) => notes.push(message))).rejects.toThrow(
      "no approved versioned package",
    );
    expect(CRAWL4AI_PROVISIONING_CONTRACT).toEqual({
      revision: 1,
      managedInstall: false,
      externalInputs: "user-managed",
      updatePolicy: "no automatic package or browser update",
    });
    expect(calls).toHaveLength(0);
    expect(notes).toHaveLength(0);
    expect(existsSync(paths.ready)).toBe(false);
  });

  it("keeps partial Crawl4AI installs unavailable", () => {
    createHarness();
    const paths = crawl4aiPaths();
    mkdirSync(join(paths.venv, "bin"), { recursive: true });
    writeFileSync(paths.python, "");
    writeFileSync(paths.setup, "");
    expect(crawl4aiInstalled()).toBe(false);
    writeFileSync(paths.ready, "");
    expect(crawl4aiInstalled()).toBe(true);
  });

  it("leaves user-managed readiness untouched when managed provisioning is refused", async () => {
    createHarness();
    const paths = crawl4aiPaths();
    mkdirSync(join(paths.venv, "bin"), { recursive: true });
    writeFileSync(paths.python, "");
    writeFileSync(paths.setup, "");
    writeFileSync(paths.ready, "");
    expect(crawl4aiInstalled()).toBe(true);

    await expect(
      runCrawl4aiInstall(
        () => Promise.resolve({ stdout: "", stderr: "", code: 0 }),
        paths,
        () => {},
      ),
    ).rejects.toThrow("managed provisioning is unavailable");

    expect(existsSync(paths.python)).toBe(true);
    expect(existsSync(paths.setup)).toBe(true);
    expect(existsSync(paths.ready)).toBe(true);
    expect(crawl4aiInstalled()).toBe(true);
  });

  it("refuses an unsupported platform before approval or provisioning", async () => {
    let approved = false;
    let provisioned = false;
    const crawler = new Crawl4aiManager({
      isInstalled: () => false,
      platformRefusal: () =>
        "crawl4ai is not supported on Windows yet — use the built-in plain web backend",
      provision: async () => {
        provisioned = true;
      },
    });

    await expect(
      crawler.ensureProvisioned(
        () => Promise.resolve({ stdout: "", stderr: "", code: 0 }),
        () => {},
        async () => {
          approved = true;
          return undefined;
        },
      ),
    ).rejects.toThrow("not supported on Windows yet");

    expect(approved).toBe(false);
    expect(provisioned).toBe(false);
  });

  it("spawns lazily on a Crawl4AI-tier call only, then reuses the process", async () => {
    const h = createHarness();
    crawlProfile(h, { fetchBackend: "crawl4ai" });
    const { spawner, procs } = fakeCrawler(() => CRAWL_OK);
    const crawler = new Crawl4aiManager({ spawner, isInstalled: () => true, idleTtlMs: 60_000 });
    const { io } = fakeIO({
      "https://html.duckduckgo.com/html/?q=pi%20agent": {
        headers: { "content-type": "text/html" },
        body: DDG_HTML,
      },
    });
    registerWeb(h.pi, io, crawler);

    // default tier (ddg search) never launches the crawler
    const searched = await h.callTool("web", { op: "search", query: "pi agent" });
    expect(searched.isError).toBeFalsy();
    expect(procs).toHaveLength(0);

    const first = await h.callTool("web", { op: "fetch", url: "https://js-heavy.example/app" });
    expect(first.isError).toBeFalsy();
    expect(first.content[0]?.text).toContain("Crawled Page");
    expect(first.details).toMatchObject({ op: "fetch", backend: "crawl4ai", status: 200 });
    expect(procs).toHaveLength(1);

    const second = await h.callTool("web", { op: "fetch", url: "https://js-heavy.example/two" });
    expect(second.isError).toBeFalsy();
    expect(procs).toHaveLength(1); // warm process reused, no respawn
    expect(procs[0]?.sent).toHaveLength(2);
    crawler.shutdown();
  });

  it("runs a Crawl4AI-driven SERP when the profile selects it", async () => {
    const h = createHarness();
    crawlProfile(h, { searchBackend: "crawl4ai" });
    const { spawner, procs } = fakeCrawler(() => ({ ...CRAWL_OK, markdown: "", html: DDG_HTML }));
    const crawler = new Crawl4aiManager({ spawner, isInstalled: () => true, idleTtlMs: 60_000 });
    registerWeb(h.pi, fakeIO({}).io, crawler);
    const result = await h.callTool("web", { op: "search", query: "pi agent" });
    expect(result.isError).toBeFalsy();
    expect(result.details).toMatchObject({ op: "search", backend: "crawl4ai", count: 2 });
    expect(result.content[0]?.text).toContain("https://example.com/guide");
    expect(procs[0]?.sent[0]?.url).toContain("html.duckduckgo.com");
    crawler.shutdown();
  });

  it("reaps the crawler after the idle TTL, no persistent daemon", async () => {
    createHarness();
    const { spawner, procs } = fakeCrawler(() => CRAWL_OK);
    const crawler = new Crawl4aiManager({ spawner, isInstalled: () => true, idleTtlMs: 20 });
    await crawler.crawl("https://js-heavy.example/app");
    expect(crawler.running).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(procs[0]?.killed).toBe(true);
    expect(crawler.running).toBe(false);
  });

  it("reaps the crawler on session_shutdown", async () => {
    const h = createHarness();
    crawlProfile(h, { fetchBackend: "crawl4ai" });
    const { spawner, procs } = fakeCrawler(() => CRAWL_OK);
    const crawler = new Crawl4aiManager({ spawner, isInstalled: () => true, idleTtlMs: 60_000 });
    registerWeb(h.pi, fakeIO({}).io, crawler);
    await h.callTool("web", { op: "fetch", url: "https://js-heavy.example/app" });
    expect(crawler.running).toBe(true);
    await h.emit("session_shutdown", { type: "session_shutdown" });
    expect(procs[0]?.killed).toBe(true);
    expect(crawler.running).toBe(false);
  });

  it("runs an injected approved provisioner inline on the first crawl4ai call, then skips", async () => {
    const h = createHarness();
    crawlProfile(h, { fetchBackend: "crawl4ai" });
    let installed = false;
    let provisionCalls = 0;
    const { spawner, procs } = fakeCrawler(() => CRAWL_OK);
    const crawler = new Crawl4aiManager({
      spawner,
      isInstalled: () => installed,
      idleTtlMs: 60_000,
      provision: async () => {
        provisionCalls += 1;
        installed = true;
      },
    });
    registerWeb(h.pi, fakeIO({}).io, crawler);

    const first = await h.callTool("web", { op: "fetch", url: "https://js-heavy.example/app" });
    expect(first.isError).toBeFalsy();
    expect(first.content[0]?.text).toContain("Crawled Page");
    expect(provisionCalls).toBe(1);
    expect(procs).toHaveLength(1); // crawler spawns only AFTER provisioning
    // the one-time headline surfaced to the user
    expect(h.notifications.some((note) => note.message.includes("provisioning crawl4ai"))).toBe(
      true,
    );
    const second = await h.callTool("web", { op: "fetch", url: "https://js-heavy.example/two" });
    expect(second.isError).toBeFalsy();
    expect(procs).toHaveLength(1); // warm crawler reused; install NOT repeated
    expect(procs[0]?.sent).toHaveLength(2);
    expect(provisionCalls).toBe(1); // provisioning did not re-run
    crawler.shutdown();
  });

  it("requires human approval before an injected Crawl4AI provisioner runs", async () => {
    const h = createHarness();
    h.queueConfirm(false);
    crawlProfile(h, { fetchBackend: "crawl4ai" });
    let provisionCalls = 0;
    const { spawner, procs } = fakeCrawler(() => CRAWL_OK);
    const crawler = new Crawl4aiManager({
      spawner,
      isInstalled: () => false,
      provision: async () => {
        provisionCalls += 1;
      },
    });
    registerWeb(h.pi, fakeIO({}).io, crawler);

    const result = await h.callTool("web", { op: "fetch", url: "https://js-heavy.example/app" });

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("requires explicit acceptance");
    expect(provisionCalls).toBe(0);
    expect(procs).toHaveLength(0);
    expect(h.notifications).toHaveLength(0);
    expect(existsSync(join(h.home, "web"))).toBe(false);
    expect(h.confirmations).toEqual([
      {
        title: "install crawl4ai?",
        message: expect.stringContaining("Playwright browser"),
      },
    ]);
    const disclosure = h.confirmations[0]?.message ?? "";
    expect(disclosure.toLowerCase()).toContain("no account or api key");
    for (const requirement of CRAWL4AI_REQUIREMENTS) expect(disclosure).toContain(requirement);
  });

  it("refuses altered consent before any Crawl4AI materialization", async () => {
    createHarness();
    let provisionCalls = 0;
    let notifications = 0;
    const crawler = new Crawl4aiManager({
      isInstalled: () => false,
      provision: async () => {
        provisionCalls += 1;
      },
    });

    await expect(
      crawler.ensureProvisioned(
        () => {
          throw new Error("must not probe Python before valid consent");
        },
        () => {
          notifications += 1;
        },
        async (disclosure) => ({
          disclosure: { ...disclosure, requirements: disclosure.requirements.slice(1) },
          accepted: true,
        }),
      ),
    ).rejects.toThrow("requires explicit acceptance");

    expect(provisionCalls).toBe(0);
    expect(notifications).toBe(0);
    expect(existsSync(join(crawl4aiPaths().root, "venv"))).toBe(false);
  });

  it("single-flights concurrent provisioning: installs once for simultaneous calls", async () => {
    const h = createHarness();
    crawlProfile(h, { fetchBackend: "crawl4ai", searchBackend: "crawl4ai" });
    let installed = false;
    let provisionCalls = 0;
    let resolveGate: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      resolveGate = resolve;
    });
    const { spawner } = fakeCrawler((url) =>
      url.includes("duckduckgo") ? { ...CRAWL_OK, markdown: "", html: DDG_HTML } : CRAWL_OK,
    );
    const crawler = new Crawl4aiManager({
      spawner,
      isInstalled: () => installed,
      idleTtlMs: 60_000,
      provision: async () => {
        provisionCalls += 1;
        await gate; // hold provisioning open until both calls have arrived
        installed = true;
      },
    });
    registerWeb(h.pi, fakeIO({}).io, crawler);

    const fetching = h.callTool("web", { op: "fetch", url: "https://js-heavy.example/app" });
    const searching = h.callTool("web", { op: "search", query: "pi agent" });
    resolveGate?.();
    const [fetched, searched] = await Promise.all([fetching, searching]);
    expect(fetched.isError).toBeFalsy();
    expect(searched.isError).toBeFalsy();
    expect(provisionCalls).toBe(1); // both waited on ONE install
    expect(h.confirmations).toHaveLength(1); // concurrent calls share one approval
    crawler.shutdown();
  });

  it("surfaces a provisioning failure, names the install dir, and retries next call", async () => {
    const h = createHarness();
    crawlProfile(h, { fetchBackend: "crawl4ai" });
    let installed = false;
    let attempts = 0;
    const { spawner, procs } = fakeCrawler(() => CRAWL_OK);
    const crawler = new Crawl4aiManager({
      spawner,
      isInstalled: () => installed,
      idleTtlMs: 60_000,
      provision: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("pip install crawl4ai failed: network down");
        installed = true; // the retry succeeds
      },
    });
    registerWeb(h.pi, fakeIO({}).io, crawler);

    const failed = await h.callTool("web", { op: "fetch", url: "https://js-heavy.example/app" });
    expect(failed.isError).toBe(true);
    expect(failed.content[0]?.text).toContain("provisioning failed");
    expect(failed.content[0]?.text).toContain("network down");
    expect(failed.content[0]?.text).toContain(crawl4aiPaths().root); // names the install location
    expect(procs).toHaveLength(0); // never spawned on a failed install

    const recovered = await h.callTool("web", { op: "fetch", url: "https://js-heavy.example/two" });
    expect(recovered.isError).toBeFalsy();
    expect(attempts).toBe(2); // the next call retried provisioning
    expect(procs).toHaveLength(1);
    crawler.shutdown();
  });

  it("applies the SSRF policy before any URL reaches the crawler", async () => {
    const h = createHarness();
    crawlProfile(h, { fetchBackend: "crawl4ai" });
    const { spawner, procs } = fakeCrawler(() => CRAWL_OK);
    const crawler = new Crawl4aiManager({ spawner, isInstalled: () => true });
    registerWeb(h.pi, fakeIO({}, { "internal.example": ["10.0.0.5"] }).io, crawler);
    const literal = await h.callTool("web", {
      op: "fetch",
      url: "http://169.254.169.254/latest/meta-data/",
    });
    expect(literal.isError).toBe(true);
    expect(literal.content[0]?.text).toContain("blocked");
    const rebound = await h.callTool("web", { op: "fetch", url: "https://internal.example/" });
    expect(rebound.isError).toBe(true);
    expect(rebound.content[0]?.text).toContain("blocked");
    expect(procs).toHaveLength(0); // refused before any spawn
  });

  it("surfaces crawler failures as tool errors", async () => {
    const h = createHarness();
    crawlProfile(h, { fetchBackend: "crawl4ai" });
    const { spawner } = fakeCrawler(() => ({ ...CRAWL_OK, ok: false, error: "net::ERR_FAILED" }));
    const crawler = new Crawl4aiManager({ spawner, isInstalled: () => true });
    registerWeb(h.pi, fakeIO({}).io, crawler);
    const result = await h.callTool("web", { op: "fetch", url: "https://site.example/" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("net::ERR_FAILED");
    crawler.shutdown();
  });

  it("rejects (never crashes the host) when the real spawner hits a broken venv", async () => {
    createHarness(); // temp state dir → crawl4aiPaths().python does not exist → spawn ENOENT
    // Real defaultSpawner against the absent venv python: spawn emits an async
    // 'error' with no 'exit'. Pre-fix this was an uncaught crash; now it must be
    // a caught rejection that settles the crawl promise.
    const crawler = new Crawl4aiManager({ spawner: defaultSpawner, isInstalled: () => true });
    await expect(crawler.crawl("https://site.example/")).rejects.toThrow(Crawl4aiUnavailableError);
    expect(crawler.running).toBe(false);
    crawler.shutdown();
  });

  it("rejects an in-flight crawl when the process errors mid-stream", async () => {
    createHarness();
    const { spawner, procs } = fakeCrawler(() => CRAWL_OK);
    const crawler = new Crawl4aiManager({ spawner, isInstalled: () => true, idleTtlMs: 60_000 });
    const pending = crawler.crawl("https://js-heavy.example/app");
    const proc = procs[0];
    expect(proc).toBeDefined();
    for (const handler of proc?.errorHandlers ?? []) {
      handler(new Crawl4aiUnavailableError("crawl4ai unavailable: net::ERR_FAILED"));
    }
    await expect(pending).rejects.toThrow("crawl4ai unavailable");
    expect(crawler.running).toBe(false);
    crawler.shutdown();
  });

  it("extracts a MarkdownGenerationResult in the crawler script (crawl4ai >= 1.x)", () => {
    // CrawlResult.markdown became a MarkdownGenerationResult upstream (raw /
    // fit / with-citations fields); str() of that object would yield a repr, so
    // the embedded script must pull the string fields out. Guard the bytes.
    expect(SERVER_PY).toContain(
      'getattr(md, "fit_markdown", None) or getattr(md, "raw_markdown", None)',
    );
  });
});

// ---------------------------------------------------------------------------
// Tiered fetch: plain-first, headless-browser escalation on SPA/challenge only
// ---------------------------------------------------------------------------

/** An empty JS shell: readability finds no article, so plain fetch renders ~nothing. */
const SPA_HTML = `<!doctype html><html><head><title>Loading…</title></head><body>
<div id="root"></div>
<noscript>You need to enable JavaScript to run this app.</noscript>
</body></html>`;

function mkPage(
  markdown: string,
  totalChars: number,
  contentType: PageResult["contentType"],
): PageResult {
  return {
    url: "https://x.example/",
    status: 200,
    contentType,
    markdown,
    truncated: false,
    totalChars,
  };
}

describe("sypi-web spa detection", () => {
  it("flags challenge markers, empty shells, and passes real HTML/PDF", () => {
    expect(looksLikeSpaOrChallenge(mkPage("# X\nurl\n\nJust a moment...", 400, "html"))).toBe(true);
    expect(
      looksLikeSpaOrChallenge(mkPage("# X\nurl\n\nPlease enable JavaScript.", 400, "html")),
    ).toBe(true);
    expect(looksLikeSpaOrChallenge(mkPage("# Loading…\nurl\n\n", 3, "html"))).toBe(true);
    expect(SPA_EMPTY_SHELL_CHARS).toBeGreaterThan(0);
    expect(
      looksLikeSpaOrChallenge(mkPage("# Real\nurl\n\n" + "word ".repeat(80), 400, "html")),
    ).toBe(false);
    // a short PDF or plain-text body is never an SPA shell
    expect(looksLikeSpaOrChallenge(mkPage("tiny", 4, "pdf"))).toBe(false);
    expect(looksLikeSpaOrChallenge(mkPage("tiny", 4, "text"))).toBe(false);
  });

  it("does not flag a real, long article that merely discusses CAPTCHAs or quotes 'attention required'", () => {
    const longArticle =
      "# What is a CAPTCHA?\nurl\n\n" +
      "This article explains how a captcha works and why some sites show an ".repeat(30) +
      "attention required banner during checkout.";
    expect(CHALLENGE_MARKER_MAX_CHARS).toBeGreaterThan(SPA_EMPTY_SHELL_CHARS);
    expect(
      looksLikeSpaOrChallenge(mkPage(longArticle, CHALLENGE_MARKER_MAX_CHARS + 500, "html")),
    ).toBe(false);
    // the same markers on a genuinely short page (the real challenge-page shape) still trip it
    expect(
      looksLikeSpaOrChallenge(mkPage("captcha check", CHALLENGE_MARKER_MAX_CHARS - 1, "html")),
    ).toBe(true);
  });
});

describe("sypi-web SPA-domain eviction", () => {
  it("evicts a remembered domain once its TTL has passed, and keeps a fresh one", () => {
    createHarness();
    rememberSpaDomain("old.example");
    rememberSpaDomain("fresh.example");
    expect(isKnownSpaDomain("old.example")).toBe(true);
    expect(isKnownSpaDomain("fresh.example")).toBe(true);

    const statePath = join(extensionStateDir("web"), "spa-domains.json");
    const state = JSON.parse(readFileSync(statePath, "utf8")) as {
      domains: string[];
      recordedAt: Record<string, number>;
    };
    state.recordedAt["old.example"] = Date.now() - SPA_DOMAIN_TTL_MS - 1;
    writeFileSync(statePath, JSON.stringify(state));

    expect(isKnownSpaDomain("old.example")).toBe(false); // past its TTL
    expect(isKnownSpaDomain("fresh.example")).toBe(true); // still within it
  });

  it("a domain from a state file written before recordedAt existed is treated as fresh, not evicted", () => {
    createHarness();
    const statePath = join(extensionStateDir("web"), "spa-domains.json");
    writeFileSync(statePath, JSON.stringify({ domains: ["legacy.example"] }));
    expect(isKnownSpaDomain("legacy.example")).toBe(true);
  });
});

describe("sypi-web tiered fetch", () => {
  it("a plain-HTML site skips the browser even when the crawler is installed", async () => {
    createHarness();
    const { io } = fakeIO({
      "https://blog.example/post": {
        headers: { "content-type": "text/html" },
        body: ARTICLE_HTML,
      },
    });
    const { spawner, procs } = fakeCrawler(() => CRAWL_OK);
    const crawler = new Crawl4aiManager({ spawner, isInstalled: () => true, idleTtlMs: 60_000 });
    const result = await tieredFetch("https://blog.example/post", DEFAULT_MAX_CHARS, io, crawler);
    expect(result.backend).toBe("plain");
    expect(result.escalated).toBe(false);
    expect(result.page.markdown).toContain("My Great Article");
    expect(procs).toHaveLength(0); // browser never launched for a plain page
    crawler.shutdown();
  });

  it("escalates a known-SPA domain to the browser, remembers it, then skips the plain hop", async () => {
    createHarness();
    const { io, requests } = fakeIO({
      "https://js-app.example/": { headers: { "content-type": "text/html" }, body: SPA_HTML },
    });
    const { spawner, procs } = fakeCrawler(() => CRAWL_OK);
    const crawler = new Crawl4aiManager({ spawner, isInstalled: () => true, idleTtlMs: 60_000 });

    const first = await tieredFetch("https://js-app.example/", DEFAULT_MAX_CHARS, io, crawler);
    expect(first.backend).toBe("crawl4ai");
    expect(first.escalated).toBe(true);
    expect(first.page.markdown).toContain("Crawled Page");
    expect(isKnownSpaDomain("js-app.example")).toBe(true); // remembered per-domain
    expect(procs).toHaveLength(1);
    const plainHitsAfterFirst = requests.length;

    // a second URL on the remembered domain escalates directly, no plain fetch
    const second = await tieredFetch(
      "https://js-app.example/other",
      DEFAULT_MAX_CHARS,
      io,
      crawler,
    );
    expect(second.backend).toBe("crawl4ai");
    expect(requests.length).toBe(plainHitsAfterFirst); // no new plain request
    expect(procs).toHaveLength(1); // same warm crawler reused
    expect(procs[0]?.sent).toHaveLength(2);
    crawler.shutdown();
  });

  it("notes (never escalates) when SPA markers appear but no browser is provisioned", async () => {
    createHarness();
    const { io } = fakeIO({
      "https://js-only.example/": { headers: { "content-type": "text/html" }, body: SPA_HTML },
    });
    const { spawner, procs } = fakeCrawler(() => CRAWL_OK);
    const crawler = new Crawl4aiManager({ spawner, isInstalled: () => false });
    const result = await tieredFetch("https://js-only.example/", DEFAULT_MAX_CHARS, io, crawler);
    expect(result.backend).toBe("plain");
    expect(result.escalated).toBe(false);
    expect(result.note).toContain("web.fetchBackend");
    expect(isKnownSpaDomain("js-only.example")).toBe(true); // still remembered for later
    expect(procs).toHaveLength(0);
    crawler.shutdown();
  });
});

// ---------------------------------------------------------------------------
// SPA-domain memory: concurrent writers
// ---------------------------------------------------------------------------

interface DomainWriter {
  readonly ready: Promise<void>;
  readonly done: Promise<void>;
}

/** Placeholder ready-resolver, replaced synchronously by the Promise executor before any use. */
function noopReady(): void {}

/**
 * Spawns a real child process that waits for `gate` to exist, then calls the
 * actual `rememberSpaDomain` (imported by path, unmodified) once. Two of
 * these released together is the only way to get genuine overlapping
 * execution of a synchronous, single-process-atomic critical section —
 * op:research's `Promise.all` of concurrent SPA discoveries is really
 * concurrent *processes* under load, not overlapping callbacks within one.
 */
function spawnDomainWriter(agentDir: string, gate: string, domain: string): DomainWriter {
  const tieredModule = fileURLToPath(new URL("./tiered.ts", import.meta.url));
  // crawl4ai.ts <-> search.ts <-> tiered.ts form an import cycle that only
  // resolves cleanly starting from the package's real entry (index.ts, which
  // always links crawl4ai.ts before tiered.ts needs it); importing tiered.ts
  // cold hits a TDZ on CHALLENGE_MARKERS, so warm the cycle first.
  const crawl4aiModule = fileURLToPath(new URL("./crawl4ai.ts", import.meta.url));
  const source = `
      import ${JSON.stringify(crawl4aiModule)};
      import { existsSync } from "node:fs";
      import { rememberSpaDomain } from ${JSON.stringify(tieredModule)};
      process.stdout.write("ready\\n");
      const wait = new Int32Array(new SharedArrayBuffer(4));
      while (!existsSync(${JSON.stringify(gate)})) Atomics.wait(wait, 0, 0, 1);
      // rememberSpaDomain's own lock-acquisition budget is short (tuned for
      // real contention, not a loaded test host); retrying the whole call
      // absorbs scheduler jitter from this shared box without weakening what
      // gets exercised — it's still the real atomic read-modify-write.
      for (let attempt = 0; ; attempt += 1) {
        try {
          rememberSpaDomain(${JSON.stringify(domain)});
          break;
        } catch (error) {
          if (attempt >= 19) throw error;
        }
      }
    `;
  let markReady = noopReady;
  const ready = new Promise<void>((resolve) => {
    markReady = resolve;
  });
  const done = new Promise<void>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "--eval", source],
      {
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, SYPI_CODING_AGENT_DIR: agentDir },
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      if (stdout.includes("ready\n")) markReady();
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`domain-writer child exited ${String(code)}: ${stderr}`));
    });
  });
  return { ready, done };
}

describe("sypi-web SPA-domain memory concurrency", () => {
  it("two processes remembering different SPA domains at once both survive", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-web-spa-race-"));
    try {
      const agentDir = join(root, "agent");
      const webDir = join(agentDir, "web");
      const stateFile = join(webDir, "spa-domains.json");
      const gate = join(root, "go");
      mkdirSync(webDir, { recursive: true, mode: 0o700 });

      // A large existing state widens the read-parse-modify-stringify-write
      // window enough for two independently-scheduled OS processes to
      // genuinely land inside it together, instead of racing on a
      // near-instant write too fast to ever collide.
      const filler = Array.from({ length: 50_000 }, (_, i) => `filler-${i}.example`);
      writeFileSync(stateFile, JSON.stringify({ domains: filler }));

      const writers = [
        spawnDomainWriter(agentDir, gate, "a.example"),
        spawnDomainWriter(agentDir, gate, "b.example"),
      ];
      await Promise.all(writers.map((w) => w.ready));
      writeFileSync(gate, "go");
      await Promise.all(writers.map((w) => w.done));

      const persisted = JSON.parse(readFileSync(stateFile, "utf8")) as { domains: string[] };
      const finalDomains = new Set(persisted.domains);
      expect(finalDomains.has("a.example")).toBe(true);
      expect(finalDomains.has("b.example")).toBe(true);
      expect(finalDomains.size).toBe(filler.length + 2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);
});

// ---------------------------------------------------------------------------
// llms.txt preference
// ---------------------------------------------------------------------------

describe("sypi-web llms.txt", () => {
  it("recognizes root URLs", () => {
    expect(isRootUrl("https://x.example/")).toBe(true);
    expect(isRootUrl("https://x.example")).toBe(true);
    expect(isRootUrl("https://x.example/docs")).toBe(false);
    expect(isRootUrl("not a url")).toBe(false);
  });

  it("returns the curated manifest when present", async () => {
    const { io, requests } = fakeIO({
      "https://docs.example/llms.txt": {
        headers: { "content-type": "text/plain" },
        body: "# Docs\n\n- [Guide](https://docs.example/guide): the guide",
      },
    });
    const manifest = await fetchLlmsTxt("https://docs.example/", DEFAULT_MAX_CHARS, io);
    expect(manifest?.contentType).toBe("text");
    expect(manifest?.markdown).toContain("llms.txt · https://docs.example");
    expect(manifest?.markdown).toContain("# Docs");
    expect(requests[0]?.url).toBe("https://docs.example/llms.txt");
  });

  it("falls through (undefined) on a 404 or an HTML soft-404", async () => {
    const missing = fakeIO({ "https://a.example/llms.txt": { status: 404, body: "nope" } });
    expect(await fetchLlmsTxt("https://a.example/", DEFAULT_MAX_CHARS, missing.io)).toBeUndefined();
    const soft = fakeIO({
      "https://b.example/llms.txt": {
        headers: { "content-type": "text/html" },
        body: "<!doctype html><html><body>Not Found</body></html>",
      },
    });
    expect(await fetchLlmsTxt("https://b.example/", DEFAULT_MAX_CHARS, soft.io)).toBeUndefined();
  });

  it("falls through when llms.txt exceeds the response cap", async () => {
    const huge = fakeIO({
      "https://huge.example/llms.txt": { body: new Uint8Array(MAX_FETCH_BYTES + 1) },
    });
    expect(await fetchLlmsTxt("https://huge.example/", DEFAULT_MAX_CHARS, huge.io)).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// op:map: sitemap URL inventory
// ---------------------------------------------------------------------------

describe("sypi-web sitemap", () => {
  it("parses <loc> URLs, flags an index, decodes entities, drops non-http", () => {
    const flat = parseSitemapLocs(
      "<urlset><url><loc>https://a.example/1</loc></url><url><loc>https://a.example/x?a=1&amp;b=2</loc></url><url><loc>ftp://a.example/no</loc></url></urlset>",
    );
    expect(flat.locs).toEqual(["https://a.example/1", "https://a.example/x?a=1&b=2"]);
    expect(flat.isIndex).toBe(false);
    const index = parseSitemapLocs(
      "<sitemapindex><sitemap><loc>https://a.example/sm.xml</loc></sitemap></sitemapindex>",
    );
    expect(index.isIndex).toBe(true);
  });

  it("discovers the sitemap via robots.txt and inventories its URLs", async () => {
    const { io } = fakeIO({
      "https://site.example/robots.txt": {
        headers: { "content-type": "text/plain" },
        body: "User-agent: *\nSitemap: https://site.example/sitemap.xml\n",
      },
      "https://site.example/sitemap.xml": {
        headers: { "content-type": "application/xml" },
        body: "<urlset><url><loc>https://site.example/a</loc></url><url><loc>https://site.example/b</loc></url></urlset>",
      },
    });
    const map = await mapSite("https://site.example/", 50, io);
    expect(map.urls).toEqual(["https://site.example/a", "https://site.example/b"]);
    expect(map.source).toContain("sitemap.xml");
  });

  it("follows one level of sitemap-index nesting", async () => {
    const { io } = fakeIO({
      "https://site.example/sitemap.xml": {
        body: "<sitemapindex><sitemap><loc>https://site.example/sm1.xml</loc></sitemap></sitemapindex>",
      },
      "https://site.example/sm1.xml": {
        body: "<urlset><url><loc>https://site.example/deep</loc></url></urlset>",
      },
    });
    const map = await mapSite("https://site.example/sitemap.xml", 50, io);
    expect(map.urls).toEqual(["https://site.example/deep"]);
  });
});

// ---------------------------------------------------------------------------
// New tool ops: research combo, llms.txt-preferring fetch, map
// ---------------------------------------------------------------------------

describe("sypi-web research/map ops", () => {
  it("op:research fetches full content for the top-k hits in one call", async () => {
    const h = createHarness();
    const { io } = fakeIO({
      "https://html.duckduckgo.com/html/?q=pi%20agent": {
        headers: { "content-type": "text/html" },
        body: DDG_HTML,
      },
      "https://example.com/guide": { headers: { "content-type": "text/html" }, body: ARTICLE_HTML },
      "https://direct.example/page": {
        headers: { "content-type": "text/html" },
        body: ARTICLE_HTML,
      },
    });
    registerWeb(h.pi, io);
    const result = await h.callTool("web", { op: "research", query: "pi agent" });
    expect(result.isError).toBeFalsy();
    expect(result.details).toMatchObject({ op: "research", backend: "ddg", count: 2 });
    const text = result.content[0]?.text ?? "";
    expect(text).toContain("1. Example & Guide — https://example.com/guide");
    expect(text).toContain("2. Direct Result — https://direct.example/page");
    // both top hits carry an extracted body, not just a snippet
    expect(text.split("My Great Article").length - 1).toBeGreaterThanOrEqual(2);
  });

  it("op:fetch prefers llms.txt on a root fetch and falls back to HTML when absent", async () => {
    const h = createHarness();
    const { io } = fakeIO({
      "https://docs.example/llms.txt": {
        headers: { "content-type": "text/plain" },
        body: "# Docs Manifest\n\n- the guide",
      },
      "https://docs.example/": { headers: { "content-type": "text/html" }, body: ARTICLE_HTML },
      "https://raw.example/llms.txt": { status: 404, body: "" },
      "https://raw.example/": { headers: { "content-type": "text/html" }, body: ARTICLE_HTML },
    });
    registerWeb(h.pi, io);

    const manifest = await h.callTool("web", { op: "fetch", url: "https://docs.example/" });
    expect(manifest.content[0]?.text).toContain("# Docs Manifest");
    expect(manifest.details).toMatchObject({ op: "fetch", source: "llms.txt" });

    const fallback = await h.callTool("web", { op: "fetch", url: "https://raw.example/" });
    expect(fallback.content[0]?.text).toContain("My Great Article");
    expect((fallback.details as { source?: string }).source).toBeUndefined();

    // llmsTxt:false forces the raw page even when a manifest exists
    const raw = await h.callTool("web", {
      op: "fetch",
      url: "https://docs.example/",
      llmsTxt: false,
    });
    expect(raw.content[0]?.text).toContain("My Great Article");
  });

  it("op:fetch escalates a JS-shell page to the browser tier and records it in details", async () => {
    const h = createHarness();
    const { io } = fakeIO({
      "https://spa.example/app": { headers: { "content-type": "text/html" }, body: SPA_HTML },
    });
    const { spawner, procs } = fakeCrawler(() => CRAWL_OK);
    const crawler = new Crawl4aiManager({ spawner, isInstalled: () => true, idleTtlMs: 60_000 });
    registerWeb(h.pi, io, crawler);
    const result = await h.callTool("web", { op: "fetch", url: "https://spa.example/app" });
    expect(result.isError).toBeFalsy();
    expect(result.content[0]?.text).toContain("Crawled Page");
    expect(result.details).toMatchObject({ op: "fetch", backend: "crawl4ai", escalated: true });
    expect(isKnownSpaDomain("spa.example")).toBe(true);
    expect(procs).toHaveLength(1);
    crawler.shutdown();
  });

  it("op:fetch caps an oversized maxChars at MAX_MAX_CHARS and says so", async () => {
    const h = createHarness();
    const hugeArticle = `<!doctype html><html><head><title>Huge</title></head><body><article>${"Body sentence about interesting things. ".repeat(3000)}</article></body></html>`;
    const { io } = fakeIO({
      "https://big.example/post": { headers: { "content-type": "text/html" }, body: hugeArticle },
    });
    registerWeb(h.pi, io);
    const result = await h.callTool("web", {
      op: "fetch",
      url: "https://big.example/post",
      maxChars: 5_000_000,
    });
    expect(result.isError).toBeFalsy();
    const text = result.content[0]?.text ?? "";
    // the ceiling, not the requested 5,000,000, is what actually bounded the body
    expect(text).toContain(`showing ${MAX_MAX_CHARS} of`);
    expect(text).toContain(
      `[note: maxChars is capped at ${MAX_MAX_CHARS} per call — the requested 5000000 was reduced]`,
    );
    expect((result.details as { truncated?: boolean }).truncated).toBe(true);
  });

  it("op:fetch leaves an in-range maxChars alone and adds no ceiling note", async () => {
    const h = createHarness();
    const { io } = fakeIO({
      "https://small.example/post": {
        headers: { "content-type": "text/html" },
        body: ARTICLE_HTML,
      },
    });
    registerWeb(h.pi, io);
    const result = await h.callTool("web", {
      op: "fetch",
      url: "https://small.example/post",
      maxChars: 500,
    });
    expect(result.content[0]?.text ?? "").not.toContain("maxChars is capped");
  });

  it("op:map returns a URL inventory from the sitemap", async () => {
    const h = createHarness();
    const { io } = fakeIO({
      "https://site.example/robots.txt": { body: "Sitemap: https://site.example/sitemap.xml" },
      "https://site.example/sitemap.xml": {
        body: "<urlset><url><loc>https://site.example/a</loc></url><url><loc>https://site.example/b</loc></url></urlset>",
      },
    });
    registerWeb(h.pi, io);
    const result = await h.callTool("web", { op: "map", url: "https://site.example/" });
    expect(result.isError).toBeFalsy();
    expect(result.details).toMatchObject({ op: "map", count: 2 });
    expect(result.content[0]?.text).toContain("https://site.example/a");
    expect(result.content[0]?.text).toContain("https://site.example/b");
  });
});

// ---------------------------------------------------------------------------
// Fail-closed SSRF policy: the SafeHttp guard's decision matrix
// ---------------------------------------------------------------------------
//
// The matrix below is the shipped guard's security proof, pinned as ABSOLUTE
// expectations on the REAL safeHttpGet from the product source (extension-api
// does not export the decision function yet). Every row names the verdict —
// public http/https, localhost, private IPv4 (RFC-1918, link-local/metadata,
// unspecified, multicast), IPv6 (loopback, link-local, unique-local, v4-mapped),
// userinfo and port variants, schemes, DNS rebinding, redirect revalidation,
// and the hop cap — plus the reason the guard reports for a refusal. The local
// pre-browser mirror (assertPublicTarget, used before a URL reaches the
// Crawl4AI tier) is pinned to the same rows.

type ParityVerdict = "allow" | "deny";

type ParityRow = readonly [url: string, verdict: ParityVerdict, reason?: string];

async function safeVerdict(
  network: FakeNetwork,
  rawUrl: string,
): Promise<{ verdict: ParityVerdict; message?: string }> {
  try {
    await safeHttpGet({ url: rawUrl, headers: {}, maxBytes: 1_000_000 }, network);
    return { verdict: "allow" };
  } catch (error) {
    return {
      verdict: "deny",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

const PARITY_MATRIX: readonly ParityRow[] = [
  // public http/https, with ports and userinfo (hostname still public)
  ["https://example.com/page", "allow"],
  ["http://example.com/page", "allow"],
  ["https://example.com:8443/path?q=1#frag", "allow"],
  ["https://user:pass@example.com/", "allow"],
  ["http://8.8.8.8/", "allow"],
  ["http://172.32.0.1/", "allow"],
  ["http://[2606:4700::1111]/", "allow"],
  // localhost and loopback
  ["http://localhost:8080/", "deny", "is loopback"],
  ["http://api.localhost/", "deny", "is loopback"],
  ["http://127.0.0.1/", "deny", "loopback"],
  ["http://127.8.9.1/", "deny", "loopback"],
  ["http://[::1]/", "deny", "loopback"],
  // private / link-local / metadata / multicast / unspecified
  ["http://10.1.2.3/", "deny", "private"],
  ["http://172.16.0.1/", "deny", "private"],
  ["http://172.31.255.255/", "deny", "private"],
  ["http://192.168.1.1/", "deny", "private"],
  ["http://169.254.169.254/latest/meta-data/", "deny", "link-local / cloud metadata"],
  ["http://0.0.0.0/", "deny", "unspecified"],
  ["http://224.0.0.1/", "deny", "multicast"],
  // IPv6 specials incl. mapped
  ["http://[fe80::1]/", "deny", "link-local"],
  ["http://[fc00::1]/", "deny", "unique-local"],
  ["http://[fd12:3456::1]/", "deny", "unique-local"],
  ["http://[::ffff:10.0.0.1]/", "deny", "IPv6-mapped"],
  ["http://[::ffff:127.0.0.1]/", "deny", "IPv6-mapped"],
  // non-http schemes and garbage
  ["ftp://example.com/file", "deny", "scheme"],
  ["file:///etc/passwd", "deny", "scheme"],
  ["gopher://example.com/", "deny", "scheme"],
  ["not a url", "deny", "is not a valid absolute URL"],
];

/** One network for the allow rows, plus hosts for the rebinding rows. */
function parityNetwork(): FakeNetwork {
  const allowRows = PARITY_MATRIX.filter(([, verdict]) => verdict === "allow").map(([url]) => url);
  const routes = Object.fromEntries(
    [...allowRows, "https://public.example/"].map((url) => [url, { body: "ok" }]),
  );
  return fakeNetwork(routes, {
    "rebind.example": ["10.0.0.5"],
    "rebind-mixed.example": ["93.184.216.34", "192.168.0.1"],
    "public.example": ["93.184.216.34"],
  }).network;
}

/** Resolver for the mirror-parity rows; rebinding hosts deny, everything else is public. */
const PARITY_RESOLVER: (hostname: string) => Promise<string[]> = (hostname) =>
  Promise.resolve(
    {
      "rebind.example": ["10.0.0.5"],
      "rebind-mixed.example": ["93.184.216.34", "192.168.0.1"],
      "public.example": ["93.184.216.34"],
    }[hostname] ?? ["93.184.216.34"],
  );

describe("sypi-web ssrf SafeHttp decision matrix", () => {
  it("pins every row to the guard's allow/deny verdict", async () => {
    const network = parityNetwork();
    for (const [raw, expected] of PARITY_MATRIX) {
      const decision = await safeVerdict(network, raw);
      expect(decision.verdict, `safeHttpGet(${raw})`).toBe(expected);
    }
  });

  it("reports the pinned reason on every refusal", async () => {
    const network = parityNetwork();
    for (const [raw, , reason] of PARITY_MATRIX) {
      if (reason === undefined) continue;
      const decision = await safeVerdict(network, raw);
      expect(decision.message, `reason for ${raw}`).toContain(reason);
    }
  });

  it("denies DNS rebinding after resolution", async () => {
    const network = parityNetwork();
    const rebinding = [
      "http://rebind.example/",
      "http://rebind-mixed.example/",
      "https://public.example/", // resolves public: allowed
    ];
    for (const raw of rebinding) {
      const decision = await safeVerdict(network, raw);
      expect(decision.verdict, `safeHttpGet(${raw})`).toBe(
        raw === "https://public.example/" ? "allow" : "deny",
      );
    }
  });

  it("re-validates every redirect hop and caps the hop count", async () => {
    const routes = {
      "https://ok.example/": { status: 302, headers: { location: "https://public.example/" } },
      "https://public.example/": { body: "ok" },
      "https://bad.example/": { status: 302, headers: { location: "http://127.0.0.1/admin" } },
      "https://loop.example/": { status: 302, headers: { location: "https://loop.example/" } },
    };
    const hosts = {
      "ok.example": ["93.184.216.34"],
      "public.example": ["93.184.216.34"],
      "bad.example": ["93.184.216.34"],
      "loop.example": ["93.184.216.34"],
    };
    const { network } = fakeNetwork(routes, hosts);

    // a validated redirect is followed to its final URL
    const safeFollow = await safeHttpGet(
      { url: "https://ok.example/", headers: {}, maxBytes: 1_000_000 },
      network,
    );
    expect(safeFollow.url).toBe("https://public.example/");

    // a redirect to a private target is refused with the guard's reason
    await expect(
      safeHttpGet({ url: "https://bad.example/", headers: {}, maxBytes: 1_000_000 }, network),
    ).rejects.toThrow(SafeHttpError);
    await expect(
      safeHttpGet({ url: "https://bad.example/", headers: {}, maxBytes: 1_000_000 }, network),
    ).rejects.toThrow("loopback");

    // the hop cap trips on a self-loop
    await expect(
      safeHttpGet({ url: "https://loop.example/", headers: {}, maxBytes: 1_000_000 }, network),
    ).rejects.toThrow(`more than ${MAX_SAFE_HTTP_REDIRECTS} redirects`);
  });

  it("pins the pre-browser mirror (assertPublicTarget) to the same decisions", async () => {
    const resolve = PARITY_RESOLVER;
    for (const [raw, expected] of PARITY_MATRIX) {
      let url: URL;
      try {
        url = new URL(raw);
      } catch {
        continue; // "not a url" cannot be pre-flighted
      }
      let mirrorDenied = false;
      try {
        await assertPublicTarget(url, resolve);
      } catch {
        mirrorDenied = true;
      }
      expect(mirrorDenied, `assertPublicTarget(${raw})`).toBe(expected === "deny");
    }
  });
});
