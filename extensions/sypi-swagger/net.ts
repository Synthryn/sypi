/**
 * sypi-swagger/net — the one place that reaches the network.
 *
 * A deliberately small, SSRF-hardened fetcher for OpenAPI/Swagger documents:
 * http(s) only (no `file:`, `ftp:`, data: …), a hard byte cap on the download,
 * and manual redirect handling that refuses any hop to a different host
 * (host-pin). It is injected into the tool as a dependency so tests never touch
 * a socket.
 */

import {
  assertResolvedAllowed,
  assertUrlAllowed,
  defaultIO,
  SsrfError,
  type WebIO,
} from "../../core/ssrf.ts";
import { readSwaggerConfig } from "./config.ts";

/** A fetched spec's bytes plus the entity tag used to key the cache. */
export interface FetchedSpec {
  text: string;
  etag?: string;
  /** Raw `Link` response header, if any — the RFC 8631 discovery surface. */
  linkHeader?: string;
}

/** Fetch one spec by URL. Injected so tests supply a fake. */
export type SpecFetcher = (
  url: string,
  options: { auth?: string; ifNoneMatch?: string; signal?: AbortSignal },
) => Promise<FetchedSpec | "not-modified">;

/** Raised for any refusal in the fetch/parse path; message is user-facing. */
export class SwaggerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SwaggerError";
  }
}

/** Hop cap on same-host redirects — SSRF hardening, deliberately not a profile field. */
const MAX_REDIRECTS = 3;

function hostOf(url: string): string {
  return new URL(url).host;
}

/** Reject anything but http(s); everything else is an SSRF/LFI vector. */
export function assertHttp(url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new SwaggerError(`not a valid URL: ${url}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new SwaggerError(`refused ${parsed.protocol} URL — only http/https specs are fetched`);
  }
  return parsed;
}

async function readCapped(response: Response, maxBytes: number): Promise<string> {
  const declared = response.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) {
    throw new SwaggerError(`spec too large (${declared} bytes; cap ${maxBytes})`);
  }
  const body = response.body;
  if (body === null) return "";
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value !== undefined) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new SwaggerError(`spec exceeded ${maxBytes} byte cap mid-download`);
      }
      chunks.push(value);
    }
  }
  return new TextDecoder().decode(concat(chunks, total));
}

function concat(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Build a host-pinned, size-capped, redirect-aware fetcher. The shared policy
 * validates each URL and every DNS result before its request is sent.
 */
export function createSwaggerFetcher(io: WebIO): SpecFetcher {
  return async (url, options) => {
    const maxBytes = readSwaggerConfig().maxBytes;
    const pinnedHost = hostOf(assertHttp(url).href);
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const parsed = assertHttp(current);
      try {
        assertUrlAllowed(parsed);
        await assertResolvedAllowed(parsed, io.resolve);
      } catch (error) {
        if (error instanceof SsrfError) throw new SwaggerError(error.message);
        throw error;
      }
      if (hostOf(parsed.href) !== pinnedHost) {
        throw new SwaggerError(
          `refused cross-host redirect to ${hostOf(parsed.href)} (pinned to ${pinnedHost})`,
        );
      }
      const headers: Record<string, string> = {
        accept: "application/json, application/yaml, text/yaml, */*",
      };
      if (options.auth !== undefined && options.auth !== "")
        headers["authorization"] = options.auth;
      if (options.ifNoneMatch !== undefined) headers["if-none-match"] = options.ifNoneMatch;
      const response = await io.transport(parsed.href, {
        method: "GET",
        headers,
        redirect: "manual",
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
      });
      if (response.status === 304) return "not-modified";
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (location === null)
          throw new SwaggerError(`redirect with no Location from ${parsed.host}`);
        current = new URL(location, parsed.href).href;
        continue;
      }
      if (!response.ok)
        throw new SwaggerError(`fetch failed: HTTP ${response.status} for ${parsed.host}`);
      const text = await readCapped(response, maxBytes);
      const etag = response.headers.get("etag");
      const link = response.headers.get("link");
      const spec: FetchedSpec = { text };
      if (etag !== null) spec.etag = etag;
      if (link !== null) spec.linkHeader = link;
      return spec;
    }
    throw new SwaggerError(`too many redirects (>${MAX_REDIRECTS})`);
  };
}

export const defaultFetcher: SpecFetcher = createSwaggerFetcher(defaultIO());
