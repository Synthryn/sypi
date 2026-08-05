/** Fail-closed HTTP policy for optional packages. */
import { lookup } from "node:dns/promises";

export class SafeHttpError extends Error {}

export type SafeHttpTransport = (
  url: string,
  init: {
    method: "GET";
    headers: Record<string, string>;
    redirect: "manual";
    signal?: AbortSignal;
  },
) => Promise<Response>;

export type SafeHttpResolver = (hostname: string) => Promise<string[]>;

/** Injected network boundary. Tests supply both functions and never use the network. */
export interface SafeHttpIO {
  transport: SafeHttpTransport;
  resolve: SafeHttpResolver;
}

export interface SafeHttpRequest {
  url: string;
  headers: Record<string, string>;
  maxBytes: number;
  signal?: AbortSignal;
}

export interface SafeHttpResponse {
  url: string;
  status: number;
  headers: Headers;
  body: Uint8Array;
}

export function defaultSafeHttpIO(): SafeHttpIO {
  return {
    transport: (url, init) => fetch(url, init),
    resolve: async (hostname) => {
      const records = await lookup(hostname, { all: true });
      return records.map((record) => record.address);
    },
  };
}

const IPV4_PATTERN = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u;
export const MAX_SAFE_HTTP_REDIRECTS = 5;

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

export function safeHttpAddressBlockReason(address: string): string | undefined {
  return address.includes(":") ? ipv6BlockReason(address) : ipv4BlockReason(address);
}

function assertUrlAllowed(url: URL): void {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SafeHttpError(`blocked: scheme "${url.protocol}" (only http/https allowed)`);
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (hostname === "" || hostname === "localhost" || hostname.endsWith(".localhost")) {
    throw new SafeHttpError(`blocked: hostname "${url.hostname}" is loopback`);
  }
  const reason = safeHttpAddressBlockReason(hostname);
  if (reason !== undefined) throw new SafeHttpError(`blocked: ${url.hostname} is ${reason}`);
}

async function assertResolvedAllowed(url: URL, resolve: SafeHttpResolver): Promise<void> {
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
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
    const reason = safeHttpAddressBlockReason(address);
    if (reason !== undefined)
      throw new SafeHttpError(`blocked: ${hostname} resolves to ${address} (${reason})`);
  }
}

async function readBodyCapped(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0)
    throw new SafeHttpError("blocked: maxBytes must be a non-negative integer");
  const declared = response.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) {
    throw new SafeHttpError(`blocked: response exceeds ${maxBytes} byte cap`);
  }
  if (response.body === null) return new Uint8Array();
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
      throw new SafeHttpError(`blocked: response exceeds ${maxBytes} byte cap`);
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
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

/** Fetch one public HTTP resource, revalidating every redirect and bounding its body. */
export async function safeHttpGet(
  request: SafeHttpRequest,
  io: SafeHttpIO,
): Promise<SafeHttpResponse> {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    throw new SafeHttpError(`blocked: "${request.url}" is not a valid absolute URL`);
  }
  let headers = request.headers;
  for (let hop = 0; hop <= MAX_SAFE_HTTP_REDIRECTS; hop += 1) {
    assertUrlAllowed(url);
    await assertResolvedAllowed(url, io.resolve);
    const init: Parameters<SafeHttpTransport>[1] = {
      method: "GET",
      headers,
      redirect: "manual",
    };
    if (request.signal !== undefined) init.signal = request.signal;
    const response = await io.transport(url.toString(), init);
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location !== null) {
      const next = new URL(location, url);
      if (next.origin !== url.origin) headers = withoutCredentialHeaders(headers);
      url = next;
      continue;
    }
    return {
      url: url.toString(),
      status: response.status,
      headers: response.headers,
      body: await readBodyCapped(response, request.maxBytes),
    };
  }
  throw new SafeHttpError(
    `blocked: more than ${MAX_SAFE_HTTP_REDIRECTS} redirects from ${request.url}`,
  );
}
