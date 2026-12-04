import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { checkedNetworkAddress, type NetworkResolver } from "../../network-address.ts";
import { proxyFor, TunnelAgent } from "../../network-proxy.ts";

/**
 * Bounded HTTPS reader for index metadata. Every hop (initial URL and each redirect) is
 * revalidated: https only, default port, no credentials, no IP literals, every DNS answer
 * public, and the connection pinned to the validated address. Bodies are streamed under a
 * byte budget; nothing is written to disk and nothing fetched is ever executed.
 */
interface SafeFetchResponseHead {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
}
export interface SafeTransportRequest {
  readonly url: URL;
  readonly address: { readonly address: string; readonly family: number };
  readonly headers: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
}
interface SafeTransportResponse extends SafeFetchResponseHead {
  readonly body: AsyncIterable<Uint8Array>;
  readonly destroy: () => void;
}
export type SafeTransport = (request: SafeTransportRequest) => Promise<SafeTransportResponse>;

interface SafeFetcherOptions {
  readonly resolver?: NetworkResolver;
  readonly transport?: SafeTransport;
  /** Trusted-operator opt-in (self-hosted forges on private networks). Never set by crawlers. */
  readonly allowPrivateAddresses?: boolean;
  readonly userAgent?: string;
}
interface SafeFetchRequest {
  /** Hard response-body cap; also rejects a larger Content-Length before reading. */
  readonly maxBytes: number;
  readonly timeoutMs?: number;
  readonly maxRedirects?: number;
  /** `same-origin` keeps redirects on the first URL's origin; `public` allows any validated https host. */
  readonly redirects?: "same-origin" | "public";
  readonly accept?: string;
  readonly ifNoneMatch?: string;
  readonly signal?: AbortSignal;
}
interface SafeFetchHead {
  readonly status: number;
  readonly finalUrl: string;
  readonly redirects: readonly string[];
  readonly headers: Readonly<Record<string, string>>;
}
interface SafeFetchBytes extends SafeFetchHead {
  readonly bytes: Uint8Array;
}
interface SafeFetchDigest extends SafeFetchHead {
  readonly sha256: string;
  readonly size: number;
}

export class SafeFetchError extends Error {
  readonly reason: string;
  constructor(reason: string, message = reason) {
    super(message);
    this.name = "SafeFetchError";
    this.reason = reason;
  }
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_REDIRECTS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_URL_LENGTH = 2_048;

/** Validate a candidate URL syntactically; DNS validation happens per connection. */
export function validatePublicHttpsUrl(value: string): URL {
  if (value.length > MAX_URL_LENGTH) throw new SafeFetchError("url-too-long");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new SafeFetchError("url-invalid");
  }
  if (url.protocol !== "https:") throw new SafeFetchError("url-not-https");
  if (url.username || url.password) throw new SafeFetchError("url-credentials");
  if (url.port !== "") throw new SafeFetchError("url-port");
  if (url.hash) throw new SafeFetchError("url-fragment");
  const host = url.hostname.replace(/^\[|\]$/gu, "");
  if (isIP(host) !== 0) throw new SafeFetchError("url-ip-literal");
  if (
    !host.includes(".") ||
    /(?:^|\.)(?:localhost|local|internal|localdomain|home\.arpa)$/iu.test(host)
  )
    throw new SafeFetchError("url-private-name");
  return url;
}

export interface SafeFetcher {
  fetchBytes(url: string, request: SafeFetchRequest): Promise<SafeFetchBytes>;
  /** Hash and discard: artifact bytes are verified, never stored or mirrored. */
  digest(url: string, request: SafeFetchRequest): Promise<SafeFetchDigest>;
}

export function createSafeFetcher(options: SafeFetcherOptions = {}): SafeFetcher {
  const resolver: NetworkResolver =
    options.resolver ?? ((hostname) => lookup(hostname, { all: true, verbatim: true }));
  const transport = options.transport ?? httpsSafeTransport;
  const userAgent = options.userAgent ?? "sypi-plugin-index";

  async function open(
    start: string,
    request: SafeFetchRequest,
    signal: AbortSignal,
  ): Promise<{ response: SafeTransportResponse; head: SafeFetchHead }> {
    const first = validatePublicHttpsUrl(start);
    const maxRedirects = request.maxRedirects ?? DEFAULT_REDIRECTS;
    const redirects: string[] = [];
    let url = first;
    for (let hop = 0; ; hop++) {
      if (url.origin !== first.origin && (request.redirects ?? "same-origin") === "same-origin")
        throw new SafeFetchError("redirect-cross-origin");
      const hostname = url.hostname.replace(/^\[|\]$/gu, "");
      const records = await abortable(resolver(hostname), signal);
      let address: { address: string; family: number };
      try {
        address = checkedNetworkAddress(records, {
          allowPrivateAddresses: options.allowPrivateAddresses === true,
          loopbackOnly: false,
          loopbackDevelopment: false,
        });
      } catch {
        throw new SafeFetchError("address-refused");
      }
      const response = await transport({
        url,
        address,
        signal,
        headers: {
          accept: request.accept ?? "application/json",
          "user-agent": userAgent,
          "accept-encoding": "identity",
          ...(request.ifNoneMatch !== undefined && hop === 0
            ? { "if-none-match": request.ifNoneMatch }
            : {}),
        },
      });
      if (REDIRECT_STATUSES.has(response.status)) {
        response.destroy();
        const location = response.headers["location"];
        if (!location) throw new SafeFetchError("redirect-missing-location");
        if (hop >= maxRedirects) throw new SafeFetchError("redirect-limit");
        let next: string;
        try {
          next = new URL(location, url).href;
        } catch {
          throw new SafeFetchError("redirect-invalid");
        }
        url = validatePublicHttpsUrl(next);
        redirects.push(url.href);
        continue;
      }
      return {
        response,
        head: {
          status: response.status,
          finalUrl: url.href,
          redirects,
          headers: response.headers,
        },
      };
    }
  }

  async function read(
    start: string,
    request: SafeFetchRequest,
    consume: (chunk: Uint8Array) => void,
  ): Promise<SafeFetchHead> {
    const signal = AbortSignal.any([
      AbortSignal.timeout(request.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      ...(request.signal ? [request.signal] : []),
    ]);
    const { response, head } = await open(start, request, signal);
    try {
      if (head.status === 304) return head;
      if (head.status !== 200) throw new SafeFetchError(`http-${head.status}`);
      const encoding = head.headers["content-encoding"];
      if (encoding !== undefined && encoding.toLowerCase() !== "identity")
        throw new SafeFetchError("content-encoding");
      const length = head.headers["content-length"];
      if (length !== undefined && (!/^\d+$/u.test(length) || Number(length) > request.maxBytes))
        throw new SafeFetchError("response-too-large");
      let total = 0;
      for await (const chunk of response.body) {
        total += chunk.byteLength;
        if (total > request.maxBytes) throw new SafeFetchError("response-too-large");
        consume(chunk);
      }
      if (signal.aborted) throw new SafeFetchError("aborted");
      return head;
    } catch (error) {
      if (error instanceof SafeFetchError) throw error;
      throw new SafeFetchError(signal.aborted ? "aborted" : "transport-error");
    } finally {
      response.destroy();
    }
  }

  return {
    async fetchBytes(url: string, request: SafeFetchRequest): Promise<SafeFetchBytes> {
      const chunks: Uint8Array[] = [];
      let size = 0;
      const head = await read(url, request, (chunk) => {
        chunks.push(chunk);
        size += chunk.byteLength;
      });
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return { ...head, bytes };
    },
    async digest(url: string, request: SafeFetchRequest): Promise<SafeFetchDigest> {
      const hash = createHash("sha256");
      let size = 0;
      const head = await read(url, request, (chunk) => {
        hash.update(chunk);
        size += chunk.byteLength;
      });
      return { ...head, sha256: `sha256:${hash.digest("hex")}`, size };
    },
  };
}

async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw new SafeFetchError("aborted");
  let stop!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    stop = () => reject(new SafeFetchError("aborted"));
    signal.addEventListener("abort", stop, { once: true });
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/** Shared keep-alive pool: `agent: false` left one TIME_WAIT socket per fetch and could exhaust ephemeral ports. */
const keepAliveHttps = new HttpsAgent({ keepAlive: true, maxSockets: 8, maxFreeSockets: 4 });

export const httpsSafeTransport: SafeTransport = (input) =>
  new Promise<SafeTransportResponse>((resolve, reject) => {
    const proxy = proxyFor(input.url, input.address.address);
    const request = httpsRequest(
      input.url,
      {
        method: "GET",
        headers: input.headers,
        agent: proxy ? new TunnelAgent(proxy) : keepAliveHttps,
        rejectUnauthorized: true,
        family: input.address.family,
        signal: input.signal,
        lookup: (_hostname, _options, callback) =>
          callback(null, input.address.address, input.address.family),
      },
      (response) => {
        const headers: Record<string, string> = {};
        for (const [name, value] of Object.entries(response.headers))
          if (typeof value === "string") headers[name] = value;
          else if (Array.isArray(value) && value[0] !== undefined) headers[name] = value[0];
        resolve({
          status: response.statusCode ?? 500,
          headers,
          body: response as AsyncIterable<Uint8Array>,
          destroy: () => response.destroy(),
        });
      },
    );
    request.on("error", reject);
    request.end();
  });
