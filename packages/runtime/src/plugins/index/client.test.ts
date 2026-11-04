import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  createFakeNetwork,
  manifestFor,
  ORIGIN,
  sha256,
  type FakeNetwork,
} from "../../../../../tests/helpers/index-network.ts";
import { readBundledPackageCatalog } from "../catalog.ts";
import { crawlIndex } from "./crawler.ts";
import {
  DEFAULT_HOSTED_INDEX_URL,
  createHostedIndexClient,
  isHostedEntry,
  listPackages,
  resolveHostedIndexConfiguration,
} from "./client.ts";
import { createSafeFetcher } from "./safe-fetch.ts";
import type { HostedIndex } from "./schema.ts";

const INDEX_URL = "https://index.example/sypi/index.json";
const MANIFEST_URL = `${ORIGIN}/raw/tag/v1.0.0/sypi-plugin.json`;
const ARTIFACT_URL = `${ORIGIN}/releases/download/v1.0.0/widget.tgz`;
const ARCHIVE = new Uint8Array([0x1f, 0x8b, 8, 0, 1]);
const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true });
});

async function build(
  overrides: { artifact?: Uint8Array; description?: string } = {},
  previous?: HostedIndex,
): Promise<HostedIndex> {
  const network = createFakeNetwork();
  const artifact = overrides.artifact ?? ARCHIVE;
  network.routes.set(MANIFEST_URL, { body: JSON.stringify(manifestFor()) });
  network.routes.set(ARTIFACT_URL, { body: artifact });
  const { index } = await crawlIndex({
    fetcher: createSafeFetcher({ transport: network.transport, resolver: network.resolver }),
    ...(previous ? { previous } : {}),
    sources: {
      schemaVersion: 1,
      sources: [
        {
          kind: "release",
          origin: ORIGIN,
          tag: "v1.0.0",
          manifestUrl: MANIFEST_URL,
          artifactUrl: ARTIFACT_URL,
          artifactSha256: sha256(artifact),
          description: overrides.description ?? "Widget tools",
        },
      ],
    },
  });
  return index;
}

async function clientFor(network: FakeNetwork) {
  const directory = await mkdtemp(join(tmpdir(), "sypi-index-"));
  directories.push(directory);
  return {
    directory: join(directory, "cache"),
    client: (cache = join(directory, "cache")) =>
      createHostedIndexClient({
        url: INDEX_URL,
        cacheDirectory: cache,
        fetcher: createSafeFetcher({ transport: network.transport, resolver: network.resolver }),
        now: () => new Date("2026-02-03T04:05:06.000Z"),
      }),
  };
}

it("makes no request until a refresh and sends only a bare GET with no local data", async () => {
  const network = createFakeNetwork();
  const { client } = await clientFor(network);
  const hosted = client();
  expect(await hosted.readCache()).toBeUndefined();
  expect(network.requests).toEqual([]);
  network.routes.set(INDEX_URL, { body: JSON.stringify(await build()) });
  const result = await hosted.refresh();
  expect(result.status).toBe("fresh");
  expect(network.requests).toHaveLength(1);
  const [request] = network.requests;
  expect(request?.url.href).toBe(INDEX_URL);
  expect(request?.url.search).toBe("");
  expect(Object.keys(request?.headers ?? {}).toSorted()).toEqual([
    "accept",
    "accept-encoding",
    "user-agent",
  ]);
});

it("serves the cache when offline or invalid and keeps the cache owner-only", async () => {
  const network = createFakeNetwork();
  const { client, directory } = await clientFor(network);
  const hosted = client();
  network.routes.set(INDEX_URL, { body: JSON.stringify(await build()) });
  expect((await hosted.refresh()).status).toBe("fresh");
  expect((await stat(join(directory, "plugin-index.json"))).mode & 0o777).toBe(0o600);
  expect((await stat(directory)).mode & 0o777).toBe(0o700);
  // Offline.
  network.routes.delete(INDEX_URL);
  const offline = await hosted.refresh();
  expect(offline).toMatchObject({ status: "cached", reason: "http-404" });
  expect(offline.status === "cached" && offline.index.packages).toHaveLength(1);
  // Garbage from the network never replaces a good cache.
  network.routes.set(INDEX_URL, { body: "<html>captive portal</html>" });
  expect(await hosted.refresh()).toMatchObject({ status: "cached", reason: "index-invalid" });
  expect((await hosted.readCache())?.index.packages).toHaveLength(1);
  // A corrupted cache file is an empty cache, not a crash.
  await writeFile(join(directory, "plugin-index.json"), "{not json");
  expect(await client().readCache()).toBeUndefined();
  network.routes.delete(INDEX_URL);
  expect(await client().refresh()).toMatchObject({ status: "unavailable" });
});

it("rejects rollback and same-revision rewrites and hides a changed pin for an installed version", async () => {
  const network = createFakeNetwork();
  const { client } = await clientFor(network);
  const hosted = client();
  const first = await build();
  network.routes.set(INDEX_URL, { body: JSON.stringify({ ...first, revision: 5 }) });
  expect((await hosted.refresh()).status).toBe("fresh");
  network.routes.set(INDEX_URL, { body: JSON.stringify({ ...first, revision: 4 }) });
  expect(await hosted.refresh()).toMatchObject({ status: "cached", reason: "index-rollback" });
  // Same revision, different content.
  const swapped = await build({ artifact: new Uint8Array([0x1f, 0x8b, 8, 7, 7]) });
  network.routes.set(INDEX_URL, { body: JSON.stringify({ ...swapped, revision: 5 }) });
  expect(await hosted.refresh()).toMatchObject({
    status: "cached",
    reason: "index-revision-conflict",
  });
  // Newer revision re-pinning the same version with a new digest: hidden, original pin kept.
  network.routes.set(INDEX_URL, { body: JSON.stringify({ ...swapped, revision: 6 }) });
  const refreshed = await hosted.refresh();
  expect(refreshed.status === "fresh" && refreshed.index.packages).toEqual([]);
  expect(refreshed.status === "fresh" && refreshed.hidden).toEqual([`${ORIGIN}#widget@1.0.0`]);
  const stillPinned = await hosted.readCache();
  expect(stillPinned?.index.packages[0]?.artifactSha256).toBe(first.packages[0]?.artifactSha256);
});

it("rejects tampered hosted entries before they reach the listing", async () => {
  const network = createFakeNetwork();
  const { client } = await clientFor(network);
  const good = JSON.parse(JSON.stringify(await build())) as Record<string, unknown> & {
    packages: Record<string, unknown>[];
  };
  const entry = good.packages[0] as Record<string, unknown>;
  const attacks: Record<string, unknown>[] = [
    { provenance: "official" },
    { artifactUrl: "https://evil.example/acme/widget/w.tgz" },
    {
      manifestUrl: "http://forge.example/acme/widget/m.json",
      source: "http://forge.example/acme/widget/m.json",
    },
    { artifactUrl: "https://10.0.0.5/acme/widget/w.tgz" },
    { origin: "https://forge.example" },
    { artifactSha256: "sha256:zz" },
    { id: "../escape" },
  ];
  for (const change of attacks) {
    const hosted = client();
    network.routes.set(INDEX_URL, {
      body: JSON.stringify({ ...good, packages: [{ ...entry, ...change }] }),
    });
    expect(await hosted.refresh(), JSON.stringify(change)).toMatchObject({
      status: "unavailable",
      reason: "index-invalid",
    });
  }
});

it("strips control and bidi characters from publisher text and cannot shadow bundled packages", async () => {
  const network = createFakeNetwork();
  const { client } = await clientFor(network);
  const index = await build({ description: "\u001b]0;pwn\u0007Useful\u202e tool" });
  network.routes.set(INDEX_URL, { body: JSON.stringify(index) });
  const result = await client().refresh();
  const hosted = result.status === "fresh" ? result.index : undefined;
  expect(hosted?.packages[0]?.description).toBe("]0;pwn Useful tool");
  const bundled = readBundledPackageCatalog();
  const listed = listPackages(bundled, hosted);
  expect(listed.slice(0, bundled.packages.length)).toEqual(bundled.packages);
  expect(listed.filter(isHostedEntry).map((entry) => entry.origin)).toEqual([ORIGIN]);
  // A hosted entry reusing a bundled origin+id is dropped, never listed beside the original.
  const shadow = listPackages(bundled, {
    ...index,
    packages: bundled.packages.slice(0, 1).map((entry) => ({
      ...(hosted?.packages[0] as NonNullable<typeof hosted>["packages"][number]),
      origin: entry.origin,
      id: entry.id,
    })),
  });
  expect(shadow).toEqual(bundled.packages);
});

it("sends a conditional request after the first fetch and treats 304 as fresh", async () => {
  const network = createFakeNetwork();
  const { client } = await clientFor(network);
  const hosted = client();
  network.routes.set(INDEX_URL, { body: JSON.stringify(await build()), headers: { etag: '"v1"' } });
  await hosted.refresh();
  network.routes.set(INDEX_URL, { status: 304 });
  const second = await hosted.refresh();
  expect(second.status).toBe("fresh");
  expect(network.requests.at(-1)?.headers["if-none-match"]).toBe('"v1"');
});

it("accepts only an https index URL and an explicit private-network opt-in", () => {
  expect(resolveHostedIndexConfiguration({})).toEqual({
    url: DEFAULT_HOSTED_INDEX_URL,
    allowPrivateAddresses: false,
  });
  expect(
    resolveHostedIndexConfiguration({
      SYPI_PLUGIN_INDEX_URL: "https://forge.lan.example/i.json",
      SYPI_PLUGIN_INDEX_ALLOW_PRIVATE: "1",
    }).allowPrivateAddresses,
  ).toBe(true);
  expect(() =>
    resolveHostedIndexConfiguration({ SYPI_PLUGIN_INDEX_URL: "http://forge.example/i.json" }),
  ).toThrow("url-not-https");
  expect(() =>
    resolveHostedIndexConfiguration({ SYPI_PLUGIN_INDEX_URL: "https://127.0.0.1/i.json" }),
  ).toThrow("url-ip-literal");
});
