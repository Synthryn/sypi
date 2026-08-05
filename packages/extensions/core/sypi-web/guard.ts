/**
 * sypi-web/guard: the port's network boundary.
 *
 * Every real fetch goes through the host's fail-closed SafeHttp guard
 * (`ctx.safeHttpGet`), which re-validates scheme, literal address, DNS
 * resolution, and every redirect hop. Three seams survive from the legacy
 * surface because the public extension API does not cover them yet:
 *
 *  - `transport`: a raw HTTP transport for the two deliberately-unguarded
 *    legs — the provider-native search, whose base URL comes from the host's
 *    model registry (never from the model), and the self-hosted SearXNG
 *    instance named in the user's own profile settings. Same exemption the
 *    legacy extension carried.
 *  - `resolve`: a DNS resolver for the pre-browser check below.
 *  - `assertPublicTarget`: a pre-flight check used ONLY before a URL reaches
 *    the optional headless-browser tier (Crawl4AI), whose redirects are
 *    followed inside the browser and cannot be re-validated per hop. Address
 *    classification is the host's exported `safeHttpAddressBlockReason`; only
 *    the resolve-and-check orchestration lives here. The parity suite pins it
 *    to the live host guard.
 */
import { lookup } from "node:dns/promises";
import {
  SafeHttpError,
  safeHttpAddressBlockReason,
} from "@synthryn/sypi-coding-agent/extension-api";
import type { SafeHttpRequest, SafeHttpResponse } from "@synthryn/sypi-coding-agent/extension-api";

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

/** The injected network surface the whole extension threads. */
export interface WebIo {
  /** Bounded fail-closed public fetch through the host's SafeHttp guard. */
  safeHttpGet(request: SafeHttpRequest): Promise<SafeHttpResponse>;
  /** Raw transport for provider-native and self-hosted backends; NOT SSRF-guarded. */
  transport: WebIoTransport;
  /** Resolver for the pre-browser check; tests inject, production uses node:dns. */
  resolve: WebIoResolver;
}

/** Build the production surface from the tool-execution context. */
export function hostWebIo(ctx: {
  safeHttpGet(request: SafeHttpRequest): Promise<SafeHttpResponse>;
}): WebIo {
  return {
    safeHttpGet: (request) => ctx.safeHttpGet(request),
    transport: (url, init) => fetch(url, init),
    resolve: async (hostname) => {
      const records = await lookup(hostname, { all: true });
      return records.map((record) => record.address);
    },
  };
}

const IPV4_PATTERN = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u;

/**
 * Pre-flight check before the browser tier: http(s) only, blocked literals
 * refused via the host classifier, then the hostname re-resolved and every
 * answer checked. Same policy, messages, and error type as the host's
 * `safeHttpGet`; the parity test proves the decisions match.
 */
export async function assertPublicTarget(url: URL, resolve: WebIoResolver): Promise<void> {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SafeHttpError(`blocked: scheme "${url.protocol}" (only http/https allowed)`);
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (hostname === "" || hostname === "localhost" || hostname.endsWith(".localhost")) {
    throw new SafeHttpError(`blocked: hostname "${url.hostname}" is loopback`);
  }
  const reason = safeHttpAddressBlockReason(hostname);
  if (reason !== undefined) throw new SafeHttpError(`blocked: ${url.hostname} is ${reason}`);
  if (IPV4_PATTERN.test(hostname) || hostname.includes(":")) return;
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
    const blockedReason = safeHttpAddressBlockReason(address);
    if (blockedReason !== undefined)
      throw new SafeHttpError(`blocked: ${hostname} resolves to ${address} (${blockedReason})`);
  }
}
