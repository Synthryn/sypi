import type { HarConfig } from "../../config/domains/har.ts";
import { fill } from "../../text/template.ts";

type Json = Record<string, unknown>;

const object = (value: unknown): Json | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Json)
    : undefined;
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const count = (value: unknown): number => (typeof value === "number" ? value : 0);
const list = (value: unknown): Json[] =>
  Array.isArray(value)
    ? value.flatMap((item) => (object(item) === undefined ? [] : [item as Json]))
    : [];

function side(label: string, part: Json | undefined): string[] {
  if (part === undefined) return [];
  const headers = list(part["headers"]).map((h) => `  ${text(h["name"])}: ${text(h["value"])}`);
  const body = object(part["body"]);
  const shown = text(body?.["text"]);
  const note = text(body?.["omitted"]);
  return [
    label,
    ...headers,
    ...(shown === "" ? [] : ["", ...shown.split("\n")]),
    ...(note === "" ? [] : [`  (${note})`]),
    ...(body?.["truncated"] === true ? ["  ..."] : []),
  ];
}

/**
 * The lines a HAR card draws for one result of the `har` tool: its listed requests, one request in
 * full, or the timings. `undefined` when the output is not a HAR result (an error message, say).
 */
export function harLines(output: string, t: HarConfig): string[] | undefined {
  let data: Json | undefined;
  try {
    data = object(JSON.parse(output));
  } catch {
    return undefined;
  }
  if (data === undefined) return undefined;
  if (Array.isArray(data["entries"])) {
    const rows = list(data["entries"]).map((entry) =>
      fill(t.line, {
        index: count(entry["index"]),
        method: text(entry["method"]),
        status: count(entry["status"]),
        url: text(entry["url"]),
        mime: text(entry["mime"]),
        ms: count(entry["ms"]),
      }),
    );
    const head = fill(t.summary, {
      matched: count(data["matched"]),
      total: count(data["total"]),
      source: text(data["source"]),
    });
    const held = rows.length - t.maxEntries;
    return [
      head,
      ...(rows.length === 0 ? [t.empty] : rows.slice(0, t.maxEntries)),
      ...(held > 0 ? [fill(t.more, { n: held })] : []),
    ];
  }
  if (data["totalMs"] !== undefined) {
    const slow = list(data["slowest"]).map((entry) =>
      fill(t.line, {
        index: count(entry["index"]),
        method: text(entry["method"]),
        status: count(entry["status"]),
        url: text(entry["url"]),
        mime: "",
        ms: count(entry["ms"]),
      }),
    );
    const head = fill(t.timings, {
      matched: count(data["matched"]),
      total: count(data["totalMs"]),
      p50: count(data["p50Ms"]),
      p95: count(data["p95Ms"]),
      max: count(data["maxMs"]),
    });
    return [head, ...slow];
  }
  if (data["url"] !== undefined) {
    return [
      fill(t.entry, {
        method: text(data["method"]),
        url: text(data["url"]),
        status: count(data["status"]),
      }),
      ...side(t.requestLabel, object(data["request"])),
      ...side(t.responseLabel, object(data["response"])),
    ];
  }
  return undefined;
}
