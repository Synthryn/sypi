/**
 * Fail-closed GET for endpoints named by configuration.
 *
 * Two destinations are told apart, because they are chosen by different people.
 * The first is the operator's: a self-hosted gateway on loopback or a LAN is a
 * supported deployment, so `allowPrivateDestination` lets that address through.
 * Every later destination is the remote server's, chosen by whatever answered,
 * and gets the strict policy - loopback and private ranges included - so one
 * reachable endpoint cannot walk the request across the operator's network.
 *
 * Refused on both: schemes other than http/https, the unspecified address, and
 * the link-local range that carries cloud instance-metadata credentials, none of
 * which an endpoint can legitimately be. Credentials are dropped the moment a
 * hop leaves the origin they belong to, and the response body is capped.
 *
 * The address a name is checked at is the address the request connects to: the
 * checked set is pinned onto the connection, so a record that answers one thing
 * to the check and another to the connection cannot walk the request into a
 * blocked range. What that costs and how far it reaches is on `pinnedFetch`;
 * the arrangements it does not cover, and does not pretend to:
 *
 * - A configured HTTP proxy resolves the name at its own end. There is no
 *   client-side resolution left to pin, and the address checks stand as a
 *   statement about what the client's resolver answered, not about where the
 *   proxy connected.
 * - A runtime with no `node:http` (a browser) has neither a resolver nor a
 *   transport to pin with, and is left with the literal-address checks.
 * - An injected `SafeFetchIO` connects however it likes. The checked addresses
 *   are handed to it, but honouring them is the injected boundary's business.
 */
import { resolveHttpProxyUrlForTarget } from "./node-http-proxy.ts";
import type { PinnedFetchRequest } from "./safe-fetch-transport.ts";

export class SafeFetchError extends Error {}

export interface SafeFetchInit {
  readonly method: "GET";
  readonly headers: Record<string, string>;
  readonly redirect: "manual";
  readonly signal?: AbortSignal;
  /**
   * Addresses this hostname was checked at, empty when none were looked up. The
   * default boundary connects to these instead of resolving the name again.
   */
  readonly pinnedAddresses?: readonly string[];
}

/**
 * Injected network boundary. `resolve` returns undefined where the runtime has
 * no DNS API at all (browsers), which leaves the literal-address checks as the
 * guard; tests supply both and never touch the network.
 */
export interface SafeFetchIO {
  readonly fetch: (url: string, init: SafeFetchInit) => Promise<Response>;
  readonly resolve: (hostname: string) => Promise<string[] | undefined>;
}

/** One exact response route for the deterministic guarded-fetch test boundary. */
export interface SafeFetchRoute {
  readonly url: string | URL;
  readonly respond: (request: SafeFetchRecordedRequest) => Response | Promise<Response>;
}

/** Request metadata retained by the deterministic guarded-fetch test boundary. */
export interface SafeFetchRecordedRequest {
  readonly url: string;
  readonly init: SafeFetchInit;
}

/**
 * An allowlisted, credentialless network boundary for tests. Its resolver never
 * consults DNS; callers must declare every URL that the guarded fetch reaches.
 */
export interface SafeFetchRouteTable {
  readonly io: SafeFetchIO;
  readonly requests: readonly SafeFetchRecordedRequest[];
}

export interface SafeFetchRequest {
  readonly url: string | URL;
  readonly headers: Record<string, string>;
  /** The caller named this host deliberately, so loopback and LAN are allowed for it. */
  readonly allowPrivateDestination?: boolean;
  readonly maxBytes?: number;
  readonly signal?: AbortSignal;
}

export interface SafeFetchResult {
  readonly url: string;
  readonly status: number;
  readonly ok: boolean;
  readonly text: string;
}

export const MAX_SAFE_FETCH_REDIRECTS = 5;
const DEFAULT_MAX_BYTES = 1_000_000;
const IPV4_PATTERN = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u;

function ipv4BlockReason(ip: string, strict: boolean): string | undefined {
  const match = IPV4_PATTERN.exec(ip);
  if (match === null) return undefined;
  const octets = match.slice(1).map(Number);
  const [a, b] = octets;
  if (a === undefined || b === undefined || octets.some((octet) => octet > 255))
    return "malformed IPv4 address";
  if (a === 0) return "unspecified address (0.0.0.0/8)";
  if (a === 169 && b === 254) return "link-local / cloud metadata (169.254.0.0/16)";
  if (a >= 224 && a <= 239) return "multicast (224.0.0.0/4)";
  if (!strict) return undefined;
  if (a === 127) return "loopback (127.0.0.0/8)";
  if (a === 10) return "private (10.0.0.0/8)";
  if (a === 172 && b >= 16 && b <= 31) return "private (172.16.0.0/12)";
  if (a === 192 && b === 168) return "private (192.168.0.0/16)";
  return undefined;
}

function ipv6BlockReason(ip: string, strict: boolean): string | undefined {
  const bare =
    ip
      .replace(/^\[|\]$/gu, "")
      .split("%")[0]
      ?.toLowerCase() ?? "";
  if (bare === "::") return "unspecified address (::)";
  if (bare.includes(".")) {
    const reason = ipv4BlockReason(bare.slice(bare.lastIndexOf(":") + 1), strict);
    return reason === undefined ? undefined : `${reason} via IPv6-mapped address`;
  }
  const firstGroup = bare.startsWith(":") ? 0 : Number.parseInt(bare.split(":")[0] ?? "", 16);
  if (Number.isNaN(firstGroup)) return undefined;
  if ((firstGroup & 0xffc0) === 0xfe80) return "link-local (fe80::/10)";
  if ((firstGroup & 0xff00) === 0xff00) return "multicast (ff00::/8)";
  if (!strict) return undefined;
  if (bare === "::1") return "loopback (::1)";
  if ((firstGroup & 0xfe00) === 0xfc00) return "unique-local (fc00::/7)";
  return undefined;
}

/**
 * Why this literal address must not be contacted, or undefined if it may be.
 * `strict` adds the loopback and private ranges an operator may name but a
 * remote redirect may not.
 */
export function safeFetchAddressBlockReason(address: string, strict = true): string | undefined {
  return address.includes(":")
    ? ipv6BlockReason(address, strict)
    : ipv4BlockReason(address, strict);
}

// Resolved once: node:dns is loaded through import() so a browser bundle never
// pulls a node builtin in, and a runtime without one degrades to literal checks.
let cachedResolve: SafeFetchIO["resolve"] | undefined;

const unavailableResolve: SafeFetchIO["resolve"] = async () => undefined;

async function loadNodeResolve(): Promise<SafeFetchIO["resolve"]> {
  if (typeof process === "undefined" || !(process.versions?.node ?? process.versions?.bun)) {
    return unavailableResolve;
  }
  try {
    const dns = await import("node:dns/promises");
    return async (hostname) =>
      (await dns.lookup(hostname, { all: true })).map((record) => record.address);
  } catch {
    return unavailableResolve;
  }
}

let cachedFetch: SafeFetchIO["fetch"] | undefined;

const unpinnedFetch: SafeFetchIO["fetch"] = (url, init) => fetch(url, init);

async function loadPinnedFetch(): Promise<SafeFetchIO["fetch"]> {
  if (typeof process === "undefined" || !(process.versions?.node ?? process.versions?.bun)) {
    return unpinnedFetch;
  }
  let pinnedFetch: (request: PinnedFetchRequest) => Promise<Response>;
  try {
    ({ pinnedFetch } = await import("./safe-fetch-transport.ts"));
  } catch {
    return unpinnedFetch;
  }
  return async (url, init) => {
    const addresses = init.pinnedAddresses;
    if (addresses === undefined || addresses.length === 0) return await unpinnedFetch(url, init);
    const target = new URL(url);
    if (resolveHttpProxyUrlForTarget(target) !== undefined) return await unpinnedFetch(url, init);
    return await pinnedFetch({
      url: target,
      headers: init.headers,
      addresses,
      ...(init.signal === undefined ? {} : { signal: init.signal }),
    });
  };
}

export async function defaultSafeFetchIO(): Promise<SafeFetchIO> {
  cachedResolve ??= await loadNodeResolve();
  cachedFetch ??= await loadPinnedFetch();
  return { fetch: cachedFetch, resolve: cachedResolve };
}

function recordedSafeFetchInit(init: SafeFetchInit): SafeFetchInit {
  return {
    method: init.method,
    headers: { ...init.headers },
    redirect: init.redirect,
    ...(init.pinnedAddresses === undefined ? {} : { pinnedAddresses: [...init.pinnedAddresses] }),
    ...(init.signal === undefined ? {} : { signal: init.signal }),
  };
}

/**
 * Create a test-only `SafeFetchIO` that allows only explicitly declared URLs.
 * It neither resolves names nor reaches the ambient fetch implementation.
 */
export function createSafeFetchRouteTable(routes: readonly SafeFetchRoute[]): SafeFetchRouteTable {
  const table = new Map<string, SafeFetchRoute["respond"]>();
  for (const route of routes) {
    const url = new URL(route.url).toString();
    if (table.has(url)) throw new SafeFetchError(`duplicate safe fetch route: ${url}`);
    table.set(url, route.respond);
  }
  const requests: SafeFetchRecordedRequest[] = [];
  return {
    io: {
      resolve: unavailableResolve,
      fetch: async (url, init) => {
        const request = { url, init: recordedSafeFetchInit(init) };
        requests.push(request);
        const respond = table.get(url);
        if (respond === undefined)
          throw new SafeFetchError(`unregistered safe fetch destination: ${init.method} ${url}`);
        return await respond(request);
      },
    },
    requests,
  };
}

function assertUrlAllowed(url: URL, strict: boolean): void {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SafeFetchError(`blocked: scheme "${url.protocol}" (only http/https allowed)`);
  }
  const hostname = url.hostname.replace(/^\[|\]$/gu, "");
  if (hostname === "") throw new SafeFetchError("blocked: url has no host");
  if (strict && (hostname === "localhost" || hostname.endsWith(".localhost"))) {
    throw new SafeFetchError(`blocked: hostname "${url.hostname}" is loopback`);
  }
  const reason = safeFetchAddressBlockReason(hostname, strict);
  if (reason !== undefined) throw new SafeFetchError(`blocked: ${url.hostname} is ${reason}`);
}

/**
 * The addresses this url was checked at, for the connection to be pinned to.
 * Empty where none were looked up: a literal address is already the address, and
 * a runtime with no resolver has nothing to hand over.
 */
async function checkedAddresses(
  url: URL,
  resolve: SafeFetchIO["resolve"],
  strict: boolean,
): Promise<readonly string[]> {
  const hostname = url.hostname.replace(/^\[|\]$/gu, "");
  if (IPV4_PATTERN.test(hostname) || hostname.includes(":")) return [];
  let addresses: string[] | undefined;
  try {
    addresses = await resolve(hostname);
  } catch (error) {
    throw new SafeFetchError(
      `blocked: could not resolve ${hostname} (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  if (addresses === undefined) return [];
  if (addresses.length === 0)
    throw new SafeFetchError(`blocked: ${hostname} resolved to no addresses`);
  for (const address of addresses) {
    const reason = safeFetchAddressBlockReason(address, strict);
    if (reason !== undefined)
      throw new SafeFetchError(`blocked: ${hostname} resolves to ${address} (${reason})`);
  }
  return addresses;
}

/** Credentials never follow a redirect to another origin (matching the fetch spec). */
const CROSS_ORIGIN_STRIPPED_HEADERS = new Set(["authorization", "cookie", "proxy-authorization"]);

function withoutCredentialHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(
      ([name]) => !CROSS_ORIGIN_STRIPPED_HEADERS.has(name.toLowerCase()),
    ),
  );
}

async function readTextCapped(response: Response, maxBytes: number): Promise<string> {
  const declared = response.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) {
    throw new SafeFetchError(`blocked: response exceeds ${maxBytes} byte cap`);
  }
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value === undefined) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new SafeFetchError(`blocked: response exceeds ${maxBytes} byte cap`);
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

/** Fetch one public HTTP endpoint, revalidating every redirect and capping the body. */
export async function safeFetchText(
  request: SafeFetchRequest,
  io?: SafeFetchIO,
): Promise<SafeFetchResult> {
  const network = io ?? (await defaultSafeFetchIO());
  let url: URL;
  try {
    url = request.url instanceof URL ? request.url : new URL(request.url);
  } catch {
    throw new SafeFetchError(`blocked: "${String(request.url)}" is not a valid absolute URL`);
  }
  let headers = request.headers;
  for (let hop = 0; hop <= MAX_SAFE_FETCH_REDIRECTS; hop += 1) {
    // Only the caller's own destination may be private; a redirect target was
    // chosen by whatever answered, so it never is.
    const strict = hop > 0 || request.allowPrivateDestination !== true;
    assertUrlAllowed(url, strict);
    const init: SafeFetchInit = {
      method: "GET",
      headers,
      redirect: "manual",
      pinnedAddresses: await checkedAddresses(url, network.resolve, strict),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    };
    const response = await network.fetch(url.toString(), init);
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location !== null) {
      await response.body?.cancel();
      const next = new URL(location, url);
      if (next.origin !== url.origin) headers = withoutCredentialHeaders(headers);
      url = next;
      continue;
    }
    return {
      url: url.toString(),
      status: response.status,
      ok: response.ok,
      text: await readTextCapped(response, request.maxBytes ?? DEFAULT_MAX_BYTES),
    };
  }
  throw new SafeFetchError(
    `blocked: more than ${MAX_SAFE_FETCH_REDIRECTS} redirects from ${String(request.url)}`,
  );
}
