import { lookup } from "node:dns/promises";
import {
  request as httpRequest,
  validateHeaderName,
  validateHeaderValue,
  type ClientRequest,
} from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { StringDecoder } from "node:string_decoder";
import type {
  PluginHostEffectSpec,
  PluginHostJson,
} from "../../../../protocol/src/plugin-host-contract.ts";
import {
  EffectFailure,
  EffectRefusal,
  type EffectBackend,
  type EffectBackendContext,
} from "../effects.ts";
import type { PrivateNetworkDestinations, NetworkDestination } from "./destinations.ts";

const REQUEST_BYTES = 16 * 1024;
const RESPONSE_BYTES = 16 * 1024;
const denied = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  denied.addSubnet(address, prefix, "ipv4");
for (const [address, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  denied.addSubnet(address, prefix, "ipv6");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const loopback = new BlockList();
loopback.addSubnet("127.0.0.0", 8, "ipv4");
loopback.addAddress("::1", "ipv6");
export type NetworkResolver = (
  hostname: string,
) => Promise<readonly { address: string; family: number }[]>;
export type NetworkCredentialResolver = (
  reference: string,
  destination: NetworkDestination,
  context: EffectBackendContext,
) => Promise<Readonly<Record<string, string>>>;

function safeHeaders(headers: Readonly<Record<string, string>>): void {
  for (const [name, value] of Object.entries(headers)) {
    if (
      /^(?:accept-encoding|host|authorization|cookie|set-cookie|x-api-key|api-key|forwarded|x-forwarded-.*|proxy-.*|connection|content-length|transfer-encoding|upgrade|trailer|te|expect)$/iu.test(
        name,
      )
    )
      throw new EffectRefusal("not-authorized");
    validateHeaderName(name);
    validateHeaderValue(name, value);
  }
}

/** One request per acquired slot; neither redirects nor transport retries are performed. */
export class NetworkRequestBackend implements EffectBackend {
  readonly capMs = 120000;
  private readonly destinations: PrivateNetworkDestinations;
  private readonly credentials: NetworkCredentialResolver;
  private readonly resolver: NetworkResolver;
  constructor(
    destinations: PrivateNetworkDestinations,
    credentials: NetworkCredentialResolver,
    resolver: NetworkResolver = (hostname) => lookup(hostname, { all: true, verbatim: true }),
  ) {
    this.destinations = destinations;
    this.credentials = credentials;
    this.resolver = resolver;
  }
  async prepare(effect: PluginHostEffectSpec, context: EffectBackendContext) {
    if (effect.kind !== "network.request") throw new EffectRefusal("unavailable");
    const request = structuredClone(effect);
    let destination: NetworkDestination;
    let requestUrl: URL;
    let address: { address: string; family: number };
    let headers: Record<string, string>;
    const secrets = new Set<string>();
    const controller = new AbortController();
    const stop = () => controller.abort();
    context.signal.addEventListener("abort", stop, { once: true });
    if (context.signal.aborted || performance.now() >= context.deadline) stop();
    const timer = setTimeout(stop, Math.max(0, context.deadline - performance.now()));
    const release = () => {
      clearTimeout(timer);
      context.signal.removeEventListener("abort", stop);
      controller.abort();
    };
    const bounded = async <T>(work: Promise<T>): Promise<T> => {
      if (controller.signal.aborted) throw new EffectRefusal("unavailable");
      // ES2022 does not expose Promise.withResolvers.
      return new Promise<T>((resolve, reject) => {
        const abort = () => reject(new EffectRefusal("unavailable"));
        controller.signal.addEventListener("abort", abort, { once: true });
        void work.then(
          (value) => {
            controller.signal.removeEventListener("abort", abort);
            return resolve(value);
          },
          (error: unknown) => {
            controller.signal.removeEventListener("abort", abort);
            return reject(error);
          },
        );
      });
    };
    try {
      if (controller.signal.aborted) throw new EffectRefusal("unavailable");
      safeHeaders(request.headers);
      if (
        (request.method !== "POST" && request.method !== "GET") ||
        (request.method === "GET" && request.body !== "") ||
        Buffer.byteLength(request.body) + Buffer.byteLength(JSON.stringify(request.headers)) >
          REQUEST_BYTES
      )
        throw new EffectRefusal("not-authorized");
      destination = this.destinations.resolve(request.destinationId, request.destinationRevision);
      const base = new URL(destination.url);
      const url = new URL(request.url ?? destination.url);
      if (Buffer.byteLength(url.href) > 4096) throw new EffectRefusal("not-authorized");
      if (
        request.method !== destination.method ||
        url.username ||
        url.password ||
        url.hash ||
        (destination.urlPrefix
          ? url.origin !== base.origin ||
            !url.pathname.startsWith(base.pathname) ||
            /%2f|%5c/iu.test(url.pathname)
          : url.href !== base.href)
      )
        throw new EffectRefusal("not-authorized");
      requestUrl = url;
      const hostname = url.hostname.replace(/^\[|\]$/gu, "");
      const records = isIP(hostname)
        ? [{ address: hostname, family: isIP(hostname) }]
        : await bounded(this.resolver(hostname));
      if (!records.length) throw new EffectRefusal("unavailable");
      for (const record of records) {
        const family = isIP(record.address);
        const type = family === 4 ? "ipv4" : "ipv6";
        if (
          !family ||
          family !== record.family ||
          record.address.includes("%") ||
          (!destination.allowPrivateAddresses &&
            (denied.check(record.address, type) ||
              (family === 6 && !globalV6.check(record.address, type)))) ||
          (url.protocol === "http:" &&
            (!destination.loopbackDevelopment || !loopback.check(record.address, type)))
        )
          throw new EffectRefusal("not-authorized");
      }
      const selected = records[0];
      if (!selected) throw new EffectRefusal("unavailable");
      address = selected;
      headers = { ...request.headers, "Accept-Encoding": "identity" };
      if (destination.credentialReference !== null) {
        const secret = await bounded(
          this.credentials(destination.credentialReference, destination, context),
        );
        for (const [name, value] of Object.entries(secret)) {
          secrets.add(value);
          const authorization = /^(Bearer|Basic)\s+(.+)$/iu.exec(value);
          const token = authorization?.[2];
          if (token) {
            secrets.add(token);
            if (authorization?.[1]?.toLowerCase() === "basic") {
              const decoded = Buffer.from(token, "base64").toString("utf8");
              secrets.add(decoded);
              secrets.add(decoded.slice(decoded.indexOf(":") + 1));
            }
          }
          validateHeaderName(name);
          validateHeaderValue(name, value);
          if (
            /^(?:accept-encoding|host|forwarded|x-forwarded-.*|proxy-.*|connection|content-length|transfer-encoding|upgrade|trailer|te|expect)$/iu.test(
              name,
            )
          )
            throw new EffectRefusal("not-authorized");
          if (Object.keys(headers).some((key) => key.toLowerCase() === name.toLowerCase()))
            throw new EffectRefusal("not-authorized");
          headers[name] = value;
        }
      }
      if (
        Buffer.byteLength(request.body) + Buffer.byteLength(JSON.stringify(headers)) >
        REQUEST_BYTES
      )
        throw new EffectRefusal("not-authorized");
    } catch (error) {
      release();
      throw error instanceof EffectRefusal ? error : new EffectRefusal("unavailable");
    }
    let used = false;
    const withholdResponseBody =
      secrets.size > 0 && destination.returnCredentialedResponseBody !== true;
    const redactions = [
      ...new Set(
        [...(withholdResponseBody ? [] : secrets)].flatMap((secret) => [
          secret,
          Buffer.from(secret).toString("base64"),
          Buffer.from(secret).toString("base64url"),
          encodeURIComponent(secret),
        ]),
      ),
    ]
      .filter(Boolean)
      .toSorted((a, b) => b.length - a.length)
      .map(
        (secret) =>
          new RegExp(
            Array.from(secret, (character) => {
              const literal = character.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
              const encoded = [...Buffer.from(character)]
                .map((byte) => `%${byte.toString(16).padStart(2, "0")}`)
                .join("")
                .replace(/[a-f]/gu, (hex) => `[${hex}${hex.toUpperCase()}]`);
              return `(?:${literal}|${encoded})`;
            }).join(""),
            "gu",
          ),
      );
    return {
      dispatch: (): Promise<PluginHostJson> => {
        if (used || controller.signal.aborted || performance.now() >= context.deadline)
          return Promise.reject(new EffectRefusal("unavailable"));
        used = true;
        try {
          context.assertCurrent();
          // Re-read after asynchronous DNS/credential acquisition, immediately before sending.
          this.destinations.resolve(destination.id, destination.revision);
        } catch {
          return Promise.reject(new EffectRefusal("not-authorized"));
        }
        return new Promise<PluginHostJson>((resolve, reject) => {
          let sent = false;
          let received = false;
          let settled = false;
          let req: ClientRequest;
          const finish = (value?: PluginHostJson) => {
            if (settled) return;
            settled = true;
            if (value !== undefined) resolve(value);
            else
              reject(
                sent
                  ? new Error("delivery unknown")
                  : new EffectFailure({ effects: "none", reason: "not-delivered" }),
              );
          };
          const url = requestUrl;
          try {
            req = (url.protocol === "https:" ? httpsRequest : httpRequest)(
              url,
              {
                method: request.method,
                headers,
                agent: false,
                rejectUnauthorized: true,
                ...(destination.ca === undefined ? {} : { ca: destination.ca }),
                family: address.family,
                signal: controller.signal,
                // The URL still owns Host and TLS server identity; DNS cannot change this connection.
                lookup: (_hostname, _options, callback) =>
                  callback(null, address.address, address.family),
              },
              (response) => {
                if (response.statusCode === undefined) {
                  response.destroy();
                  finish();
                  return;
                }
                const statusCode = response.statusCode;
                const metadata =
                  request.method === "GET"
                    ? {
                        sourceUrl: requestUrl.href,
                        contentType: secrets.size
                          ? ""
                          : (response.headers["content-type"] ?? "").slice(0, 256),
                        truncated: false,
                      }
                    : {};
                if (request.method === "GET" && statusCode >= 300 && statusCode < 400) {
                  finish({
                    ...metadata,
                    statusCode,
                    body: "",
                    bodyWithheld: "redirect refused; new destination consent required",
                  });
                  response.destroy();
                  return;
                }
                received = true;
                if (withholdResponseBody) {
                  finish({
                    ...metadata,
                    statusCode,
                    body: "",
                    bodyWithheld: "credential-bearing response withheld",
                  });
                  response.destroy();
                  return;
                }
                const encoding = response.headers["content-encoding"];
                if (encoding !== undefined && encoding.trim().toLowerCase() !== "identity") {
                  finish({
                    ...metadata,
                    statusCode,
                    body: "",
                    bodyWithheld: "unsupported-content-encoding",
                  });
                  response.destroy();
                  return;
                }
                const chunks: Buffer[] = [];
                // Leave room for worst-case JSON escaping and source attribution in host frames.
                const responseLimit = request.method === "GET" ? 4096 : RESPONSE_BYTES;
                let size = 0;
                const complete = () => {
                  // A capped credential-bearing body may end anywhere inside an encoded secret.
                  if (size === responseLimit && redactions.length > 0) {
                    finish({
                      ...metadata,
                      statusCode,
                      body: "",
                      bodyWithheld: "response-body-limit",
                    });
                    return;
                  }
                  const decoder = new StringDecoder("utf8");
                  let body = decoder.write(Buffer.concat(chunks));
                  for (const secret of redactions) body = body.replace(secret, "[redacted]");
                  if (Buffer.byteLength(body) > responseLimit) {
                    const boundedDecoder = new StringDecoder("utf8");
                    body = boundedDecoder.write(Buffer.from(body).subarray(0, responseLimit));
                  }
                  finish({
                    ...metadata,
                    statusCode,
                    body,
                    ...(request.method === "GET" ? { truncated: size === responseLimit } : {}),
                  });
                };
                response.on("data", (chunk: Buffer) => {
                  const part = chunk.subarray(0, responseLimit - size);
                  chunks.push(part);
                  size += part.length;
                  if (size === responseLimit) {
                    complete();
                    response.destroy();
                  }
                });
                response.on("end", complete);
                response.on("error", () => finish());
                response.on("aborted", () => finish());
              },
            );
            req.on("socket", (socket) => {
              const ready = () => {
                if (settled) return;
                if (controller.signal.aborted || performance.now() >= context.deadline) {
                  finish();
                  req.destroy();
                  return;
                }
                try {
                  context.assertCurrent();
                  this.destinations.resolve(destination.id, destination.revision);
                } catch {
                  finish();
                  req.destroy();
                  return;
                }
                // Conservatively uncertain once bytes are handed to the transport.
                sent = true;
                req.end(request.body);
              };
              socket.once(url.protocol === "https:" ? "secureConnect" : "connect", ready);
            });
            req.on("error", () => finish());
            req.on("close", () => {
              if (!received) finish();
            });
          } catch {
            finish();
          }
        });
      },
      release,
    };
  }
}
