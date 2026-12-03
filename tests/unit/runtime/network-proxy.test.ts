import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { connect, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { PrivateNetworkDestinations } from "../../../packages/runtime/src/plugins/backends/destinations.ts";
import { NetworkRequestBackend } from "../../../packages/runtime/src/plugins/backends/network.ts";
import { createSafeFetcher } from "../../../packages/runtime/src/plugins/index/safe-fetch.ts";
import { preparePinnedMcpFetch } from "../../../packages/runtime/src/mcp/pinned-http.ts";
import {
  checkNetworkProxySetting,
  installNetworkProxy,
  proxyFor,
} from "../../../packages/runtime/src/network-proxy.ts";
import { requestChatCompletions } from "../../../packages/runtime/src/providers/_dialects/chat-completions.ts";
import type { PluginHostEffectSpec } from "../../../packages/protocol/src/plugin-host-contract.ts";
import {
  EffectRefusal,
  type EffectBackendContext,
} from "../../../packages/runtime/src/plugins/effects.ts";

const PROXY_VARS = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
];
const SAVED = Object.fromEntries(PROXY_VARS.map((name) => [name, process.env[name]]));
const clearProxyVariables = () => {
  for (const name of PROXY_VARS) Reflect.deleteProperty(process.env, name);
};
const dir = mkdtempSync(join(realpathSync(tmpdir()), "sypi-proxy-"));
const defaults = getCACertificates("default");
let target: Server;
let targetPort = 0;
/** What the fixture proxy was asked for, in order. */
let seen: string[] = [];
let authorizations: (string | undefined)[] = [];
let proxy: Server;
let proxyUrl = "";

beforeAll(async () => {
  clearProxyVariables();
  mkdirSync(dir, { recursive: true });
  const key = join(dir, "key.pem");
  const cert = join(dir, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "1",
      "-subj",
      "/CN=provider.test",
      "-addext",
      "subjectAltName=DNS:provider.test",
    ],
    { stdio: "ignore", timeout: 10000 },
  );
  const pem = readFileSync(cert, "utf8");
  setDefaultCACertificates([...defaults, pem]);
  target = createTlsServer({ key: readFileSync(key), cert: pem }, (request, response) => {
    request.resume();
    response.setHeader("content-type", "application/json");
    response.end(chatCompletion("tunnelled"));
  });
  target.listen(0, "127.0.0.1");
  await once(target, "listening");
  targetPort = (target.address() as AddressInfo).port;
  proxy = createServer((request: IncomingMessage, response) => {
    // Plain http through the proxy arrives as an absolute-URI request.
    seen.push(`${request.method} ${request.url}`);
    request.resume();
    response.setHeader("content-type", "application/json");
    response.end(chatCompletion("forwarded"));
  });
  proxy.on("connect", (request, client) => {
    seen.push(`CONNECT ${request.url}`);
    authorizations.push(request.headers["proxy-authorization"]);
    const upstream = connect(targetPort, "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
});

afterEach(() => {
  seen = [];
  authorizations = [];
  clearProxyVariables();
  installNetworkProxy("");
});

afterAll(() => {
  for (const [name, value] of Object.entries(SAVED))
    if (value !== undefined) process.env[name] = value;
  setDefaultCACertificates(defaults);
  for (const server of [target, proxy]) {
    server.closeAllConnections();
    server.close();
  }
  rmSync(dir, { recursive: true, force: true });
});

function chatCompletion(text: string): string {
  return JSON.stringify({
    id: "c",
    object: "chat.completion",
    created: 1,
    model: "m",
    choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
  });
}
const chat = (endpoint: string) =>
  requestChatCompletions({
    selection: { accountId: "a", apiKey: "", model: "m" },
    service: "local",
    local: { endpoint, capabilities: "none" },
    body: { messages: [{ role: "user", content: "hi" }] },
  });
const get = async (address: string) => (await fetch(address)).text();
const url = (value: string) => new URL(value);
const public8 = async () => [{ address: "8.8.8.8", family: 4 }];
const private10 = async () => [{ address: "10.0.0.7", family: 4 }];

it("picks the proxy from the setting or the environment with standard NO_PROXY rules", () => {
  const env = {
    HTTPS_PROXY: "http://upper:1",
    https_proxy: "lower:2",
    HTTP_PROXY: "http://plain:3",
    NO_PROXY: "internal.example, .corp.test:8443 ,10.1.0.0/16,[::5],*.wild.test",
  };
  const pick = (value: string, override = "") =>
    proxyFor(url(value), undefined, env, override)?.host;
  expect(pick("https://api.example.com/v1")).toBe("lower:2");
  expect(pick("http://api.example.com/v1")).toBe("plain:3");
  expect(pick("https://api.example.com/v1", "http://forced:9")).toBe("forced:9");
  expect(pick("https://api.example.com/v1", "off")).toBeUndefined();
  expect(proxyFor(url("https://api.example.com"), undefined, {}, "")).toBeUndefined();
  // NO_PROXY: domain and subdomains, port-specific entries, leading dots, CIDR, IPv6, wildcard.
  expect(pick("https://internal.example/x")).toBeUndefined();
  expect(pick("https://a.internal.example/x")).toBeUndefined();
  expect(pick("https://notinternal.example/x")).toBe("lower:2");
  expect(pick("https://corp.test:8443/x")).toBe("lower:2");
  expect(pick("https://a.corp.test:8443/x")).toBeUndefined();
  expect(pick("https://a.corp.test/x")).toBe("lower:2");
  expect(pick("https://10.1.2.3/x")).toBeUndefined();
  expect(pick("https://10.2.2.3/x")).toBe("lower:2");
  expect(pick("https://[::5]/x")).toBeUndefined();
  expect(pick("https://x.wild.test/x")).toBeUndefined();
  expect(pick("https://wild.test/x")).toBe("lower:2");
  expect(
    proxyFor(url("https://anything.example"), undefined, { ...env, NO_PROXY: "*" }),
  ).toBeUndefined();
  // Loopback never uses a proxy, by name or by the address a caller pinned.
  expect(pick("https://localhost:8080/x")).toBeUndefined();
  expect(pick("http://127.0.0.1:11434/x")).toBeUndefined();
  expect(proxyFor(url("https://dev.example/x"), "127.0.0.1", env)).toBeUndefined();
  expect(proxyFor(url("https://localhost/x"), "8.8.8.8", env)?.host).toBe("lower:2");
});

it("never repeats proxy credentials in an error, yet sends them to a working proxy", async () => {
  expect(() =>
    proxyFor(url("https://a.example"), undefined, { HTTPS_PROXY: "ftp://me:hunter2@p:1" }),
  ).toThrow("HTTPS_PROXY must be http(s)://");
  expect(() => checkNetworkProxySetting("http://me:hunter2@p:1/path?x")).toThrow(
    /network\.proxy must be/,
  );
  const refusal = (() => {
    try {
      checkNetworkProxySetting("http://me:hunter2@p:1/path?x");
    } catch (error) {
      return String(error);
    }
    return "";
  })();
  expect(refusal).toContain("network.proxy");
  expect(refusal).not.toContain("hunter2");
  expect(() => checkNetworkProxySetting("http://me:hunter2@p:1")).not.toThrow();
  const auth = proxyUrl.replace("http://", "http://me:hunter2@");
  installNetworkProxy(auth);
  const reply = await chat(`https://provider.test:${targetPort}/v1/chat/completions`);
  expect(reply.text).toBe("tunnelled");
  expect(authorizations).toEqual([`Basic ${Buffer.from("me:hunter2").toString("base64")}`]);
});

it("sends a provider request through the proxy by CONNECT and other fetches by forwarding", async () => {
  installNetworkProxy(proxyUrl);
  expect((await chat(`https://provider.test:${targetPort}/v1/chat/completions`)).text).toBe(
    "tunnelled",
  );
  expect(await get("http://llm.lan.test:11434/v1/models")).toContain("forwarded");
  expect(seen).toEqual([
    `CONNECT provider.test:${targetPort}`,
    "GET http://llm.lan.test:11434/v1/models",
  ]);
});

it("lets the setting override the environment, and off or NO_PROXY bypass the proxy", async () => {
  process.env["HTTP_PROXY"] = "http://127.0.0.1:1";
  installNetworkProxy(proxyUrl);
  expect(await get("http://llm.lan.test:11434/v1/models")).toContain("forwarded");
  installNetworkProxy("");
  seen = [];
  await expect(get("http://llm.lan.test:11434/v1/models")).rejects.toThrow("fetch failed");
  expect(seen).toEqual([]);
  process.env["HTTP_PROXY"] = proxyUrl;
  process.env["NO_PROXY"] = "llm.lan.test";
  await expect(get("http://llm.lan.test:11434/v1/models")).rejects.toThrow("fetch failed");
  delete process.env["NO_PROXY"];
  expect(await get("http://llm.lan.test:11434/v1/models")).toContain("forwarded");
  installNetworkProxy("off");
  seen = [];
  await expect(get("http://llm.lan.test:11434/v1/models")).rejects.toThrow("fetch failed");
  expect(seen).toEqual([]);
});

it("tunnels an MCP request to the checked address and refuses a private one", async () => {
  installNetworkProxy(proxyUrl);
  const signal = new AbortController().signal;
  const endpoint = `https://provider.test:${targetPort}/mcp`;
  const fetchMcp = await preparePinnedMcpFetch(endpoint, false, signal, public8);
  expect(
    (await (await fetchMcp(endpoint, { method: "POST", body: "{}" })).text()).includes("tunnelled"),
  ).toBe(true);
  expect(seen).toEqual([`CONNECT 8.8.8.8:${targetPort}`]);
  seen = [];
  await expect(preparePinnedMcpFetch(endpoint, false, signal, private10)).rejects.toThrow(
    "Destination address refused",
  );
  expect(seen).toEqual([]);
  // A loopback development destination skips the proxy and still works.
  const direct = await preparePinnedMcpFetch(
    `http://127.0.0.1:${(proxy.address() as AddressInfo).port}/mcp`,
    false,
    signal,
  );
  await direct(`http://127.0.0.1:${(proxy.address() as AddressInfo).port}/mcp`, {
    method: "POST",
    body: "{}",
  });
  expect(seen).toEqual([`POST /mcp`]);
});

it("tunnels an index fetch to the checked address and refuses a private one", async () => {
  installNetworkProxy(proxyUrl);
  const allowed = await createSafeFetcher({ resolver: public8 }).fetchBytes(
    "https://provider.test/index.json",
    {
      maxBytes: 4096,
    },
  );
  expect(Buffer.from(allowed.bytes).toString()).toContain("tunnelled");
  expect(seen).toEqual(["CONNECT 8.8.8.8:443"]);
  seen = [];
  await expect(
    createSafeFetcher({ resolver: private10 }).fetchBytes("https://provider.test/index.json", {
      maxBytes: 4096,
    }),
  ).rejects.toMatchObject({ reason: "address-refused" });
  expect(seen).toEqual([]);
});

it("tunnels a plugin network request to the checked address and refuses a private one", async () => {
  installNetworkProxy(proxyUrl);
  const root = mkdtempSync(join(dir, "backend-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  const store = new PrivateNetworkDestinations(join(root, "private"), workspace);
  const destination = store.setFromUser({
    id: "hook",
    url: `https://provider.test:${targetPort}/`,
    method: "POST",
    allowPrivateAddresses: false,
    loopbackDevelopment: false,
    credentialReference: null,
  });
  const effect: Extract<PluginHostEffectSpec, { kind: "network.request" }> = {
    kind: "network.request",
    destinationId: destination.id,
    destinationRevision: destination.revision,
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: "notice",
  };
  const context = {
    signal: new AbortController().signal,
    deadline: performance.now() + 5000,
    assertCurrent() {},
  } as EffectBackendContext;
  const send = async (resolver: typeof public8) => {
    const slot = await new NetworkRequestBackend(store, async () => ({}), resolver).prepare(
      effect,
      context,
    );
    try {
      return await slot.dispatch();
    } finally {
      slot.release();
    }
  };
  expect(await send(public8)).toMatchObject({ statusCode: 200 });
  expect(seen).toEqual([`CONNECT 8.8.8.8:${targetPort}`]);
  seen = [];
  await expect(send(private10)).rejects.toBeInstanceOf(EffectRefusal);
  expect(seen).toEqual([]);
});
