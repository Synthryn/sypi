/**
 * jardopi-web/ssrf — mandatory SSRF guards for every outbound request.
 *
 * Deny non-http(s) schemes; block loopback, RFC-1918 private, link-local
 * (incl. the 169.254.169.254 cloud-metadata endpoint), unique-local and
 * v4-mapped IPv6; re-validate after DNS resolution AND on every redirect hop.
 * The transport and resolver are injected so all of it is testable offline.
 */
import { lookup } from "node:dns/promises";

/** A request refused by the SSRF policy. */
export class SsrfError extends Error {}

/** Minimal fetch seam: url + init in, WHATWG Response out. No auto-redirects. */
export type Transport = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    redirect: "manual";
    signal?: AbortSignal;
  },
) => Promise<Response>;

/** DNS seam: hostname → every resolved address (v4 + v6). */
export type Resolver = (hostname: string) => Promise<string[]>;

/** The injectable network surface every backend runs through. */
export interface WebIO {
  transport: Transport;
  resolve: Resolver;
}

/** Real network + real DNS. */
export function defaultIO(): WebIO {
  return {
    transport: (url, init) => fetch(url, init),
    resolve: async (hostname) => {
      const records = await lookup(hostname, { all: true });
      return records.map((record) => record.address);
    },
  };
}

const IPV4_PATTERN = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** Why a literal IPv4 address is blocked, or undefined when it is public. */
function ipv4BlockReason(ip: string): string | undefined {
  const match = IPV4_PATTERN.exec(ip);
  if (match === null) return undefined;
  const octets = match.slice(1).map(Number);
  const [a, b] = octets;
  if (a === undefined || b === undefined || octets.some((o) => o > 255)) {
    return "malformed IPv4 address";
  }
  if (a === 0) return "unspecified address (0.0.0.0/8)";
  if (a === 127) return "loopback (127.0.0.0/8)";
  if (a === 10) return "private (10.0.0.0/8)";
  if (a === 172 && b >= 16 && b <= 31) return "private (172.16.0.0/12)";
  if (a === 192 && b === 168) return "private (192.168.0.0/16)";
  if (a === 169 && b === 254) return "link-local / cloud metadata (169.254.0.0/16)";
  return undefined;
}

/** Why a literal IPv6 address is blocked, or undefined when it is public. */
function ipv6BlockReason(ip: string): string | undefined {
  const bare =
    ip
      .replace(/^\[|\]$/g, "")
      .split("%")[0]
      ?.toLowerCase() ?? "";
  if (bare === "::") return "unspecified address (::)";
  if (bare === "::1") return "loopback (::1)";
  // v4-mapped / v4-embedded forms carry the v4 policy.
  if (bare.includes(".")) {
    const v4 = bare.slice(bare.lastIndexOf(":") + 1);
    const reason = ipv4BlockReason(v4);
    return reason === undefined ? undefined : `${reason} via IPv6-mapped address`;
  }
  // WHATWG URL serializes v4-mapped addresses in hex form (::ffff:a00:1).
  if (bare.startsWith("::ffff:")) {
    const groups = bare.slice("::ffff:".length).split(":");
    const lo = Number.parseInt(groups.at(-1) ?? "", 16);
    const hi = groups.length > 1 ? Number.parseInt(groups.at(-2) ?? "", 16) : 0;
    if (!Number.isNaN(lo) && !Number.isNaN(hi)) {
      const v4 = `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
      const reason = ipv4BlockReason(v4);
      return reason === undefined ? undefined : `${reason} via IPv6-mapped address`;
    }
  }
  const firstGroup = bare.startsWith(":") ? 0 : Number.parseInt(bare.split(":")[0] ?? "", 16);
  if (Number.isNaN(firstGroup)) return undefined;
  if ((firstGroup & 0xffc0) === 0xfe80) return "link-local (fe80::/10)";
  if ((firstGroup & 0xfe00) === 0xfc00) return "unique-local (fc00::/7)";
  return undefined;
}

/** Why an address (v4 or v6) is blocked, or undefined when it is public. */
export function addressBlockReason(address: string): string | undefined {
  if (address.includes(":")) return ipv6BlockReason(address);
  return ipv4BlockReason(address);
}

/**
 * Static checks on one URL: http(s) only, no localhost-ish hostnames, no
 * blocked literal IPs. Throws SsrfError on refusal.
 */
export function assertUrlAllowed(url: URL): void {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SsrfError(`blocked: scheme "${url.protocol}" (only http/https allowed)`);
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (hostname === "" || hostname === "localhost" || hostname.endsWith(".localhost")) {
    throw new SsrfError(`blocked: hostname "${url.hostname}" is loopback`);
  }
  const reason = addressBlockReason(hostname);
  if (reason !== undefined) {
    throw new SsrfError(`blocked: ${url.hostname} is ${reason}`);
  }
}

/**
 * DNS re-validation: resolve the hostname and refuse if ANY address is
 * non-public (rebinding defense). Literal IPs were already checked statically.
 */
export async function assertResolvedAllowed(url: URL, resolve: Resolver): Promise<void> {
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (IPV4_PATTERN.test(hostname) || hostname.includes(":")) return;
  let addresses: string[];
  try {
    addresses = await resolve(hostname);
  } catch (error) {
    throw new SsrfError(
      `blocked: could not resolve ${hostname} (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  if (addresses.length === 0) {
    throw new SsrfError(`blocked: ${hostname} resolved to no addresses`);
  }
  for (const address of addresses) {
    const reason = addressBlockReason(address);
    if (reason !== undefined) {
      throw new SsrfError(`blocked: ${hostname} resolves to ${address} (${reason})`);
    }
  }
}

/** Redirect-hop cap for guardedFetch. */
export const MAX_REDIRECTS = 5;

export interface GuardedResponse {
  response: Response;
  /** URL after following (validated) redirects. */
  finalUrl: string;
}

/**
 * GET a URL with the full SSRF policy applied: static checks + DNS
 * re-validation before the first request and again on EVERY redirect hop.
 */
export async function guardedFetch(
  rawUrl: string,
  io: WebIO,
  headers: Record<string, string>,
  signal?: AbortSignal,
): Promise<GuardedResponse> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SsrfError(`blocked: "${rawUrl}" is not a valid absolute URL`);
  }
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    assertUrlAllowed(url);
    await assertResolvedAllowed(url, io.resolve);
    const init: Parameters<Transport>[1] = { method: "GET", headers, redirect: "manual" };
    if (signal !== undefined) init.signal = signal;
    const response = await io.transport(url.toString(), init);
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location !== null) {
      url = new URL(location, url); // re-validated at the top of the next hop
      continue;
    }
    return { response, finalUrl: url.toString() };
  }
  throw new SsrfError(`blocked: more than ${MAX_REDIRECTS} redirects from ${rawUrl}`);
}
