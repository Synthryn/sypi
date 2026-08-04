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
 *  - `assertPublicTarget`: a pre-flight mirror of the host guard, used ONLY
 *    before a URL reaches the optional headless-browser tier (Crawl4AI),
 *    whose redirects are followed inside the browser and cannot be
 *    re-validated per hop. The parity suite pins this mirror to the frozen
 *    legacy ssrf policy and to the live host guard.
 *
 * The mirror exists because extension-api exports the SafeHttpError type and
 * the request/response contracts but not the decision functions
 * (`safeHttpGet` itself, `assertUrlAllowed`, `assertResolvedAllowed`). When
 * those land on the public API the mirror can be deleted.
 */
import { lookup } from "node:dns/promises";
import { SafeHttpError } from "@synthryn/sypi-coding-agent/extension-api";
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

function ipv4BlockReason(ip: string): string | undefined {
  const match = IPV4_PATTERN.exec(ip);
  if (match === null) return undefined;
  const octets = match.slice(1).map(Number);
  const [a, b] = octets;
  if (a === undefined || b === undefined || octets.some((octet) => octet > 255))
    return "malformed IPv4 address";
  if (a === 0) return "unspecified address (0.0.0.0/8)";
  if (a === 127) return "loopback (127.0.0.0/8)";
  if (a === 10) return "private (10.0.0.0/8)";
  if (a === 172 && b >= 16 && b <= 31) return "private (172.16.0.0/12)";
  if (a === 192 && b === 168) return "private (192.168.0.0/16)";
  if (a === 169 && b === 254) return "link-local / cloud metadata (169.254.0.0/16)";
  if (a >= 224 && a <= 239) return "multicast (224.0.0.0/4)";
  return undefined;
}

function ipv6BlockReason(ip: string): string | undefined {
  const bare =
    ip
      .replace(/^\[|\]$/g, "")
      .split("%")[0]
      ?.toLowerCase() ?? "";
  if (bare === "::") return "unspecified address (::)";
  if (bare === "::1") return "loopback (::1)";
  if (bare.includes(".")) {
    const v4 = bare.slice(bare.lastIndexOf(":") + 1);
    const reason = ipv4BlockReason(v4);
    return reason === undefined ? undefined : `${reason} via IPv6-mapped address`;
  }
  if (bare.startsWith("::ffff:")) {
    const groups = bare.slice("::ffff:".length).split(":");
    const low = Number.parseInt(groups.at(-1) ?? "", 16);
    const high = groups.length > 1 ? Number.parseInt(groups.at(-2) ?? "", 16) : 0;
    if (!Number.isNaN(low) && !Number.isNaN(high)) {
      const v4 = `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
      const reason = ipv4BlockReason(v4);
      return reason === undefined ? undefined : `${reason} via IPv6-mapped address`;
    }
  }
  const firstGroup = bare.startsWith(":") ? 0 : Number.parseInt(bare.split(":")[0] ?? "", 16);
  if (Number.isNaN(firstGroup)) return undefined;
  if ((firstGroup & 0xffc0) === 0xfe80) return "link-local (fe80::/10)";
  if ((firstGroup & 0xfe00) === 0xfc00) return "unique-local (fc00::/7)";
  if ((firstGroup & 0xff00) === 0xff00) return "multicast (ff00::/8)";
  return undefined;
}

export function addressBlockReason(address: string): string | undefined {
  return address.includes(":") ? ipv6BlockReason(address) : ipv4BlockReason(address);
}

/**
 * Pre-flight mirror of the host guard: http(s) only, loopback/private/link-local/
 * metadata literals refused, then the hostname re-resolved and every answer
 * checked. Same policy, same messages, same error type as the host's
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
  const reason = addressBlockReason(hostname);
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
    const blockedReason = addressBlockReason(address);
    if (blockedReason !== undefined)
      throw new SafeHttpError(`blocked: ${hostname} resolves to ${address} (${blockedReason})`);
  }
}
