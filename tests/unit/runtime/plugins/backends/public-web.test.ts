import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type RequestListener,
} from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, expect, it } from "vitest";
import type { PluginHostEffectSpec } from "../../../../../packages/protocol/src/plugin-host-contract.ts";
import { PrivateNetworkDestinations } from "../../../../../packages/runtime/src/plugins/backends/destinations.ts";
import { NetworkRequestBackend } from "../../../../../packages/runtime/src/plugins/backends/network.ts";
import {
  pluginConsentPreparation,
  type PluginConsentTarget,
} from "../../../../../packages/runtime/src/plugins/dispatch-effects.ts";
import type { EffectBackendContext } from "../../../../../packages/runtime/src/plugins/effects.ts";
import { createGrantService } from "../../../../../packages/runtime/src/service/grants.ts";
import { openJournal } from "../../../../../packages/runtime/src/storage/journal.ts";

type NetworkEffect = Extract<PluginHostEffectSpec, { kind: "network.request" }>;
const effect = (url: string, extra: Partial<NetworkEffect> = {}): NetworkEffect => ({
  kind: "network.request",
  destinationId: "host:public-web",
  destinationRevision: "1",
  method: "GET",
  url,
  headers: { Accept: "text/html" },
  body: "",
  ...extra,
});

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});
function folder(): string {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-public-web-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
const context = () =>
  ({
    occurrence: {
      instance: {
        profileId: "p",
        generation: "g",
        configRevision: "c",
        stateNamespace: "ns",
        package: { origin: "bundled", id: "web", digest: `sha256:${"a".repeat(64)}` },
      },
      runId: "run",
      configRevision: "c",
      permissionMode: "declared",
      operationId: "op",
    },
    occurrenceId: "occ",
    actionId: "act",
    actionRevision: "1",
    signal: new AbortController().signal,
    deadline: performance.now() + 10_000,
    assertCurrent() {},
  }) as unknown as EffectBackendContext;

/**
 * The real backend, with DNS injected and the TLS socket swapped for a plain one to a local
 * server. `sent` records what the backend asked the transport to do, including the pinned address.
 */
async function backend(
  handler: RequestListener,
  answers: Record<string, { address: string; family: number }[]>,
) {
  const server = createServer(handler);
  await new Promise<void>((done) => void server.listen(0, "127.0.0.1", done));
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address() as { port: number };
  const sent: { url: string; pinned: string; headers: IncomingMessage["headers"] }[] = [];
  const transport = ((url: URL, options: Parameters<typeof httpRequest>[1], respond: never) => {
    let pinned = "";
    (
      options as { lookup: (h: string, o: object, cb: (e: null, a: string) => void) => void }
    ).lookup(url.hostname, {}, (_error, address) => (pinned = address));
    sent.push({ url: url.href, pinned, headers: (options as { headers: never }).headers });
    const request = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path: url.pathname + url.search,
        headers: sent.at(-1)?.headers,
        agent: false,
      },
      respond,
    );
    // The backend writes once TLS is up; the plain local socket stands in for it.
    request.once("socket", (socket) => socket.once("connect", () => socket.emit("secureConnect")));
    return request;
  }) as unknown as typeof httpRequest;
  const root = folder();
  mkdirSync(join(root, "workspace"));
  const network = new NetworkRequestBackend(
    new PrivateNetworkDestinations(join(root, "private"), join(root, "workspace")),
    async () => ({}),
    async (host) => answers[host] ?? [],
    undefined,
    undefined,
    transport,
  );
  const send = async (request: NetworkEffect) => {
    const slot = await network.prepare(request, context());
    try {
      return (await slot.dispatch()) as Record<string, unknown>;
    } finally {
      slot.release();
    }
  };
  return { sent, send };
}
const PUBLIC = [{ address: "93.184.216.34", family: 4 }];

it("sends a public GET to the checked address and reports a redirect without following it", async () => {
  const { sent, send } = await backend(
    (request, response) => {
      if (request.url === "/moved") response.writeHead(302, { location: "https://two.example/" });
      else response.setHeader("set-cookie", "a=b");
      response.end("page");
    },
    { "one.example": PUBLIC },
  );
  expect(await send(effect("https://one.example/?q=1"))).toMatchObject({
    statusCode: 200,
    body: "page",
  });
  expect(await send(effect("https://one.example/moved"))).toMatchObject({
    statusCode: 302,
    location: "https://two.example/",
  });
  expect(sent.map((request) => [request.url, request.pinned])).toEqual([
    ["https://one.example/?q=1", "93.184.216.34"],
    ["https://one.example/moved", "93.184.216.34"],
  ]);
  expect(Object.keys(sent[0]?.headers ?? {}).toSorted()).toEqual([
    "Accept",
    "Accept-Encoding",
    "User-Agent",
  ]);
});

it("refuses every non-public address, resolved or literal, and sends nothing", async () => {
  const answers = {
    "loop.example": [{ address: "127.0.0.1", family: 4 }],
    "lan.example": [{ address: "192.168.1.1", family: 4 }],
    "meta.example": [{ address: "169.254.169.254", family: 4 }],
    "six.example": [{ address: "fd00::1", family: 6 }],
    "mapped.example": [{ address: "::ffff:127.0.0.1", family: 6 }],
    // One public answer does not carry a private one.
    "mixed.example": [...PUBLIC, { address: "10.0.0.1", family: 4 }],
  };
  const { sent, send } = await backend((_request, response) => response.end(), answers);
  for (const host of [
    ...Object.keys(answers),
    "localhost",
    "127.1",
    "0x7f000001",
    "[::1]",
    "[::ffff:10.0.0.1]",
    "[64:ff9b::7f00:1]",
    "0.0.0.0",
  ])
    await expect(send(effect(`https://${host}/`)), host).rejects.toThrow(
      /not-authorized|unavailable/u,
    );
  expect(sent).toEqual([]);
});

it("refuses anything but a plain https GET", async () => {
  const { sent, send } = await backend((_request, response) => response.end(), {
    "one.example": PUBLIC,
  });
  const url = "https://one.example/";
  for (const request of [
    effect("http://one.example/"),
    effect("https://user:pass@one.example/"),
    effect(url, { method: "POST", body: "x" }),
    effect(url, { headers: { Authorization: "Bearer x" } }),
    effect(url, { headers: { Cookie: "a=b" } }),
    effect(url, { headers: { "X-Data": "secret" } }),
    effect(url, { destinationRevision: "2" }),
    effect(url, { saveTo: "page" }),
  ])
    await expect(send(request)).rejects.toThrow("not-authorized");
  expect(sent).toEqual([]);
});

it("carries a page larger than a host frame whole", async () => {
  const page = randomBytes(60_000).toString("base64");
  const { send } = await backend((_request, response) => response.end(page), {
    "one.example": PUBLIC,
  });
  const reply = await send(effect("https://one.example/"));
  expect(reply["bodyEncoding"]).toBe("gzip-base64");
  const packed = reply["body"] as string;
  expect(packed.length).toBeLessThanOrEqual(56 * 1024);
  const text = gunzipSync(Buffer.from(packed, "base64")).toString();
  expect(page.startsWith(text)).toBe(true);
  expect(text.length).toBeGreaterThan(48_000);
  expect(reply["truncated"]).toBe(text.length < page.length);
});

it("asks per exact origin, even for a package that declared the capability", async () => {
  const journal = await openJournal(join(folder(), "journal.sqlite"));
  cleanups.push(() => journal.close());
  const grants = createGrantService({ store: journal.grants, workspaceId: "w", notify() {} });
  const asked: PluginConsentTarget[] = [];
  const prepare = pluginConsentPreparation(grants.enforcement, async (target) => {
    asked.push(target);
    const offers = await grants.offers(target);
    const always = offers.offers.find((offer) => offer.scope.kind === "workspace");
    await grants.decide(
      target.approvalId,
      target.target,
      {
        decision: "always-workspace",
        offerId: always?.id ?? "",
        expectedEpoch: offers.epoch,
        revision: offers.revision,
        highRiskConfirmed: true,
      },
      () => true,
    );
    return true;
  });
  const read = async (url: string) =>
    prepare(effect(url), context(), (await grants.read("p")).epoch);
  for (const url of [
    "https://one.example/a",
    "https://one.example/b?q=1",
    "https://sub.one.example/",
    "https://one.example:8443/",
    "https://two.example/",
  ])
    await read(url);
  expect(asked.map((target) => target.target.selector.destinationId)).toEqual([
    "https://one.example",
    "https://sub.one.example",
    "https://one.example:8443",
    "https://two.example",
  ]);
  expect(asked[0]?.target.operation).toContain("https://one.example/a");
  await expect(read("https://192.168.0.1/")).rejects.toThrow("not-authorized");
  expect(asked).toHaveLength(4);
});
