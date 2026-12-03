import {
  Agent as HttpsAgent,
  request as httpsRequest,
  type AgentOptions as HttpsAgentOptions,
} from "node:https";
import { request as httpRequest, type ClientRequestArgs } from "node:http";
import { BlockList, connect as netConnect, isIP } from "node:net";
import { Readable, type Duplex } from "node:stream";
import { connect as tlsConnect, type ConnectionOptions } from "node:tls";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

/**
 * The one place outbound HTTP learns about a proxy. `network.proxy` is "" (use HTTPS_PROXY,
 * HTTP_PROXY and NO_PROXY, either case, lower case first), "off" (never proxy) or a proxy URL
 * (http or https). NO_PROXY applies to all three. Loopback destinations never use a proxy.
 *
 * https goes through a CONNECT tunnel; plain http through an absolute-URI request. Callers that
 * pin an address keep their own SSRF check: they resolve and validate the target first, and the
 * tunnel then asks the proxy for that validated address, never for the name. A proxy URL's
 * credentials only ever go into Proxy-Authorization and never into an error message.
 */
let setting = "";

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//iu;

/** The proxy a value names, or an error that does not repeat the value (it may hold a password). */
function parseProxy(value: string, label: string): URL {
  let url: URL;
  try {
    url = new URL(SCHEME.test(value) ? value : `http://${value}`);
  } catch {
    throw new Error(`${label} is not a proxy address`);
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.hostname === "" ||
    (url.pathname !== "/" && url.pathname !== "") ||
    url.search !== "" ||
    url.hash !== ""
  )
    throw new Error(`${label} must be http(s)://[user:password@]host[:port]`);
  return url;
}

/** Throws unless the value is "", "off" or a proxy address; the error never repeats the value. */
export function checkNetworkProxySetting(value: string): void {
  if (value !== "" && value !== "off") parseProxy(value, "network.proxy");
}

const loopbackNames = (host: string) => host === "localhost" || host.endsWith(".localhost");
const loopbackAddresses = new BlockList();
loopbackAddresses.addSubnet("127.0.0.0", 8, "ipv4");
loopbackAddresses.addAddress("::1", "ipv6");
const isLoopbackAddress = (address: string) => {
  const family = isIP(address);
  return family !== 0 && loopbackAddresses.check(address, family === 4 ? "ipv4" : "ipv6");
};

/** NO_PROXY: `*`, host, `.suffix`, `*.suffix`, IPv4 CIDR, each with an optional `:port`. */
function listed(url: URL, noProxy: string): boolean {
  const host = url.hostname
    .replace(/^\[|\]$/gu, "")
    .toLowerCase()
    .replace(/\.$/u, "");
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  const literal = isIP(host) !== 0;
  for (const raw of noProxy.split(/[\s,]+/u)) {
    let entry = raw.toLowerCase();
    if (entry === "") continue;
    if (entry === "*") return true;
    let entryPort: string | undefined;
    const bracketed = /^\[([^\]]+)\](?::(\d+))?$/u.exec(entry);
    if (bracketed) [, entry, entryPort] = bracketed as unknown as [string, string, string?];
    else if (entry.split(":").length === 2)
      [entry, entryPort] = entry.split(":") as [string, string];
    if (entryPort !== undefined && entryPort !== port) continue;
    const cidr = /^(\d+\.\d+\.\d+\.\d+)\/(\d+)$/u.exec(entry);
    if (cidr) {
      const [, base, bits] = cidr as unknown as [string, string, string];
      if (isIP(base) === 4 && Number(bits) <= 32 && isIP(host) === 4) {
        const list = new BlockList();
        list.addSubnet(base, Number(bits), "ipv4");
        if (list.check(host, "ipv4")) return true;
      }
      continue;
    }
    const subdomainsOnly = entry.startsWith(".") || entry.startsWith("*.");
    entry = entry.replace(/^\*?\./u, "").replace(/\.$/u, "");
    if (entry === "") continue;
    if (host === entry ? !subdomainsOnly : !literal && host.endsWith(`.${entry}`)) return true;
  }
  return false;
}

/**
 * The proxy for a request, or undefined to connect directly. `address` is the address a pinning
 * caller will connect to; a loopback one is a development destination and bypasses the proxy.
 */
export function proxyFor(
  url: URL,
  address?: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  override: string = setting,
): URL | undefined {
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  if (override === "off") return undefined;
  const host = url.hostname
    .replace(/^\[|\]$/gu, "")
    .toLowerCase()
    .replace(/\.$/u, "");
  if (
    address === undefined
      ? loopbackNames(host) || isLoopbackAddress(host)
      : isLoopbackAddress(address)
  )
    return undefined;
  const scheme = url.protocol === "https:" ? "https" : "http";
  const lower = `${scheme}_proxy`;
  const upper = lower.toUpperCase();
  const [value, label] =
    override === ""
      ? [env[lower] || env[upper], env[lower] ? lower : upper]
      : [override, "network.proxy"];
  if (!value) return undefined;
  if (listed(url, env["no_proxy"] ?? env["NO_PROXY"] ?? "")) return undefined;
  return parseProxy(value, label);
}

/** Host and port only: safe to log. */
export const describeProxy = (proxy: URL) => `${proxy.protocol}//${proxy.host}`;

/** One CONNECT round trip to the proxy; resolves with the tunnelled socket. */
function openTunnel(proxy: URL, authority: string, port: number): Promise<Duplex> {
  return new Promise<Duplex>((resolve, reject) => {
    const proxyHost = proxy.hostname.replace(/^\[|\]$/gu, "");
    const proxyPort = Number(proxy.port) || (proxy.protocol === "https:" ? 443 : 80);
    const secure = proxy.protocol === "https:";
    const socket = secure
      ? tlsConnect({
          host: proxyHost,
          port: proxyPort,
          ...(isIP(proxyHost) ? {} : { servername: proxyHost }),
        })
      : netConnect({ host: proxyHost, port: proxyPort });
    const fail = (message: string) => {
      socket.destroy();
      reject(new Error(message));
    };
    socket.setTimeout(30_000, () => fail("Proxy tunnel timed out"));
    socket.once("error", () => fail("Proxy connection failed"));
    const target = isIP(authority) === 6 ? `[${authority}]:${port}` : `${authority}:${port}`;
    const authorization = proxyAuthorization(proxy);
    let received = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      const end = received.indexOf("\r\n\r\n");
      if (end < 0) {
        if (received.length > 16 * 1024) fail("Proxy response too large");
        return;
      }
      socket.off("data", onData);
      socket.setTimeout(0);
      const status = /^HTTP\/1\.[01] (\d{3})/u.exec(
        received.subarray(0, end).toString("latin1"),
      )?.[1];
      if (status === undefined || status[0] !== "2")
        return fail(`Proxy refused the tunnel (${status ?? "no status"})`);
      if (received.length > end + 4) socket.unshift(received.subarray(end + 4));
      resolve(socket);
    };
    socket.on("data", onData);
    socket.once(secure ? "secureConnect" : "connect", () =>
      socket.write(
        `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${authorization === undefined ? "" : `Proxy-Authorization: ${authorization}\r\n`}\r\n`,
      ),
    );
  });
}

/** The Proxy-Authorization value for a proxy URL with credentials. */
function proxyAuthorization(proxy: URL): string | undefined {
  if (proxy.username === "" && proxy.password === "") return undefined;
  const pair = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
  return `Basic ${Buffer.from(pair).toString("base64")}`;
}

type Connect = (error: Error | null, socket: Duplex) => void;
/**
 * An https agent whose sockets are CONNECT tunnels. A request's own `lookup` (the pinned address)
 * decides what the proxy is asked to reach; the proxy itself is found by ordinary DNS.
 */
export class TunnelAgent extends HttpsAgent {
  readonly #proxy: URL;
  constructor(proxy: URL, options: HttpsAgentOptions = {}) {
    super(options);
    this.#proxy = proxy;
  }
  override createConnection(
    options: ClientRequestArgs & { servername?: string },
    callback?: Connect,
  ): Duplex {
    const host = (options.host ?? options.hostname ?? "").replace(/^\[|\]$/gu, "");
    const port = Number(options.port) || 443;
    const authority = new Promise<string>((resolve, reject) =>
      options.lookup && !isIP(host)
        ? options.lookup(host, { family: options.family }, (error, address) =>
            error
              ? reject(error)
              : resolve(typeof address === "string" ? address : (address[0]?.address ?? host)),
          )
        : resolve(host),
    );
    void (async () => {
      let socket: Duplex;
      try {
        socket = await openTunnel(this.#proxy, await authority, port);
      } catch (error) {
        // Node reads only the error when there is one.
        callback?.(error instanceof Error ? error : new Error("Proxy failed"), undefined as never);
        return;
      }
      const { lookup: _lookup, host: _host, hostname: _hostname, path: _path, ...rest } = options;
      callback?.(
        null,
        tlsConnect({
          ...(rest as ConnectionOptions),
          socket,
          servername: options.servername ?? (isIP(host) ? undefined : host),
        }),
      );
    })();
    // Node accepts a callback-delivered socket; there is nothing to return yet.
    return undefined as never;
  }
}

/** Replaces `fetch` with one that sends proxied requests through their proxy; others are untouched. */
export function installNetworkProxy(value: string): void {
  checkNetworkProxySetting(value);
  setting = value;
  const current = globalThis.fetch as typeof fetch & { proxied?: true };
  if (current.proxied) return;
  const proxied = ((input: Request | URL | string, init?: RequestInit) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    const proxy = proxyFor(url);
    return proxy ? proxyFetch(proxy, new Request(input, init)) : current(input, init);
  }) as typeof fetch & { proxied?: true };
  proxied.proxied = true;
  globalThis.fetch = proxied;
}

/** Redirects are returned, not followed; bodies are decoded like fetch. */
function proxyFetch(proxy: URL, request: Request): Promise<Response> {
  const url = new URL(request.url);
  return new Promise<Response>((resolve, reject) => {
    const headers = Object.fromEntries(request.headers);
    headers["accept-encoding"] ??= "gzip, deflate, br";
    const https = url.protocol === "https:";
    const auth = proxyAuthorization(proxy);
    const options: ClientRequestArgs = {
      method: request.method,
      headers,
      signal: request.signal,
      ...(https
        ? { agent: new TunnelAgent(proxy) }
        : {
            host: proxy.hostname.replace(/^\[|\]$/gu, ""),
            port: Number(proxy.port) || (proxy.protocol === "https:" ? 443 : 80),
            path: url.href,
            headers: {
              ...headers,
              host: url.host,
              ...(auth === undefined ? {} : { "proxy-authorization": auth }),
            },
          }),
    };
    const send = https ? httpsRequest(url, options) : httpRequest(options);
    send.once("response", (response) => {
      const out = new Headers();
      for (const [name, value] of Object.entries(response.headers))
        for (const item of Array.isArray(value) ? value : [value])
          if (item !== undefined) out.append(name, item);
      const status = response.statusCode ?? 502;
      const encoding = out.get("content-encoding")?.toLowerCase();
      const decoder =
        encoding === "gzip" || encoding === "x-gzip"
          ? createGunzip()
          : encoding === "deflate"
            ? createInflate()
            : encoding === "br"
              ? createBrotliDecompress()
              : undefined;
      if (decoder) {
        out.delete("content-encoding");
        out.delete("content-length");
      }
      try {
        const body = [204, 205, 304].includes(status) || request.method === "HEAD";
        if (body) response.resume();
        resolve(
          new Response(
            body
              ? null
              : (Readable.toWeb(
                  decoder ? response.pipe(decoder) : response,
                ) as ReadableStream<Uint8Array>),
            { status, headers: out },
          ),
        );
      } catch {
        response.destroy();
        reject(new TypeError("fetch failed"));
      }
    });
    send.once("error", (error) => reject(new TypeError("fetch failed", { cause: error })));
    if (request.body === null) send.end();
    else Readable.fromWeb(request.body).pipe(send);
  });
}
