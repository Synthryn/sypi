import type { Configuration, Destination } from "./config.ts";
import type { Host } from "./host.ts";
import type { Fetch } from "./links.ts";

/** The GET destination that covers `url`: the longest matching prefix wins. */
export const destinationFor = (config: Configuration, url: string): Destination | undefined =>
  config.destinations
    .filter((entry) => entry.method === "GET" && url.startsWith(entry.url))
    .toSorted((a, b) => b.url.length - a.url.length)[0];

/** Asks each address through the destination the person consented to; an address no destination covers is not asked. */
export function fetcher(host: Host, occurrenceId: string, config: Configuration): Fetch {
  return async (url) => {
    const destination = destinationFor(config, url);
    if (!destination)
      return {
        failed: `No consented GET destination covers ${URL.canParse(url) ? new URL(url).origin : url}: connect an HTTP API for it to check those links.`,
      };
    try {
      const value = (await host.effect(
        occurrenceId,
        {
          kind: "network.request",
          destinationId: destination.destinationId,
          destinationRevision: destination.destinationRevision,
          method: "GET",
          url,
          headers: {},
          body: "",
        },
        config.externalSeconds * 1000,
      )) as { statusCode?: unknown } | null;
      return typeof value?.statusCode === "number"
        ? { status: value.statusCode }
        : { failed: `No status came back for ${url}.` };
    } catch (error) {
      return {
        failed: `${url}: ${(error instanceof Error ? error.message : String(error)).slice(0, 160)}`,
      };
    }
  };
}
