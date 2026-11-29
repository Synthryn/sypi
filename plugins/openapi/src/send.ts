import type { Configuration } from "./config.ts";
import { covering, METHODS, type Destination } from "./destinations.ts";
import type { Host } from "./host.ts";
import type { Built } from "./request.ts";
import { Refusal } from "./spec.ts";

/** Headers the host refuses from a package: the destination's credential and the transport carry them. */
const HOST_OWNED =
  /^(accept-encoding|host|authorization|cookie|set-cookie|x-api-key|api-key|forwarded|x-forwarded-.*|proxy-.*|connection|content-length|transfer-encoding|upgrade|trailer|te|expect)$/iu;
/** The host takes a request (body and headers) of at most 16 KiB. */
const REQUEST_BYTES = 15_000;
/** A reply body kept in memory; the host's own cap is lower unless the manifest raises it. */
const KEPT_BYTES = 24_000;

/** A request waiting for the person's Approve: exactly what would be sent. */
export interface Staged {
  /** `<spec>|<operation key>` the form belongs to. */
  readonly key: string;
  readonly method: Destination["method"];
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly destination: Destination;
  /** Header names left out because the host sets them (credentials come from the destination). */
  readonly dropped: readonly string[];
}

/** What came back. */
export interface Reply {
  readonly key: string;
  readonly status: number;
  /** Lower-cased names; cookies and credentials are never reported. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  /** The body was cut by the host or here. */
  readonly cut: boolean;
  readonly withheld: string;
  readonly ms: number;
  readonly bytes: number;
}

/** The request the form built, checked against the connected destinations; nothing is sent. */
export function stage(built: Built, key: string, config: Configuration): Staged {
  if (!METHODS.includes(built.method))
    throw new Refusal(`${built.method} cannot be sent: only ${METHODS.join(", ")}.`);
  if (built.missing.length > 0) throw new Refusal(`Fill in ${built.missing.join(", ")} first.`);
  if (built.method === "GET" && built.body !== "")
    throw new Refusal("A GET request cannot carry a body: empty the body field.");
  if (!URL.canParse(built.url) || !/^https?:\/\/[^/@]*(\/|$)/iu.test(built.url))
    throw new Refusal(`${built.url} is not an http(s) address without credentials.`);
  const kept = new Map<string, readonly [string, string]>([
    ["accept", ["Accept", "application/json, */*;q=0.5"]],
  ]);
  const dropped: string[] = [];
  for (const line of built.headers) {
    const at = line.indexOf(":");
    const name = line.slice(0, at).trim();
    if (HOST_OWNED.test(name)) dropped.push(name);
    else kept.set(name.toLowerCase(), [name, line.slice(at + 1).trim()]);
  }
  kept.set("user-agent", ["User-Agent", "sypi-openapi"]);
  const headers = Object.fromEntries(kept.values());
  if (Buffer.byteLength(built.body) + Buffer.byteLength(JSON.stringify(headers)) > REQUEST_BYTES)
    throw new Refusal("The request is too large to send (15 KB of headers and body).");
  const destination = covering(config.destinations, built.method, built.url);
  if (!destination)
    throw new Refusal(
      `No ${built.method} destination covers ${built.url}. Run the palette action “Connect an HTTP API” with that server's address (the token is kept by the host), then try again.`,
    );
  return {
    key,
    method: built.method as Destination["method"],
    url: built.url,
    headers,
    body: built.body,
    destination,
    dropped,
  };
}

/** The request line and the headers, as they go. */
export const requestHead = (staged: Staged): string =>
  [
    `${staged.method} ${staged.url}`,
    ...Object.entries(staged.headers).map(([name, value]) => `${name}: ${value}`),
  ].join("\n");

/** The whole request: the head, a blank line, the body. */
export const preview = (staged: Staged): string =>
  staged.body === "" ? requestHead(staged) : `${requestHead(staged)}\n\n${staged.body}`;

/** A JSON body is shown indented; anything else as it came. */
function readable(body: string): string {
  try {
    return body.length <= KEPT_BYTES ? JSON.stringify(JSON.parse(body), null, 2) : body;
  } catch {
    return body;
  }
}

/** Sends exactly the staged request through its destination; the host adds the credential. */
export async function transmit(
  host: Host,
  occurrenceId: string,
  config: Configuration,
  staged: Staged,
): Promise<Reply> {
  const started = Date.now();
  let value: unknown;
  try {
    value = await host.effect(
      occurrenceId,
      {
        kind: "network.request",
        destinationId: staged.destination.destinationId,
        destinationRevision: staged.destination.destinationRevision,
        method: staged.method,
        url: staged.url,
        headers: staged.headers,
        body: staged.body,
        responseHeaders: true,
      },
      config.timeoutSeconds * 1000,
    );
  } catch (error) {
    throw new Refusal(
      `No answer: ${String(error).slice(0, 200)}.${staged.method === "GET" ? "" : " The request may have been delivered: check before sending it again."}`,
    );
  }
  const got = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  if (typeof got["statusCode"] !== "number")
    throw new Refusal("The host's answer was not a response.");
  const raw = typeof got["body"] === "string" ? got["body"] : "";
  const body = readable(raw);
  return {
    key: staged.key,
    status: got["statusCode"],
    headers: (got["headers"] ?? {}) as Record<string, string>,
    body: body.slice(0, KEPT_BYTES),
    cut: got["truncated"] === true || body.length > KEPT_BYTES,
    withheld: typeof got["bodyWithheld"] === "string" ? got["bodyWithheld"] : "",
    ms: Date.now() - started,
    bytes: Buffer.byteLength(raw),
  };
}
