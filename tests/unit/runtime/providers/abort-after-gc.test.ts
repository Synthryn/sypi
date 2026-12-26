import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { setImmediate as nextTurn } from "node:timers/promises";
import v8 from "node:v8";
import vm from "node:vm";
import { afterEach, expect, it } from "vitest";
import {
  installNetworkProxy,
  networkProxySetting,
} from "../../../../packages/runtime/src/network-proxy.ts";
import { customEndpointTransport } from "../../../../packages/runtime/src/providers/custom-endpoint/index.ts";
import { streamKiro } from "../../../../packages/runtime/src/providers/kiro/stream.ts";

v8.setFlagsFromString("--expose-gc");
const gc = vm.runInNewContext("gc") as () => void;

const nativeFetch = globalThis.fetch;
const proxySetting = networkProxySetting();
const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
  installNetworkProxy(proxySetting);
  globalThis.fetch = nativeFetch;
});

async function listen(handler: RequestListener): Promise<{ origin: string }> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => void server.listen(0, "127.0.0.1", resolve));
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

const viaCustomEndpoint = async (url: string, signal: AbortSignal) => {
  const response = await customEndpointTransport.send(
    { url, method: "POST", headers: new Headers(), body: "{}", signal },
    { fetcher: fetch, token: "k", settings: { url }, now: Date.now, protect: () => {} } as never,
  );
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  return async () => {
    while (!(await reader.read()).done);
  };
};

// Plain fetch: the provider transports refuse a plain-HTTP host that is not loopback.
const viaFetch = async (url: string, signal: AbortSignal) => {
  const response = await fetch(url, { redirect: "manual", signal });
  return async () => void (await response.text());
};

const kiro = (url: string, signal?: AbortSignal) =>
  streamKiro({
    region: "us-east-1",
    token: "k",
    request: {} as never,
    ...(signal && { signal }),
    fetcher: (_, init) => fetch(url, init),
  });

it.each([
  ["a provider transport", "", viaCustomEndpoint],
  [
    "the Kiro stream",
    "",
    async (url: string, signal: AbortSignal) => {
      const events = kiro(url, signal);
      const first = events.next();
      // Awaited by the drain; the handler only keeps an early abort from counting as unhandled.
      first.catch(() => undefined);
      return async () => void (await first);
    },
  ],
  ["a proxied request", "proxy", viaFetch],
] as const)(
  "an abort still closes the connection of %s after a garbage collection",
  async (_, route, open) => {
    // The lib target predates Promise.withResolvers.
    let markOpened!: () => void;
    let markClosed!: () => void;
    const opened = new Promise<void>((resolve) => (markOpened = resolve));
    const closed = new Promise<void>((resolve) => (markClosed = resolve));
    const { origin } = await listen((request, response) => {
      request.resume();
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.flushHeaders();
      // Kiro frames are binary, so its stream is left silent; a comment line is fine for the rest.
      const beat = setInterval(() => response.write(": beat\n\n"), 20);
      if (request.url === "/kiro") clearInterval(beat);
      response.on("close", () => {
        clearInterval(beat);
        markClosed();
      });
      markOpened();
    });
    if (route === "proxy") installNetworkProxy(origin);
    const turn = new AbortController();
    const url =
      route === "proxy"
        ? "http://provider.test/v1"
        : `${origin}/${open === viaCustomEndpoint ? "v1" : "kiro"}`;
    const drain = await open(url, turn.signal);
    const drained = drain().catch(() => undefined);
    await opened;
    // Many turns: the client must take the headers and drop its own references before a collection.
    for (let round = 0; round < 50; round++) {
      await nextTurn();
      gc();
    }
    turn.abort();
    // Without the fix the server never sees the close, and the test times out here.
    await expect(closed).resolves.toBeUndefined();
    await drained;
  },
);

it("hands back a 302 as a failure and never follows it", async () => {
  const paths: string[] = [];
  const { origin } = await listen((request, response) => {
    paths.push(request.url ?? "");
    response.writeHead(302, { location: "/elsewhere" });
    response.end();
  });
  const sent = await customEndpointTransport.send(
    { url: `${origin}/v1`, method: "POST", headers: new Headers(), body: "{}", signal: undefined },
    {
      fetcher: fetch,
      token: "k",
      settings: { url: `${origin}/v1` },
      now: Date.now,
      protect: () => {},
    } as never,
  );
  expect(sent.status).toBe(302);
  await expect(kiro(`${origin}/kiro`).next()).rejects.toMatchObject({ status: 302 });
  expect(paths).toEqual(["/v1", "/kiro"]);
});
