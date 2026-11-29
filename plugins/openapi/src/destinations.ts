import { isPluginHostId } from "sypi/sdk/host";

/** A consented endpoint: the folder prefix (or exact URL) one method may reach. */
export interface Destination {
  readonly destinationId: string;
  readonly destinationRevision: string;
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly url: string;
}
export const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

const fail = (why: string) => new Error(`Invalid openapi configuration: destinations: ${why}`);

export function destination(entry: unknown): Destination {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry))
    throw fail("each is an object");
  const { destinationId, destinationRevision, method, url } = entry as Record<string, unknown>;
  if (!isPluginHostId(destinationId) || !isPluginHostId(destinationRevision))
    throw fail("each needs destinationId and destinationRevision");
  if (typeof method !== "string" || !METHODS.includes(method)) throw fail("a method is unknown");
  if (typeof url !== "string" || !URL.canParse(url) || !/^https?:/iu.test(url))
    throw fail("a url must be an http(s) URL");
  return {
    destinationId: String(destinationId),
    destinationRevision: String(destinationRevision),
    method: method as Destination["method"],
    url,
  };
}

/** The destination that covers `url` for `method`: the longest matching prefix wins. */
export const covering = (
  list: readonly Destination[],
  method: string,
  url: string,
): Destination | undefined =>
  list
    .filter((entry) => entry.method === method && url.startsWith(entry.url))
    .toSorted((a, b) => b.url.length - a.url.length)[0];
