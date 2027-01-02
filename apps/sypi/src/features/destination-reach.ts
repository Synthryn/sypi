import { BlockList, isIP } from "node:net";

const loopbackRange = new BlockList();
loopbackRange.addSubnet("127.0.0.0", 8, "ipv4");
loopbackRange.addAddress("::1", "ipv6");
const privateRange = new BlockList();
for (const [address, prefix] of [
  ["10.0.0.0", 8],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
] as const)
  privateRange.addSubnet(address, prefix, "ipv4");

/** Whether a URL host is `localhost` or an address in `range`; a name that only starts like one is not. */
function within(range: BlockList, hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/gu, "");
  const family = isIP(host);
  return family === 0 ? host === "localhost" : range.check(host, family === 4 ? "ipv4" : "ipv6");
}

/** What a destination at this address may reach beyond the public internet. */
export function destinationReach(url: URL): {
  readonly allowPrivateAddresses: boolean;
  readonly loopbackDevelopment: boolean;
} {
  const loopback = within(loopbackRange, url.hostname);
  return {
    allowPrivateAddresses: loopback || within(privateRange, url.hostname),
    loopbackDevelopment: loopback && url.protocol === "http:",
  };
}
