/**
 * sypi-web/guard: the port's network boundary.
 *
 * Every real fetch goes through the host's fail-closed SafeHttp guard
 * (`ctx.safeHttpGet`), which re-validates scheme, literal address, DNS
 * resolution, and every redirect hop. Three seams survive from the legacy
 * surface because the public extension API does not cover them yet:
 *
 *  - `transport`: a SafeHttp-equivalent HTTP transport for the provider-native
 *    and SearXNG JSON legs. They need POST support and a Response stream, which
 *    the host's GET-only capability intentionally does not expose.
 *  - `resolve`: a DNS resolver for the managed-browser proxy and the external
 *    browser compatibility check below.
 *  - `assertPublicTarget`: a pre-flight check used ONLY before a URL reaches
 *    the optional headless-browser tier (Crawl4AI), whose redirects are
 *    followed inside the browser and cannot be re-validated per hop. Address
 *    classification is the host's exported `safeHttpAddressBlockReason`; only
 *    the resolve-and-check orchestration lives here. The parity suite pins it
 *    to the live host guard.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import {
  SafeHttpError,
  safeHttpAddressBlockReason,
  type SafeHttpRequest,
  type SafeHttpResponse,
} from "@synthryn/sypi-coding-agent/extension-api";

export type WebIoTransport = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    redirect: "manual";
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<Response>;

export type WebIoResolver = (hostname: string) => Promise<string[]>;

/** Native JSON endpoints are compact; refuse a response that cannot be bounded. */
export const MAX_JSON_RESPONSE_BYTES = 1_048_576;
/** A stalled provider or search backend must not retain a tool turn indefinitely. */
export const WEB_REQUEST_TIMEOUT_MS = 20_000;

/** The injected network surface the whole extension threads. */
export interface WebIo {
  /** Bounded fail-closed public fetch through the host's SafeHttp guard. */
  safeHttpGet(request: SafeHttpRequest): Promise<SafeHttpResponse>;
  /** SafeHttp-equivalent transport for provider-native and SearXNG JSON endpoints. */
  transport: WebIoTransport;
  /** Resolver for the pre-browser check; tests inject, production uses node:dns. */
  resolve: WebIoResolver;
}

async function resolveHost(hostname: string): Promise<string[]> {
  const records = await lookup(hostname, { all: true });
  return records.map((record) => record.address);
}

/** Build the production surface from the tool-execution context. */
export function hostWebIo(ctx: {
  safeHttpGet(request: SafeHttpRequest): Promise<SafeHttpResponse>;
}): WebIo {
  return {
    safeHttpGet: (request) => ctx.safeHttpGet(request),
    transport: async (rawUrl, init) => {
      let url: URL;
      try {
        url = new URL(rawUrl);
      } catch {
        throw new SafeHttpError(`blocked: "${rawUrl}" is not a valid absolute URL`);
      }
      await assertPublicTarget(url, resolveHost);
      return await fetch(url, init);
    },
    resolve: resolveHost,
  };
}

/**
 * Resolve one browser target to checked public addresses. The caller can then
 * connect to one of these exact addresses rather than resolving the hostname a
 * second time after validation.
 */
export async function resolvePublicTarget(
  url: URL,
  resolve: WebIoResolver,
): Promise<readonly string[]> {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SafeHttpError(`blocked: scheme "${url.protocol}" (only http/https allowed)`);
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (hostname === "" || hostname === "localhost" || hostname.endsWith(".localhost")) {
    throw new SafeHttpError(`blocked: hostname "${url.hostname}" is loopback`);
  }
  const reason = safeHttpAddressBlockReason(hostname);
  if (reason !== undefined) throw new SafeHttpError(`blocked: ${url.hostname} is ${reason}`);
  if (isIP(hostname) !== 0) return [hostname];
  let addresses: string[];
  try {
    addresses = await resolve(hostname);
  } catch (error) {
    throw new SafeHttpError(
      `blocked: could not resolve ${hostname} (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  if (addresses.length === 0)
    throw new SafeHttpError(`blocked: ${hostname} resolved to no addresses`);
  for (const address of addresses) {
    if (isIP(address) === 0) {
      throw new SafeHttpError(`blocked: ${hostname} resolved to invalid address ${address}`);
    }
    const blockedReason = safeHttpAddressBlockReason(address);
    if (blockedReason !== undefined)
      throw new SafeHttpError(`blocked: ${hostname} resolves to ${address} (${blockedReason})`);
  }
  return addresses;
}

/** Pre-flight compatibility seam for browser integrations that cannot accept a pinned proxy. */
export async function assertPublicTarget(url: URL, resolve: WebIoResolver): Promise<void> {
  await resolvePublicTarget(url, resolve);
}

export interface BoundedWebResponse {
  readonly status: number;
  readonly headers: Headers;
  readonly body: Uint8Array;
}

function requestSignal(signal: AbortSignal | undefined): {
  readonly signal: AbortSignal;
  dispose(): void;
} {
  const controller = new AbortController();
  const onAbort = (): void => controller.abort(signal?.reason);
  if (signal?.aborted === true) onAbort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(
    () => controller.abort(new Error("web request timed out")),
    WEB_REQUEST_TIMEOUT_MS,
  );
  return {
    signal: controller.signal,
    dispose: (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    },
  };
}

async function readResponseBody(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new SafeHttpError("blocked: maxBytes must be a non-negative integer");
  }
  const declared = response.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) {
    throw new SafeHttpError(`blocked: response exceeds ${maxBytes} byte cap`);
  }
  if (response.body === null) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new SafeHttpError(`blocked: response exceeds ${maxBytes} byte cap`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/** Read a policy-checked JSON response under one deadline and byte budget. */
export async function boundedWebResponse(
  io: WebIo,
  url: string,
  init: Omit<Parameters<WebIoTransport>[1], "signal">,
  signal: AbortSignal | undefined,
  maxBytes = MAX_JSON_RESPONSE_BYTES,
): Promise<BoundedWebResponse> {
  const deadline = requestSignal(signal);
  try {
    const response = await io.transport(url, { ...init, signal: deadline.signal });
    return {
      status: response.status,
      headers: response.headers,
      body: await readResponseBody(response, maxBytes),
    };
  } finally {
    deadline.dispose();
  }
}

/** Parse a byte-bounded JSON body without reopening the response stream. */
export function parseBoundedJson(body: Uint8Array): unknown {
  return JSON.parse(new TextDecoder().decode(body)) as unknown;
}
