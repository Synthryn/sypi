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
} from "@synthryn/sypi-coding-agent/extension-api";
/** Native JSON endpoints are compact; refuse a response that cannot be bounded. */
export const MAX_JSON_RESPONSE_BYTES = 1_048_576;
/** A stalled provider or search backend must not retain a tool turn indefinitely. */
export const WEB_REQUEST_TIMEOUT_MS = 20_000;
async function resolveHost(hostname) {
  const records = await lookup(hostname, { all: true });
  return records.map((record) => record.address);
}
/** Build the production surface from the tool-execution context. */
export function hostWebIo(ctx) {
  return {
    safeHttpGet: (request) => ctx.safeHttpGet(request),
    transport: async (rawUrl, init) => {
      let url;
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
export async function resolvePublicTarget(url, resolve) {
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
  let addresses;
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
export async function assertPublicTarget(url, resolve) {
  await resolvePublicTarget(url, resolve);
}
function requestSignal(signal) {
  const controller = new AbortController();
  const onAbort = () => controller.abort(signal?.reason);
  if (signal?.aborted === true) onAbort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(
    () => controller.abort(new Error("web request timed out")),
    WEB_REQUEST_TIMEOUT_MS,
  );
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    },
  };
}
async function readResponseBody(response, maxBytes) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new SafeHttpError("blocked: maxBytes must be a non-negative integer");
  }
  const declared = response.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) {
    throw new SafeHttpError(`blocked: response exceeds ${maxBytes} byte cap`);
  }
  if (response.body === null) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks = [];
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
  io,
  url,
  init,
  signal,
  maxBytes = MAX_JSON_RESPONSE_BYTES,
) {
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
export function parseBoundedJson(body) {
  return JSON.parse(new TextDecoder().decode(body));
}
