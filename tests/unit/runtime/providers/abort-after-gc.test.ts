import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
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
afterEach(() => {
  installNetworkProxy(proxySetting);
  globalThis.fetch = nativeFetch;
});

async function listen(handler: RequestListener): Promise<{ server: Server; origin: string }> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => void server.listen(0, "127.0.0.1", resolve));
  return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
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
    let closed = false;
    const { server, origin } = await listen((request, response) => {
      request.resume();
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.flushHeaders();
      // Kiro frames are binary, so its stream is left silent; a comment line is fine for the rest.
      const beat = setInterval(() => response.write(": beat\n\n"), 20);
      if (request.url === "/kiro") clearInterval(beat);
      response.on("close", () => {
        closed = true;
        clearInterval(beat);
      });
    });
    if (route === "proxy") installNetworkProxy(origin);
    const turn = new AbortController();
    const url =
      route === "proxy"
        ? "http://provider.test/v1"
        : `${origin}/${open === viaCustomEndpoint ? "v1" : "kiro"}`;
    const drain = await open(url, turn.signal);
    const drained = drain().catch(() => undefined);
    for (let round = 0; round < 5; round++) {
      await sleep(60);
      gc();
    }
    turn.abort();
    await Promise.race([drained, sleep(3000)]);
    await sleep(100);
    const stopped = closed;
    server.closeAllConnections();
    server.close();
    expect(stopped).toBe(true);
  },
);

it("hands back a 302 as a failure and never follows it", async () => {
  const paths: string[] = [];
  const { server, origin } = await listen((request, response) => {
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
  server.closeAllConnections();
  server.close();
  expect(paths).toEqual(["/v1", "/kiro"]);
});
