import { BlockList, isIP } from "node:net";

const denied = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  denied.addSubnet(address, prefix, "ipv4");
for (const [address, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  denied.addSubnet(address, prefix, "ipv6");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const loopback = new BlockList();
loopback.addSubnet("127.0.0.0", 8, "ipv4");
loopback.addAddress("::1", "ipv6");
export type NetworkResolver = (
  hostname: string,
) => Promise<readonly { address: string; family: number }[]>;

/** Validate every DNS answer before selecting one address for a pinned connection. */
export function checkedNetworkAddress(
  records: readonly { address: string; family: number }[],
  policy: {
    readonly allowPrivateAddresses: boolean;
    readonly loopbackOnly: boolean;
    readonly loopbackDevelopment: boolean;
  },
): { address: string; family: number } {
  if (!records.length) throw new Error("No destination addresses");
  for (const record of records) {
    const family = isIP(record.address);
    const type = family === 4 ? "ipv4" : "ipv6";
    if (
      !family ||
      family !== record.family ||
      record.address.includes("%") ||
      (!policy.allowPrivateAddresses &&
        (denied.check(record.address, type) ||
          (family === 6 && !globalV6.check(record.address, type)))) ||
      (policy.loopbackOnly &&
        (!policy.loopbackDevelopment || !loopback.check(record.address, type)))
    )
      throw new Error("Destination address refused");
  }
  const selected = records[0];
  if (!selected) throw new Error("No destination addresses");
  return { ...selected };
}
