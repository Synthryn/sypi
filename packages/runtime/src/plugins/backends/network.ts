import { lookup } from "node:dns/promises";
import {
  request as httpRequest,
  validateHeaderName,
  validateHeaderValue,
  type ClientRequest,
  type IncomingHttpHeaders,
} from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { StringDecoder } from "node:string_decoder";
import { checkedNetworkAddress, type NetworkResolver } from "../../network-address.ts";
import { proxyFor, TunnelAgent } from "../../network-proxy.ts";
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
import {
  DEFAULT_RESPONSE_BYTES,
  type PrivateNetworkDestinations,
  type NetworkDestination,
} from "./destinations.ts";
import {
  createDownload,
  openUpload,
  releaseDownload,
  saveResponse,
  workspaceFile,
} from "./network-files.ts";
import {
  packedBody,
  PUBLIC_WEB_BYTES,
  PUBLIC_WEB_DESTINATION,
  PUBLIC_WEB_REVISION,
  publicWebUrl,
} from "./public-web.ts";

const REQUEST_BYTES = 16 * 1024;
const RESPONSE_BYTES = 16 * 1024;
export type NetworkCredentialResolver = (
  reference: string,
  destination: NetworkDestination,
  context: EffectBackendContext,
) => Promise<Readonly<Record<string, string>>>;

const FRAME_BODY_BYTES = 56 * 1024;
/** Longest prefix of `body` whose JSON encoding fits the frame budget. */
const encodedBytes = (text: string) => Buffer.byteLength(JSON.stringify(text));
function fitFrame(body: string): { body: string; cut: boolean } {
  if (encodedBytes(body) <= FRAME_BODY_BYTES) return { body, cut: false };
  let low = 0;
  let high = body.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (encodedBytes(body.slice(0, middle)) <= FRAME_BODY_BYTES) low = middle;
    else high = middle - 1;
  }
  // Never end on half of a surrogate pair.
  const end = /[\ud800-\udbff]/u.test(body.charAt(low - 1)) ? low - 1 : low;
  return { body: body.slice(0, end), cut: true };
}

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

/**
 * A server may decode `%2F` to a slash before routing, so the prefix must hold on the decoded path
 * too: an encoded slash is fine inside a segment (`/projects/group%2Fname`), but a dot segment, a
 * backslash, a control character or a second layer of encoding (`%252F`, `%25%32%46`) could walk
 * out of it. Servers that strip `;params` before resolving dot segments make `..;` a dot segment.
 */
function staysInsidePrefix(pathname: string, basePathname: string): boolean {
  if (/%25|%5c/iu.test(pathname)) return false;
  try {
    const decoded = decodeURIComponent(pathname);
    return (
      decoded.startsWith(decodeURIComponent(basePathname)) &&
      !/[\\\p{Cc}]/u.test(decoded) &&
      decoded.split("/").every((segment) => !/^\.{1,2}(?:;|$)/u.test(segment))
    );
  } catch {
    return false;
  }
}

const HIDDEN_RESPONSE_HEADERS =
  /^(?:set-cookie|set-cookie2|proxy-authenticate|www-authenticate)$/iu;
/** The response headers a plugin asked for: lower-cased names, secrets redacted, cookies never. */
function responseHeaders(
  raw: IncomingHttpHeaders,
  redactions: readonly RegExp[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, given] of Object.entries(raw)) {
    if (Object.keys(out).length >= 64) break;
    if (given === undefined || HIDDEN_RESPONSE_HEADERS.test(name)) continue;
    let value = (Array.isArray(given) ? given.join(", ") : given).slice(0, 1024);
    for (const secret of redactions) value = value.replace(secret, "[redacted]");
    out[name] = value;
  }
  return out;
}

/** One request per acquired slot; neither redirects nor transport retries are performed. */
export class NetworkRequestBackend implements EffectBackend {
  readonly capMs = 120000;
  private readonly destinations: PrivateNetworkDestinations;
  private readonly credentials: NetworkCredentialResolver;
  private readonly resolver: NetworkResolver;
  /** Workspace that `bodyFile` and `saveTo` paths must lie in; without one, file transfer is refused. */
  private readonly saveRoot: string | undefined;
  /** A package's manifest-declared default response cap, by origin and id. */
  private readonly responseBytes: ((origin: string, id: string) => number | undefined) | undefined;
  private readonly https: typeof httpsRequest;
  constructor(
    destinations: PrivateNetworkDestinations,
    credentials: NetworkCredentialResolver,
    resolver: NetworkResolver = (hostname) => lookup(hostname, { all: true, verbatim: true }),
    saveRoot?: string,
    responseBytes?: (origin: string, id: string) => number | undefined,
    https: typeof httpsRequest = httpsRequest,
  ) {
    this.destinations = destinations;
    this.credentials = credentials;
    this.resolver = resolver;
    this.saveRoot = saveRoot;
    this.responseBytes = responseBytes;
    this.https = https;
  }
  async prepare(effect: PluginHostEffectSpec, context: EffectBackendContext) {
    if (effect.kind !== "network.request") throw new EffectRefusal("unavailable");
    const request = structuredClone(effect);
    let destination: NetworkDestination;
    let requestUrl: URL;
    let address: { address: string; family: number };
    let headers: Record<string, string>;
    const secrets = new Set<string>();
    let bodyFile: string | undefined;
    let saveTo: string | undefined;
    let packageResponseBytes: number | undefined;
    const publicWeb = request.destinationId === PUBLIC_WEB_DESTINATION;
    /** A destination a person can revoke is looked up again; the host's own cannot be. */
    const stillConnected = () => {
      if (!publicWeb) this.destinations.resolve(destination.id, destination.revision);
    };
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
        !["POST", "GET", "PATCH", "PUT", "DELETE"].includes(request.method) ||
        (request.method === "GET" && request.body !== "") ||
        Buffer.byteLength(request.body) + Buffer.byteLength(JSON.stringify(request.headers)) >
          REQUEST_BYTES
      )
        throw new EffectRefusal("not-authorized");
      destination = publicWeb
        ? {
            id: PUBLIC_WEB_DESTINATION,
            revision: PUBLIC_WEB_REVISION,
            url: publicWebUrl(request).href,
            method: "GET",
            allowPrivateAddresses: false,
            loopbackDevelopment: false,
            credentialReference: null,
            maxResponseBytes: PUBLIC_WEB_BYTES,
          }
        : this.destinations.resolve(request.destinationId, request.destinationRevision);
      const base = new URL(destination.url);
      if (this.responseBytes) {
        const { package: pkg } = context.occurrence.instance;
        packageResponseBytes = this.responseBytes(pkg.origin, pkg.id);
      }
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
            !staysInsidePrefix(url.pathname, base.pathname)
          : url.href !== base.href)
      )
        throw new EffectRefusal("not-authorized");
      requestUrl = url;
      if (request.bodyFile !== undefined || request.saveTo !== undefined) {
        bodyFile =
          request.bodyFile === undefined
            ? undefined
            : workspaceFile(this.saveRoot, request.bodyFile);
        saveTo =
          request.saveTo === undefined ? undefined : workspaceFile(this.saveRoot, request.saveTo);
        if (
          destination.maxFileBytes === undefined ||
          (request.bodyFile !== undefined &&
            (request.method !== "POST" || request.body !== "" || bodyFile === undefined)) ||
          (request.saveTo !== undefined && saveTo === undefined)
        )
          throw new EffectRefusal("not-authorized");
      }
      const hostname = url.hostname.replace(/^\[|\]$/gu, "");
      const records = isIP(hostname)
        ? [{ address: hostname, family: isIP(hostname) }]
        : await bounded(this.resolver(hostname));
      if (!records.length) throw new EffectRefusal("unavailable");
      try {
        address = checkedNetworkAddress(records, {
          allowPrivateAddresses: destination.allowPrivateAddresses,
          loopbackOnly: url.protocol === "http:",
          loopbackDevelopment: destination.loopbackDevelopment,
        });
      } catch {
        throw new EffectRefusal("not-authorized");
      }
      headers = {
        ...request.headers,
        "Accept-Encoding": "identity",
        ...(publicWeb ? { "User-Agent": "SyPi" } : {}),
      };
      if (destination.credentialReference !== null) {
        const secret = await bounded(
          this.credentials(destination.credentialReference, destination, context),
        );
        for (const [name, value] of Object.entries(secret)) {
          secrets.add(value);
          const authorization = /^(Bearer|Basic|Bot|token)\s+(.+)$/iu.exec(value);
          const token = authorization?.[2];
          if (token) {
            secrets.add(token);
            // `Token token=<key>`: the key alone is a secret too.
            if (/^token=/iu.test(token)) secrets.add(token.slice(6));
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
    const secretForms = [...secrets]
      .flatMap((secret) => [
        secret,
        Buffer.from(secret).toString("base64"),
        Buffer.from(secret).toString("base64url"),
        encodeURIComponent(secret),
      ])
      .filter(Boolean);
    const redactions = [...new Set(withholdResponseBody ? [] : secretForms)]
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
          stillConnected();
        } catch {
          return Promise.reject(new EffectRefusal("not-authorized"));
        }
        const files = {
          upload:
            bodyFile === undefined
              ? undefined
              : openUpload(bodyFile, destination.maxFileBytes ?? 0),
          fd: saveTo === undefined ? undefined : createDownload(saveTo),
        };
        if (
          (bodyFile !== undefined && files.upload === undefined) ||
          (saveTo !== undefined && files.fd === undefined)
        ) {
          files.upload?.stream.destroy();
          if (files.fd !== undefined && saveTo !== undefined)
            releaseDownload(files.fd, saveTo, false);
          return Promise.reject(new EffectFailure({ effects: "none", reason: "not-delivered" }));
        }
        const upload = files.upload;
        const download =
          files.fd === undefined || saveTo === undefined
            ? undefined
            : { fd: files.fd, path: saveTo };
        return new Promise<PluginHostJson>((resolve, reject) => {
          let kept = false;
          let sent = false;
          let received = false;
          let settled = false;
          let req: ClientRequest;
          const finish = (value?: PluginHostJson) => {
            if (settled) return;
            settled = true;
            upload?.stream.destroy();
            if (download) releaseDownload(download.fd, download.path, kept);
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
            // https through a configured proxy is a tunnel to the address validated above.
            const proxy = url.protocol === "https:" ? proxyFor(url, address.address) : undefined;
            req = (url.protocol === "https:" ? this.https : httpRequest)(
              url,
              {
                method: request.method,
                // Node frames a body by itself except for DELETE, which it sends unframed (a server then reads none).
                headers: upload
                  ? { ...headers, "Content-Length": String(upload.size) }
                  : request.method === "DELETE" && request.body !== ""
                    ? { ...headers, "Content-Length": String(Buffer.byteLength(request.body)) }
                    : headers,
                // Deliberately no keep-alive pool: a pooled socket the server already closed fails a
                // PUT/POST/DELETE with an ambiguous reset, and this backend never retries uncertain delivery.
                agent: proxy ? new TunnelAgent(proxy) : false,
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
                const metadata = {
                  ...(request.method === "GET"
                    ? {
                        sourceUrl: requestUrl.href,
                        contentType: secrets.size
                          ? ""
                          : (response.headers["content-type"] ?? "").slice(0, 256),
                        truncated: false,
                      }
                    : {}),
                  ...(request.responseHeaders === true && !withholdResponseBody
                    ? { headers: responseHeaders(response.headers, redactions) }
                    : {}),
                };
                if (request.method === "GET" && statusCode >= 300 && statusCode < 400) {
                  finish({
                    ...metadata,
                    statusCode,
                    body: "",
                    bodyWithheld: "redirect refused; new destination consent required",
                    // Following it is a new effect, so it is checked and consented like any other.
                    ...(publicWeb
                      ? { location: (response.headers.location ?? "").slice(0, 4096) }
                      : {}),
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
                if (download !== undefined && statusCode >= 200 && statusCode < 300) {
                  void (async () => {
                    const saved = await saveResponse(
                      response,
                      download.fd,
                      destination.maxFileBytes ?? 0,
                      secretForms.map((secret) => Buffer.from(secret)),
                    );
                    if (saved === undefined) return finish();
                    kept = "bytes" in saved;
                    finish({
                      ...metadata,
                      statusCode,
                      body: "",
                      ...("bytes" in saved
                        ? { savedBytes: saved.bytes }
                        : { bodyWithheld: saved.withheld }),
                    });
                  })();
                  return;
                }
                const chunks: Buffer[] = [];
                const responseLimit =
                  request.method === "GET"
                    ? (destination.maxResponseBytes ??
                      packageResponseBytes ??
                      DEFAULT_RESPONSE_BYTES)
                    : RESPONSE_BYTES;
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
                  // JSON escaping can multiply a body; it still has to fit one host frame.
                  let fitted: { body: string; cut: boolean } = fitFrame(body);
                  if (publicWeb && fitted.cut) fitted = packedBody(body, FRAME_BODY_BYTES - 2);
                  const { cut, ...framed } = fitted;
                  finish({
                    ...metadata,
                    statusCode,
                    ...framed,
                    ...(request.method === "GET" || request.responseHeaders === true
                      ? { truncated: size === responseLimit || cut }
                      : {}),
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
                  stillConnected();
                } catch {
                  finish();
                  req.destroy();
                  return;
                }
                // Conservatively uncertain once bytes are handed to the transport.
                sent = true;
                if (upload) {
                  upload.stream.on("error", () => req.destroy());
                  upload.stream.pipe(req);
                } else req.end(request.body);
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
