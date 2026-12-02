import { once } from "node:events";
import { readFileSync } from "node:fs";
import type * as Fs from "node:fs";
import { createServer, type RequestOptions } from "node:https";
import type * as Https from "node:https";
import type { IncomingMessage } from "node:http";
import { expect, it, vi } from "vitest";
import {
  createFakeNetwork,
  manifestFor,
  ORIGIN,
  sha256,
} from "../../../../helpers/index-network.ts";
import { ARCHIVE_LIMITS } from "../../../../../packages/runtime/src/plugins/installer.ts";
import {
  CRAWL_LIMITS,
  crawlIndex,
  parseIndexSources,
  type IndexSources,
} from "../../../../../packages/runtime/src/plugins/index/crawler.ts";
import {
  SafeFetchError,
  createSafeFetcher,
  httpsSafeTransport,
  validatePublicHttpsUrl,
} from "../../../../../packages/runtime/src/plugins/index/safe-fetch.ts";
import {
  parseHostedIndex,
  sanitizeDescription,
  urlUnderOrigin,
} from "../../../../../packages/runtime/src/plugins/index/schema.ts";

vi.mock("node:https", async (original) => {
  const https = await original<typeof Https>();
  const fs = await vi.importActual<typeof Fs>("node:fs");
  const ca = fs.readFileSync(new URL("../../../../fixtures/mcp-https-cert.pem", import.meta.url));
  return {
    ...https,
    request: (url: URL, options: RequestOptions, callback: (response: IncomingMessage) => void) =>
      https.request(url, { ...options, ca }, callback),
  };
});

const MANIFEST_URL = `${ORIGIN}/raw/tag/v1.0.0/sypi-plugin.json`;
const ARTIFACT_URL = `${ORIGIN}/releases/download/v1.0.0/sypi-widget-1.0.0.tgz`;
const ARCHIVE = new Uint8Array([0x1f, 0x8b, 8, 0, 1, 2, 3, 4]);

type ReleaseSource = Extract<IndexSources["sources"][number], { kind: "release" }>;
function firstRelease(sources: IndexSources): ReleaseSource {
  const [source] = sources.sources;
  if (source?.kind !== "release") throw new Error("fixture has no release source");
  return source;
}

function setup() {
  const network = createFakeNetwork();
  const fetcher = createSafeFetcher({
    transport: network.transport,
    resolver: network.resolver,
  });
  network.routes.set(MANIFEST_URL, { body: JSON.stringify(manifestFor()) });
  network.routes.set(ARTIFACT_URL, { body: ARCHIVE });
  const sources: IndexSources = {
    schemaVersion: 1,
    sources: [
      {
        kind: "release",
        origin: ORIGIN,
        tag: "v1.0.0",
        manifestUrl: MANIFEST_URL,
        artifactUrl: ARTIFACT_URL,
        artifactSha256: sha256(ARCHIVE),
        description: "Widget tools",
      },
    ],
  };
  return { network, fetcher, sources };
}

it("indexes bounded metadata from the declaring origin and round-trips through the client parser", async () => {
  const { network, fetcher, sources } = setup();
  const { index, report } = await crawlIndex({
    sources,
    fetcher,
    now: () => new Date("2026-01-02T03:04:05.678Z"),
  });
  expect(report.rejected).toEqual([]);
  expect(index.revision).toBe(1);
  expect(index.generatedAt).toBe("2026-01-02T03:04:05Z");
  const [entry] = index.packages;
  expect(entry).toMatchObject({
    id: "widget",
    origin: ORIGIN,
    version: "1.0.0",
    provenance: "community",
    tag: "v1.0.0",
    artifactSha256: sha256(ARCHIVE),
    manifestSha256: sha256(JSON.stringify(manifestFor())),
  });
  expect(parseHostedIndex(JSON.parse(JSON.stringify(index)))).toEqual(index);
  // No account, cookie or credential material in any crawler request.
  expect(network.requests.length).toBeGreaterThan(0);
  for (const request of network.requests)
    expect(Object.keys(request.headers).toSorted()).toEqual([
      "accept",
      "accept-encoding",
      "user-agent",
    ]);
});

it("rejects a manifest claiming an origin that did not serve it (owner spoofing)", async () => {
  const { network, fetcher, sources } = setup();
  network.routes.set(MANIFEST_URL, {
    body: JSON.stringify(manifestFor({}, { origin: "https://forge.example/victim/widget" })),
  });
  const { index, report } = await crawlIndex({ sources, fetcher });
  expect(index.packages).toEqual([]);
  expect(report.rejected.map((item) => item.reason)).toEqual(["origin-mismatch"]);
  // A lookalike path prefix and another host are not the declared origin either.
  expect(urlUnderOrigin("https://forge.example/acme/widget-evil/x", ORIGIN)).toBe(false);
  expect(urlUnderOrigin("https://evil.example/acme/widget/x", ORIGIN)).toBe(false);
  expect(urlUnderOrigin("https://forge.example/acme/widget/../victim/x", ORIGIN)).toBe(false);
  expect(urlUnderOrigin(`${ORIGIN}/x`, ORIGIN)).toBe(true);
  const stolen = await crawlIndex({
    fetcher,
    sources: {
      schemaVersion: 1,
      sources: [
        {
          ...firstRelease(sources),
          manifestUrl: "https://evil.example/acme/widget/sypi-plugin.json",
        },
      ],
    },
  });
  expect(stolen.report.rejected.map((item) => item.reason)).toEqual(["manifest-outside-origin"]);
  expect(network.requests.length).toBeGreaterThan(0);
  expect(network.requests.every((request) => request.url.host === "forge.example")).toBe(true);
});

it("blocks redirects that leave the origin, downgrade, loop or target private addresses", async () => {
  const { network, fetcher, sources } = setup();
  // Same-origin policy applies before any request to the foreign host is made.
  network.routes.set(MANIFEST_URL, {
    status: 302,
    headers: { location: "https://evil.example/m.json" },
  });
  expect((await crawlIndex({ sources, fetcher })).report.rejected[0]?.reason).toBe(
    "fetch-redirect-cross-origin",
  );
  expect(network.requests.some((request) => request.url.host === "evil.example")).toBe(false);
  network.routes.set(MANIFEST_URL, {
    status: 302,
    headers: { location: "http://forge.example/x" },
  });
  expect((await crawlIndex({ sources, fetcher })).report.rejected[0]?.reason).toBe(
    "fetch-url-not-https",
  );
  network.routes.set(MANIFEST_URL, { status: 302, headers: { location: MANIFEST_URL } });
  expect((await crawlIndex({ sources, fetcher })).report.rejected[0]?.reason).toBe(
    "fetch-redirect-limit",
  );
  // A host that answers publicly first and privately on the redirect hop is refused per hop.
  const other = `${ORIGIN}/other.json`;
  network.routes.set(MANIFEST_URL, { status: 302, headers: { location: other } });
  let answers = 0;
  const rebinding = createSafeFetcher({
    transport: network.transport,
    resolver: async () => [
      { address: ++answers === 1 ? "93.184.216.34" : "169.254.169.254", family: 4 },
    ],
  });
  const rebound = await crawlIndex({ sources, fetcher: rebinding });
  expect(rebound.report.rejected[0]?.reason).toBe("fetch-address-refused");
  expect(network.requests.at(-1)?.url.href).toBe(MANIFEST_URL);
});

it("refuses private, loopback, link-local and mixed DNS answers and unsafe URL forms", async () => {
  const { network, fetcher } = setup();
  for (const address of [
    "10.0.0.5",
    "127.0.0.1",
    "169.254.169.254",
    "192.168.1.209",
    "::1",
    "fd00::1",
  ]) {
    network.dns.set("forge.example", address);
    await expect(fetcher.fetchBytes(MANIFEST_URL, { maxBytes: 1024 })).rejects.toMatchObject({
      reason: "address-refused",
    });
  }
  const mixed = createSafeFetcher({
    transport: network.transport,
    resolver: async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "10.0.0.5", family: 4 },
    ],
  });
  await expect(mixed.fetchBytes(MANIFEST_URL, { maxBytes: 1024 })).rejects.toMatchObject({
    reason: "address-refused",
  });
  expect(network.requests).toEqual([]);
  for (const url of [
    "http://forge.example/x",
    "https://user:pw@forge.example/x",
    "https://forge.example:8443/x",
    "https://127.0.0.1/x",
    "https://[::1]/x",
    "https://2130706433/x",
    "https://localhost/x",
    "https://printer.local/x",
    "https://intranet/x",
    "file:///etc/passwd",
    "https://forge.example/x#frag",
  ])
    expect(() => validatePublicHttpsUrl(url), url).toThrow(SafeFetchError);
});

it("rejects oversized metadata by Content-Length and by streamed bytes without buffering all of it", async () => {
  const { network, fetcher, sources } = setup();
  network.routes.set(MANIFEST_URL, { body: "{}", headers: { "content-length": "99999999" } });
  expect((await crawlIndex({ sources, fetcher })).report.rejected[0]?.reason).toBe(
    "fetch-response-too-large",
  );
  // No Content-Length: the stream itself is cut at the budget.
  network.routes.set(MANIFEST_URL, { body: "{", extraZeroBytes: 10 * 1024 * 1024 });
  expect((await crawlIndex({ sources, fetcher })).report.rejected[0]?.reason).toBe(
    "fetch-response-too-large",
  );
  // Compressed responses could expand past the budget and are refused outright.
  network.routes.set(MANIFEST_URL, { body: "{}", headers: { "content-encoding": "gzip" } });
  expect((await crawlIndex({ sources, fetcher })).report.rejected[0]?.reason).toBe(
    "fetch-content-encoding",
  );
});

it("never accepts archive-looking or non-JSON content as a manifest and never stores artifacts", async () => {
  const { network, fetcher, sources } = setup();
  network.routes.set(MANIFEST_URL, { body: ARCHIVE });
  expect((await crawlIndex({ sources, fetcher })).report.rejected[0]?.reason).toBe(
    "manifest-is-archive",
  );
  network.routes.set(MANIFEST_URL, { body: "<html>login</html>" });
  expect((await crawlIndex({ sources, fetcher })).report.rejected[0]?.reason).toBe(
    "manifest-not-json",
  );
  network.routes.set(MANIFEST_URL, { body: JSON.stringify(manifestFor({ manifestVersion: 2 })) });
  expect((await crawlIndex({ sources, fetcher })).report.rejected[0]?.reason).toBe(
    "manifest-invalid",
  );
  // Artifact bytes are hashed in flight; the index carries only the reference and digest.
  network.routes.set(MANIFEST_URL, { body: JSON.stringify(manifestFor()) });
  const { index } = await crawlIndex({ sources, fetcher });
  expect(JSON.stringify(index)).not.toContain("1,2,3,4");
  expect(Object.keys(index.packages[0] ?? {})).not.toContain("bytes");
});

it("drops unavailable packages and digest lies, and keeps a listed pin when upstream changes it", async () => {
  const { network, fetcher, sources } = setup();
  network.routes.delete(ARTIFACT_URL);
  expect((await crawlIndex({ sources, fetcher })).report.rejected[0]?.reason).toBe(
    "fetch-http-404",
  );
  network.routes.set(ARTIFACT_URL, { body: new Uint8Array([0x1f, 0x8b, 9]) });
  expect((await crawlIndex({ sources, fetcher })).report.rejected[0]?.reason).toBe(
    "artifact-digest-mismatch",
  );
  network.routes.set(ARTIFACT_URL, { body: ARCHIVE });
  const first = await crawlIndex({ sources, fetcher });
  // Unchanged upstream: byte-identical index, same revision (no churn commits).
  const again = await crawlIndex({ sources, fetcher, previous: first.index });
  expect(again.index).toBe(first.index);
  // Upstream republishes version 1.0.0 with a different archive: the old pin stays.
  const replaced = new Uint8Array([0x1f, 0x8b, 8, 9, 9, 9]);
  network.routes.set(ARTIFACT_URL, { body: replaced });
  const changed = await crawlIndex({
    fetcher,
    previous: first.index,
    sources: {
      schemaVersion: 1,
      sources: [{ ...firstRelease(sources), artifactSha256: sha256(replaced) }],
    },
  });
  expect(changed.report.rejected.map((item) => item.reason)).toEqual(["pin-changed"]);
  expect(changed.index.packages[0]?.artifactSha256).toBe(sha256(ARCHIVE));
});

it("reads a feed hosted by the origin and bounds the releases it may declare", async () => {
  const { network, fetcher, sources } = setup();
  const feedUrl = `${ORIGIN}/raw/branch/main/feed.json`;
  const release = sources.sources[0] as Extract<
    IndexSources["sources"][number],
    { kind: "release" }
  >;
  const { kind: _kind, origin: _origin, ...declaration } = release;
  network.routes.set(feedUrl, {
    body: JSON.stringify({
      schemaVersion: 1,
      releases: [declaration, { tag: "v9" }, declaration],
    }),
  });
  const { index, report } = await crawlIndex({
    fetcher,
    sources: { schemaVersion: 1, sources: [{ kind: "feed", origin: ORIGIN, url: feedUrl }] },
  });
  expect(index.packages).toHaveLength(1);
  expect(report.rejected.map((item) => item.reason)).toEqual(["release-malformed"]);
  network.routes.set(feedUrl, {
    body: JSON.stringify({
      schemaVersion: 1,
      releases: Array.from({ length: 65 }, () => declaration),
    }),
  });
  expect(
    (
      await crawlIndex({
        fetcher,
        sources: { schemaVersion: 1, sources: [{ kind: "feed", origin: ORIGIN, url: feedUrl }] },
      })
    ).report.rejected[0]?.reason,
  ).toBe("feed-invalid");
});

it("sanitises hostile descriptions and rejects origin-less or host-wide publisher claims", () => {
  expect(() =>
    parseIndexSources({
      schemaVersion: 1,
      sources: [{ kind: "feed", origin: "https://github.com", url: "https://github.com/x" }],
    }),
  ).toThrow("Invalid publisher origin");
  expect(() =>
    parseIndexSources({
      schemaVersion: 1,
      sources: [
        { kind: "feed", origin: "http://forge.example/a/b", url: "http://forge.example/a/b/f" },
      ],
    }),
  ).toThrow("url-not-https");
  expect(sanitizeDescription("\u001b[2JHi\u202e\u0000 there\n")).toBe("[2JHi there");
  expect(
    parseIndexSources({
      schemaVersion: 1,
      sources: [{ kind: "feed", origin: ORIGIN, url: `${ORIGIN}/feed.json` }],
    }).sources,
  ).toHaveLength(1);
});

it("pins the validated address, retains Host/SNI and streams the body over real TLS", async () => {
  const cert = readFileSync(new URL("../../../../fixtures/mcp-https-cert.pem", import.meta.url));
  const key = readFileSync(new URL("../../../../fixtures/mcp-https-key.pem", import.meta.url));
  const seen: {
    host: string | undefined;
    cookie: string | undefined;
    encoding: string | undefined;
  }[] = [];
  const peer = createServer({ cert, key }, (request, response) => {
    seen.push({
      host: request.headers.host,
      cookie: request.headers.cookie,
      encoding: request.headers["accept-encoding"],
    });
    response.end('{"ok":true}');
  });
  peer.listen(0, "127.0.0.1");
  await once(peer, "listening");
  const address = peer.address();
  if (!address || typeof address === "string") throw new Error("missing port");
  try {
    const url = new URL(`https://localhost:${address.port}/index.json`);
    const response = await httpsSafeTransport({
      url,
      address: { address: "127.0.0.1", family: 4 },
      headers: { accept: "application/json", "accept-encoding": "identity" },
      signal: AbortSignal.timeout(5000),
    });
    const chunks: Uint8Array[] = [];
    for await (const chunk of response.body) chunks.push(chunk);
    expect(response.status).toBe(200);
    expect(Buffer.concat(chunks).toString()).toBe('{"ok":true}');
    expect(seen).toEqual([
      { host: `localhost:${address.port}`, cookie: undefined, encoding: "identity" },
    ]);
  } finally {
    const closed = once(peer, "close");
    peer.close();
    peer.closeAllConnections();
    await closed;
  }
});

it("never verifies artifacts beyond what the installer would accept", () => {
  expect(CRAWL_LIMITS.artifactBytes).toBe(ARCHIVE_LIMITS.archiveBytes);
});
