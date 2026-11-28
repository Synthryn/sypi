import { clip } from "../../openapi/src/nodes.ts";
import type { Logged } from "./server.ts";

/** `#12 GET /pets/1 200 3ms`: one request on a line. */
export const line = (entry: Logged): string =>
  `#${entry.id} ${entry.method} ${entry.path} ${entry.status} ${entry.ms}ms${entry.injected ? " (injected error)" : ""}`;

/** A JSON body is pretty-printed; anything else stays as it is. */
function pretty(body: string): string {
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
}

const headerLines = (headers: Readonly<Record<string, string>>) =>
  Object.entries(headers)
    .map(([name, value]) => `${name}: ${value}`)
    .join("\n");

const part = (
  head: string,
  headers: Readonly<Record<string, string>>,
  body: string,
  chars: number,
) =>
  clip(
    [head, headerLines(headers), "", body === "" ? "(no body)" : pretty(body)].join("\n"),
    chars,
  );

/** A request as it arrived. */
export const requestText = (entry: Logged, chars: number): string =>
  part(`${entry.method} ${entry.path}`, entry.requestHeaders, entry.requestBody, chars);

/** The response the server sent. */
export const responseText = (entry: Logged, chars: number): string =>
  part(`HTTP ${entry.status}`, entry.responseHeaders, entry.responseBody, chars);
