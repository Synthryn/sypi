import type { ChannelInstance, ChannelPorts } from "./channel-types.ts";

const MAX_LIST = 64;

/** Ids a person typed into a text setting: separated by commas or spaces, bounded. */
export function parseSenderList(value: unknown): readonly string[] {
  if (typeof value !== "string") return [];
  return [...new Set(value.split(/[\s,]+/u).filter((id) => id !== "" && id.length <= 256))].slice(
    0,
    MAX_LIST,
  );
}

/** Whether `host` is one of the declared patterns: an exact name, or `*.suffix` for a subdomain of suffix. */
export function channelHostAllowed(host: string, patterns: readonly string[]): boolean {
  const name = host.toLowerCase().replace(/^\[|\]$/gu, "");
  return patterns.some((pattern) =>
    pattern.startsWith("*.") ? name.endsWith(pattern.slice(1)) : name === pattern,
  );
}

export const loopback = (host: string) =>
  host === "localhost" || host === "[::1]" || /^127(\.\d{1,3}){3}$/u.test(host);

/** The ids listed in the instance's `<channel>Senders` or `<channel>Approvers` setting. */
export function listed(
  ports: ChannelPorts,
  instance: ChannelInstance,
  channel: string,
  kind: "Senders" | "Approvers",
): readonly string[] {
  const settings = ports.settings(instance);
  return parseSenderList(
    settings !== null && typeof settings === "object"
      ? (settings as Record<string, unknown>)[`${channel}${kind}`]
      : undefined,
  );
}

export function declaration(ports: ChannelPorts, instance: ChannelInstance, channel: string) {
  return ports.declared(instance).find((item) => item.id === channel);
}

/** The channel is still allowed to talk: the package is enabled with its grant, and someone may send. */
export function live(ports: ChannelPorts, instance: ChannelInstance, channel: string): boolean {
  return (
    declaration(ports, instance, channel) !== undefined &&
    listed(ports, instance, channel, "Senders").length > 0
  );
}

export const channelKey = (instance: ChannelInstance, channel: string) =>
  `${instance.instanceId}\u0000${channel}`;
