import { once } from "node:events";
import { readFileSync } from "node:fs";
import type * as Fs from "node:fs";
import { createServer, type RequestOptions } from "node:https";
import type * as Https from "node:https";
import type { IncomingMessage } from "node:http";
import type { TLSSocket } from "node:tls";
import { expect, it, vi } from "vitest";
import { preparePinnedMcpFetch } from "./pinned-http.ts";

vi.mock("node:https", async (original) => {
  const https = await original<typeof Https>();
  // The mock factory is hoisted before static value imports initialize.
  const fs = await vi.importActual<typeof Fs>("node:fs");
  const ca = fs.readFileSync(
    new URL("../../../../tests/fixtures/mcp-https-cert.pem", import.meta.url),
  );
  return {
    ...https,
    request: (url: URL, options: RequestOptions, callback: (response: IncomingMessage) => void) =>
      https.request(url, { ...options, ca }, callback),
  };
});

const privateDns = async () => [{ address: "10.0.0.7", family: 4 }];

it("refuses private DNS answers for public HTTPS names unless explicitly allowed", async () => {
  const signal = new AbortController().signal;
  await expect(
    preparePinnedMcpFetch("https://public.example/mcp", false, signal, privateDns),
  ).rejects.toThrow("Destination address refused");
  await expect(
    preparePinnedMcpFetch("https://public.example/mcp", true, signal, privateDns),
  ).resolves.toBeTypeOf("function");
  await expect(
    preparePinnedMcpFetch("https://public.example/mcp", false, signal, async () => [
      { address: "8.8.8.8", family: 4 },
    ]),
  ).resolves.toBeTypeOf("function");
  await expect(
    preparePinnedMcpFetch("https://public.example/mcp", false, signal, async () => [
      { address: "8.8.8.8", family: 4 },
      { address: "169.254.169.254", family: 4 },
    ]),
  ).rejects.toThrow("Destination address refused");
});

it("pins DNS for successive HTTPS requests while retaining Host and verified TLS SNI", async () => {
  const cert = readFileSync(
    new URL("../../../../tests/fixtures/mcp-https-cert.pem", import.meta.url),
  );
  const key = readFileSync(
    new URL("../../../../tests/fixtures/mcp-https-key.pem", import.meta.url),
  );
  const hosts: string[] = [];
  const names: string[] = [];
  const peer = createServer({ cert, key }, (request, response) => {
    request.resume();
    hosts.push(request.headers.host ?? "");
    names.push((request.socket as TLSSocket).servername || "");
    response.end("pinned");
  });
  peer.listen(0, "127.0.0.1");
  await once(peer, "listening");
  const address = peer.address();
  if (!address || typeof address === "string") throw new Error("missing port");
  const endpoint = `https://localhost:${address.port}/mcp`;
  let answer = "127.0.0.1";
  let resolutions = 0;
  const controller = new AbortController();
  try {
    const fetch = await preparePinnedMcpFetch(endpoint, true, controller.signal, async () => {
      resolutions++;
      return [{ address: answer, family: 4 }];
    });
    expect(await (await fetch(endpoint, { method: "POST", body: "first" })).text()).toBe("pinned");
    answer = "127.0.0.2";
    expect(
      await (
        await fetch(endpoint, {
          method: "POST",
          body: "second",
          signal: AbortSignal.timeout(1000),
        })
      ).text(),
    ).toBe("pinned");
    expect(resolutions).toBe(1);
    expect(hosts).toEqual([`localhost:${address.port}`, `localhost:${address.port}`]);
    expect(names).toEqual(["localhost", "localhost"]);
  } finally {
    controller.abort();
    const closed = once(peer, "close");
    peer.close();
    peer.closeAllConnections();
    await closed;
  }
});

it("contains an out-of-range HTTP status as a request failure", async () => {
  const cert = readFileSync(
    new URL("../../../../tests/fixtures/mcp-https-cert.pem", import.meta.url),
  );
  const key = readFileSync(
    new URL("../../../../tests/fixtures/mcp-https-key.pem", import.meta.url),
  );
  let status = 600;
  const peer = createServer({ cert, key }, (request, response) => {
    request.resume();
    response.writeHead(status);
    response.end("body");
  });
  peer.listen(0, "127.0.0.1");
  await once(peer, "listening");
  const address = peer.address();
  if (!address || typeof address === "string") throw new Error("missing port");
  const endpoint = `https://localhost:${address.port}/mcp`;
  const controller = new AbortController();
  try {
    const fetch = await preparePinnedMcpFetch(endpoint, true, controller.signal, async () => [
      { address: "127.0.0.1", family: 4 },
    ]);
    await expect(fetch(endpoint, { method: "POST", body: "{}" })).rejects.toThrow(
      "MCP server returned an invalid HTTP response",
    );
    status = 200;
    expect(await (await fetch(endpoint, { method: "POST", body: "{}" })).text()).toBe("body");
  } finally {
    controller.abort();
    const closed = once(peer, "close");
    peer.close();
    peer.closeAllConnections();
    await closed;
  }
});
