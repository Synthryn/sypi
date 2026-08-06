/**
 * Address-pinned transport for the guarded fetch.
 *
 * A guard that resolves a name, approves the address, and then hands the name
 * to a connection has checked one answer and connected to another: the resolver
 * runs a second time, and a short-lived record can answer differently. This
 * connects to the addresses that were approved - `lookup` returns that set
 * instead of consulting the resolver - so the socket lands where the check
 * looked.
 *
 * The hostname stays on the request. TLS server-name indication and certificate
 * verification are the ordinary ones for that host; pinning changes which
 * address is dialled, never who the certificate has to be issued to.
 *
 * `node:http` carries this on Node, on Bun, and inside the compiled binary,
 * where a fetch-level dispatcher would not: Bun answers `import("undici")` with
 * its own shim and its `fetch` ignores a dispatcher, so a pin built that way
 * would hold in development and quietly do nothing in the shipped binary. The
 * price is the transfer encodings `fetch` negotiates - the request asks for
 * `identity`, since nothing here decompresses - and one connection per request.
 */
import type { LookupAddress, LookupOptions } from "node:dns";
import type { IncomingMessage, OutgoingHttpHeaders } from "node:http";
// The https shape is the http one plus the TLS knobs, so it names every option
// this builds and every option it deliberately leaves unset.
import type { RequestOptions } from "node:https";
import type { LookupFunction } from "node:net";

export interface PinnedFetchRequest {
  readonly url: URL;
  readonly headers: Record<string, string>;
  /** Addresses the caller already checked; the connection uses only these. */
  readonly addresses: readonly string[];
  readonly signal?: AbortSignal;
}

/** Statuses HTTP defines as bodiless, which `Response` refuses to carry a body for. */
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

function requestedFamily(options: LookupOptions): number {
  if (options.family === "IPv4") return 4;
  if (options.family === "IPv6") return 6;
  return typeof options.family === "number" ? options.family : 0;
}

function pinnedLookup(
  addresses: readonly string[],
  isIP: (input: string) => number,
): LookupFunction {
  return (hostname, options, callback) => {
    const family = requestedFamily(options);
    const matches: LookupAddress[] = addresses
      .map((address) => ({ address, family: isIP(address) }))
      .filter((entry) => entry.family !== 0 && (family === 0 || entry.family === family));
    const first = matches[0];
    if (first === undefined) {
      const error: NodeJS.ErrnoException = new Error(`blocked: no checked address for ${hostname}`);
      error.code = "ENOTFOUND";
      callback(error, []);
      return;
    }
    if (options.all === true) callback(null, matches);
    else callback(null, first.address, first.family);
  };
}

const noop = (): void => {};

function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new Error("safe fetch aborted");
}

function responseHeaders(message: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(message.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const one of value) headers.append(name, one);
    else headers.append(name, value);
  }
  return headers;
}

function bodyStream(message: IncomingMessage): ReadableStream<Uint8Array> {
  let finished = false;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      message.on("data", (chunk: Uint8Array) => {
        if (finished) return;
        controller.enqueue(chunk);
        if ((controller.desiredSize ?? 1) <= 0) message.pause();
      });
      message.on("end", () => {
        if (finished) return;
        finished = true;
        controller.close();
      });
      message.on("error", (error: Error) => {
        if (finished) return;
        finished = true;
        controller.error(error);
      });
    },
    pull() {
      message.resume();
    },
    cancel() {
      finished = true;
      message.destroy();
    },
  });
}

function requestHeaders(headers: Record<string, string>): OutgoingHttpHeaders {
  const outgoing: OutgoingHttpHeaders = { "accept-encoding": "identity" };
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() !== "accept-encoding") outgoing[name] = value;
  }
  return outgoing;
}

/**
 * Everything the connection is told. Nothing here touches TLS verification:
 * there is no `rejectUnauthorized` and no `checkServerIdentity`, and
 * `servername` carries the hostname, so the certificate still has to be the one
 * issued for the host the caller asked for. Pinning would be worth nothing if it
 * bought a private-range refusal at the price of accepting any certificate.
 */
export function pinnedRequestOptions(
  request: PinnedFetchRequest,
  isIP: (input: string) => number,
): RequestOptions {
  const { url } = request;
  return {
    protocol: url.protocol,
    hostname: url.hostname,
    ...(url.port === "" ? {} : { port: url.port }),
    path: `${url.pathname}${url.search}`,
    method: "GET",
    headers: requestHeaders(request.headers),
    lookup: pinnedLookup(request.addresses, isIP),
    // A pooled socket is keyed by hostname, not by the address a request pinned,
    // so reuse could hand this request a connection nothing here checked.
    agent: false,
    ...(url.protocol === "https:" ? { servername: url.hostname } : {}),
  };
}

/** GET one already-checked address, with the hostname kept for TLS identity. */
export async function pinnedFetch(request: PinnedFetchRequest): Promise<Response> {
  const [http, https, net] = await Promise.all([
    // oxlint-disable-next-line typescript/consistent-type-imports -- import() keeps node builtins out of browser bundles
    import("node:http"),
    // oxlint-disable-next-line typescript/consistent-type-imports -- import() keeps node builtins out of browser bundles
    import("node:https"),
    // oxlint-disable-next-line typescript/consistent-type-imports -- import() keeps node builtins out of browser bundles
    import("node:net"),
  ]);
  const { url, signal } = request;
  const secure = url.protocol === "https:";
  const options = pinnedRequestOptions(request, net.isIP);

  return await new Promise<Response>((resolve, reject) => {
    let incoming: IncomingMessage | undefined;
    let detach: () => void = noop;
    const onAbort = (reason: Error): void => {
      detach();
      incoming?.destroy(reason);
      outgoing.destroy(reason);
      reject(reason);
    };
    function onResponse(message: IncomingMessage): void {
      incoming = message;
      const status = message.statusCode ?? 0;
      const body = NULL_BODY_STATUSES.has(status) ? null : bodyStream(message);
      message.on("close", () => detach());
      resolve(new Response(body, { status, headers: responseHeaders(message) }));
    }
    const outgoing = secure
      ? https.request(options, onResponse)
      : http.request(options, onResponse);
    outgoing.on("error", (error: Error) => {
      detach();
      reject(error);
    });
    if (signal !== undefined) {
      const listener = (): void => onAbort(abortReason(signal));
      if (signal.aborted) {
        onAbort(abortReason(signal));
        return;
      }
      signal.addEventListener("abort", listener, { once: true });
      detach = () => signal.removeEventListener("abort", listener);
    }
    outgoing.end();
  });
}
