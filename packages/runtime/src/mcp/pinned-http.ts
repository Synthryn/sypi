import { lookup } from "node:dns/promises";
import { Agent as HttpAgent, request as httpRequest } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { Readable } from "node:stream";
import { checkedNetworkAddress, type NetworkResolver } from "../network-address.ts";
import { proxyFor, TunnelAgent } from "../network-proxy.ts";

/** One resolution per connection; the URL retains Host and TLS SNI/certificate identity. */
export async function preparePinnedMcpFetch(
  endpoint: string,
  allowPrivateAddresses: boolean,
  signal: AbortSignal,
  resolver: NetworkResolver = (hostname) => lookup(hostname, { all: true, verbatim: true }),
): Promise<(input: string, init: RequestInit) => Promise<Response>> {
  const url = new URL(endpoint);
  const hostname = url.hostname.replace(/^\[|\]$/gu, "");
  const resolutionSignal = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
  let abort!: () => void;
  // ES2022 does not expose Promise.withResolvers.
  const stopped = new Promise<never>((_resolve, reject) => {
    abort = () => reject(new Error("MCP resolution stopped"));
    resolutionSignal.addEventListener("abort", abort, { once: true });
    if (resolutionSignal.aborted) abort();
  });
  const records = await Promise.race([
    isIP(hostname)
      ? Promise.resolve([{ address: hostname, family: isIP(hostname) }])
      : resolver(hostname),
    stopped,
  ]).finally(() => resolutionSignal.removeEventListener("abort", abort));
  if (signal.aborted) throw new Error("MCP resolution stopped");
  const address = checkedNetworkAddress(records, {
    // Literal-loopback HTTP is already an explicit local endpoint; HTTPS requires opt-in.
    allowPrivateAddresses: allowPrivateAddresses || url.protocol === "http:",
    loopbackOnly: url.protocol === "http:",
    loopbackDevelopment: true,
  });
  // Every MCP request used to open its own socket (`agent: false`); the client closed each one, so
  // each left a TIME_WAIT entry and a busy session exhausted the ephemeral ports. One keep-alive
  // pool per pinned destination reuses sockets; it is closed with the connection's signal.
  const pool = { keepAlive: true, maxSockets: 4, maxFreeSockets: 2 };
  const agents = { "http:": new HttpAgent(pool), "https:": new HttpsAgent(pool) };
  const closeAgents = () => {
    agents["http:"].destroy();
    agents["https:"].destroy();
  };
  if (signal.aborted) closeAgents();
  else signal.addEventListener("abort", closeAgents, { once: true });
  // https through a configured proxy is a tunnel to the address validated above.
  const proxy = url.protocol === "https:" ? proxyFor(url, address.address) : undefined;
  return (input, init) =>
    new Promise<Response>((resolve, reject) => {
      const target = new URL(input);
      if (target.origin !== url.origin || target.username || target.password)
        throw new Error("MCP destination changed");
      if (signal.aborted) throw new Error("MCP connection stopped");
      const request = (target.protocol === "https:" ? httpsRequest : httpRequest)(
        target,
        {
          method: init.method,
          headers: Object.fromEntries(new Headers(init.headers)),
          agent: proxy
            ? new TunnelAgent(proxy)
            : agents[target.protocol === "https:" ? "https:" : "http:"],
          rejectUnauthorized: true,
          family: address.family,
          signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal,
          lookup: (_hostname, _options, callback) =>
            callback(null, address.address, address.family),
        },
        (response) => {
          const headers = new Headers();
          for (const [name, value] of Object.entries(response.headers)) {
            if (Array.isArray(value)) for (const item of value) headers.append(name, item);
            else if (value !== undefined) headers.set(name, value);
          }
          const status = response.statusCode ?? 500;
          // This callback runs outside the executor, so a peer-controlled status that Fetch
          // rejects (outside 200-599) must reject here instead of escaping as an exception.
          try {
            if ([204, 205, 304].includes(status)) {
              response.resume();
              resolve(new Response(null, { status, headers }));
            } else {
              resolve(
                new Response(Readable.toWeb(response) as ReadableStream<Uint8Array>, {
                  status,
                  headers,
                }),
              );
            }
          } catch {
            response.destroy();
            reject(new Error("MCP server returned an invalid HTTP response"));
          }
        },
      );
      request.on("error", reject);
      if (init.body !== undefined && init.body !== null && typeof init.body !== "string") {
        request.destroy();
        reject(new TypeError("MCP requires a text request body"));
        return;
      }
      request.end(init.body);
    });
}
