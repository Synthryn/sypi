import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

const internal = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
] as const)
  internal.addSubnet(address, prefix, "ipv4");
internal.addAddress("::", "ipv6");
internal.addAddress("::1", "ipv6");
internal.addSubnet("fc00::", 7, "ipv6");
internal.addSubnet("fe80::", 10, "ipv6");
internal.addSubnet("ff00::", 8, "ipv6");

export type Resolver = (hostname: string) => Promise<readonly string[]>;
export const resolveAddresses: Resolver = async (hostname) =>
  (await lookup(hostname, { all: true })).map((record) => record.address);

/** True for loopback, link-local, private, shared and other non-public addresses (IPv4-mapped IPv6 included). */
export function internalAddress(address: string): boolean {
  const family = isIP(address);
  return family === 0 || internal.check(address, family === 4 ? "ipv4" : "ipv6");
}

/** Throws unless every address the host name resolves to is public. */
export async function requirePublicHost(hostname: string, resolve: Resolver): Promise<void> {
  const bare = hostname.replace(/^\[|\]$/gu, "");
  let addresses: readonly string[];
  try {
    addresses = isIP(bare) ? [bare] : await resolve(bare);
  } catch {
    throw new Error(`${hostname} does not resolve`);
  }
  if (addresses.length === 0 || addresses.some(internalAddress))
    throw new Error(`${hostname} resolves to a loopback, private or link-local address`);
}

/** Why an `allowedHosts` entry may not skip the prompt: it names this machine or an address instead of a host name. */
export function unlistableHost(entry: string): string | undefined {
  let hostname: string;
  try {
    ({ hostname } = new URL(`http://${entry}`));
  } catch {
    return "not a host name";
  }
  const bare = hostname.replace(/^\[|\]$/gu, "").replace(/\.$/u, "");
  if (isIP(bare)) return "an IP address";
  if (bare === "localhost" || bare.endsWith(".localhost")) return "localhost";
  return undefined;
}
