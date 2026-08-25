import { once } from "node:events";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { isIP } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { pinnedFetch, pinnedRequestOptions } from "../src/utils/safe-fetch-transport.ts";
import {
  defaultSafeFetchIO,
  safeFetchText,
  type SafeFetchInit,
  type SafeFetchIO,
} from "../src/utils/safe-fetch.ts";

const PROXY_ENV_KEYS = [
  "HTTP_PROXY",
  "http_proxy",
  "HTTPS_PROXY",
  "https_proxy",
  "ALL_PROXY",
  "all_proxy",
  "NO_PROXY",
  "no_proxy",
];

const servers: Server[] = [];
const restoreEnv = new Map<string, string | undefined>();

function setProxyEnv(key: string, value: string | undefined): void {
  if (!restoreEnv.has(key)) restoreEnv.set(key, process.env[key]);
  if (value === undefined) Reflect.deleteProperty(process.env, key);
  else process.env[key] = value;
}

/** A proxy named in the ambient environment would take the request off the pin. */
function clearProxyEnv(): void {
  for (const key of PROXY_ENV_KEYS) setProxyEnv(key, undefined);
}

interface Seen {
  readonly host: string | undefined;
  readonly url: string | undefined;
  readonly headers: IncomingHttpHeaders;
}

async function listen(seen: Seen[], body = "pinned-body"): Promise<number> {
  const server = createServer((request, response) => {
    seen.push({ host: request.headers.host, url: request.url, headers: request.headers });
    if (request.url === "/redirect") {
      response.writeHead(302, { location: "/final" });
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/plain" });
    response.end(body);
  });
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("no server port");
  return address.port;
}

afterEach(async () => {
  for (const [key, value] of restoreEnv) {
    if (value === undefined) Reflect.deleteProperty(process.env, key);
    else process.env[key] = value;
  }
  restoreEnv.clear();
  await Promise.all(
    servers.splice(0).map(async (server) => {
      server.close();
      await once(server, "close");
    }),
  );
});

function recordingIO(inits: SafeFetchInit[], addresses: Record<string, string[]>): SafeFetchIO {
  return {
    fetch: async (url, init) => {
      inits.push(init);
      return url.endsWith("/redirect")
        ? new Response(null, { status: 302, headers: { location: "https://second.test/end" } })
        : new Response("ok", { status: 200 });
    },
    resolve: async (hostname) => addresses[hostname],
  };
}

describe("safe fetch address pinning", () => {
  it("hands each hop the addresses that hop was checked at", async () => {
    const inits: SafeFetchInit[] = [];
    await safeFetchText(
      { url: "https://first.test/redirect", headers: {} },
      recordingIO(inits, { "first.test": ["93.184.216.34"], "second.test": ["93.184.216.35"] }),
    );

    expect(inits.map((init) => init.pinnedAddresses)).toEqual([
      ["93.184.216.34"],
      ["93.184.216.35"],
    ]);
  });

  it("pins nothing for a literal address, which was never resolved", async () => {
    const inits: SafeFetchInit[] = [];
    await safeFetchText(
      { url: "https://93.184.216.34/config", headers: {} },
      recordingIO(inits, {}),
    );

    expect(inits.map((init) => init.pinnedAddresses)).toEqual([[]]);
  });

  it("pins nothing where the runtime has no resolver", async () => {
    const inits: SafeFetchInit[] = [];
    await safeFetchText(
      { url: "https://first.test/config", headers: {} },
      { ...recordingIO(inits, {}), resolve: async () => undefined },
    );

    expect(inits.map((init) => init.pinnedAddresses)).toEqual([[]]);
  });

  // The whole point of the pin: the name is never handed to a resolver, so a
  // record that answered the check and then changed cannot move the connection.
  it("connects to the pinned address without resolving the hostname", async () => {
    const seen: Seen[] = [];
    const port = await listen(seen);

    const response = await pinnedFetch({
      url: new URL(`http://never-resolves.invalid:${port}/config`),
      headers: { accept: "application/json" },
      addresses: ["127.0.0.1"],
    });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("pinned-body");
    expect(seen).toHaveLength(1);
    expect(seen[0]?.host).toBe(`never-resolves.invalid:${port}`);
    expect(seen[0]?.headers["accept"]).toBe("application/json");
  });

  // Pinning is only worth having while the certificate check is the ordinary
  // one; a pin bought by accepting any certificate would be a worse trade.
  it("leaves TLS verification alone and keeps the hostname as the TLS identity", () => {
    const options = pinnedRequestOptions(
      {
        url: new URL("https://gateway.test/v1/config"),
        headers: { authorization: "Bearer secret-token" },
        addresses: ["93.184.216.34"],
      },
      isIP,
    );

    expect(options.servername).toBe("gateway.test");
    expect(options.hostname).toBe("gateway.test");
    expect(options).not.toHaveProperty("rejectUnauthorized");
    expect(options).not.toHaveProperty("checkServerIdentity");
    expect(options).not.toHaveProperty("ca");
    expect(options.agent).toBe(false);
    expect(options.headers).toMatchObject({
      authorization: "Bearer secret-token",
      "accept-encoding": "identity",
    });
  });

  it("refuses to connect when no pinned address fits the requested family", async () => {
    const seen: Seen[] = [];
    const port = await listen(seen);

    await expect(
      pinnedFetch({
        url: new URL(`http://never-resolves.invalid:${port}/config`),
        headers: {},
        addresses: ["not-an-address"],
      }),
    ).rejects.toThrow(/ENOTFOUND|no checked address/u);
    expect(seen).toEqual([]);
  });

  it("reads a response end to end over the default boundary", async () => {
    const seen: Seen[] = [];
    const port = await listen(seen);
    clearProxyEnv();
    const io = await defaultSafeFetchIO();

    const result = await safeFetchText(
      {
        url: `http://never-resolves.invalid:${port}/config`,
        headers: { accept: "application/json" },
        allowPrivateDestination: true,
      },
      { fetch: io.fetch, resolve: async () => ["127.0.0.1"] },
    );

    expect(result.ok).toBe(true);
    expect(result.text).toBe("pinned-body");
    expect(seen.map((entry) => entry.url)).toEqual(["/config"]);
    // Nothing here decompresses, so the transport does not ask for an encoding.
    expect(seen[0]?.headers["accept-encoding"]).toBe("identity");
  });

  it("caps a body read over the pinned transport", async () => {
    const seen: Seen[] = [];
    const port = await listen(seen, "x".repeat(4096));
    clearProxyEnv();
    const io = await defaultSafeFetchIO();

    await expect(
      safeFetchText(
        {
          url: `http://never-resolves.invalid:${port}/config`,
          headers: {},
          allowPrivateDestination: true,
          maxBytes: 16,
        },
        { fetch: io.fetch, resolve: async () => ["127.0.0.1"] },
      ),
    ).rejects.toThrow(/exceeds 16 byte cap/u);
  });

  // A proxy resolves the name at its own end, so there is nothing left to pin
  // and the request goes back through the ordinary fetch - which means this
  // hostname is resolved for real, and does not resolve.
  it("does not pin when a proxy is configured for the target", async () => {
    const seen: Seen[] = [];
    const port = await listen(seen);
    clearProxyEnv();
    setProxyEnv("HTTP_PROXY", `http://127.0.0.1:${port}`);
    const io = await defaultSafeFetchIO();

    await expect(
      safeFetchText(
        {
          url: `http://never-resolves.invalid:${port}/config`,
          headers: {},
          allowPrivateDestination: true,
        },
        { fetch: io.fetch, resolve: async () => ["127.0.0.1"] },
      ),
    ).rejects.toThrow(/fetch failed|ENOTFOUND|getaddrinfo|Unable to connect/u);
    expect(seen).toEqual([]);
  });
});
