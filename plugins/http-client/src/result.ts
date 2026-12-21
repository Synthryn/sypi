import { type PluginHostJson, clip } from "@synthryn/sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { lineDiff } from "./diff.ts";
import { kindOf, pretty, size, span, statusLine, toneOf, type Kind } from "./format.ts";
import type { Reply, Sent } from "./host.ts";
import type { Collection, Run } from "./store.ts";

type Json = PluginHostJson;
/** A frame holds 64 KiB; the result stays well under. */
const FRAME_BUDGET = 56_000;

/** The response as people read it: its kind and the body, indented and cut to the configured length. */
export function shown(reply: Reply, config: Configuration, limit = config.bodyChars) {
  const contentType = reply.headers["content-type"] ?? "";
  const kind: Kind = reply.withheld !== "" ? "empty" : kindOf(contentType, reply.body);
  const text =
    kind === "binary"
      ? `(binary content, ${size(Buffer.byteLength(reply.body))})`
      : pretty(kind, reply.body, config.prettyPrint);
  return {
    kind,
    contentType,
    text: clip(text, limit),
    cut: text.length > limit || reply.truncated,
  };
}

/** Why a body is missing or short, in words that say what to change. */
function notesFor(reply: Reply, cutByUs: boolean, config: Configuration): string[] {
  const notes: string[] = [];
  if (reply.withheld.startsWith("redirect"))
    notes.push(
      `Redirect not followed${reply.headers["location"] ? ` (Location: ${clip(reply.headers["location"], 200)})` : ""}: send the request to the new address, which needs its own destination.`,
    );
  else if (reply.withheld !== "")
    notes.push(
      `The host withheld the body (${reply.withheld}). A destination must allow credentialed response bodies to show it.`,
    );
  if (reply.truncated)
    notes.push(
      "The response was cut at the destination's size cap; raise “Response cap” on the destination (up to 48 KB).",
    );
  if (cutByUs && !reply.truncated)
    notes.push(`The body is shown cut at ${config.bodyChars} characters (setting bodyChars).`);
  return notes;
}

interface CardContext {
  readonly sent: Sent;
  readonly env: string;
  readonly request: string;
  /** What changed since this request's previous run, when there was one. */
  readonly changed: string;
}

/** A request's response as a reader-shaped result: status chip, timing, headers table and body. */
export function card(
  reply: Reply,
  context: CardContext,
  config: Configuration,
): Record<string, Json> {
  const body = shown(reply, config);
  const bytes = Buffer.byteLength(reply.body);
  const headers = Object.entries(reply.headers).toSorted(([a], [b]) => a.localeCompare(b));
  const meta = [
    ["Environment", context.env],
    ["Request", context.request],
    ["Since last run", context.changed],
  ]
    .filter(([, value]) => value !== "")
    .map(([key, value]) => ({ key: key as string, value: clip(value as string, 300) }));
  const notes = notesFor(reply, body.cut, config);
  const out: Record<string, Json> = {
    type: body.kind,
    status: statusLine(reply.status),
    tone: toneOf(reply.status),
    path: clip(`${context.sent.method} ${context.sent.url}`, 1000),
    summary: `${span(reply.ms)} · ${size(bytes)}${body.contentType === "" ? "" : ` · ${clip(body.contentType, 60)}`}`,
    statusCode: reply.status,
    ms: reply.ms,
    size: bytes,
    truncated: body.cut,
    text: body.text,
    columns: ["Header", "Value"],
    rows: headers
      .slice(0, config.headersShown)
      .map(([name, value]) => [clip(name, 60), clip(value, 500)]),
    meta,
    notes: [
      ...(headers.length > config.headersShown
        ? [`${headers.length - config.headersShown} more headers not shown (setting headersShown).`]
        : []),
      ...notes,
    ].slice(0, 10),
  };
  // JSON escaping can multiply a body; shrink it until the result fits one frame.
  while (
    Buffer.byteLength(JSON.stringify(out)) > FRAME_BUDGET &&
    (out["text"] as string).length > 0
  ) {
    out["text"] = (out["text"] as string).slice(0, Math.floor((out["text"] as string).length / 2));
    out["truncated"] = true;
  }
  return out;
}

/** What a run stores of a response (the body in its read form, cut to the history length). */
export function storable(
  reply: Reply,
  sent: Sent,
  env: string,
  config: Configuration,
): Omit<Run, "n" | "at"> {
  const body = shown(reply, config, config.historyBodyChars);
  return {
    method: sent.method,
    url: sent.url,
    status: reply.status,
    ms: reply.ms,
    size: Buffer.byteLength(reply.body),
    env,
    kind: body.kind,
    headers: Object.fromEntries(
      Object.entries(reply.headers)
        .slice(0, 30)
        .map(([k, v]) => [k, clip(v, 200)]),
    ),
    body: body.text,
    truncated: body.cut,
  };
}

const ago = (at: number, now: number) => {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 90) return `${seconds}s ago`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min ago`;
  return seconds < 129_600
    ? `${Math.round(seconds / 3600)} h ago`
    : `${Math.round(seconds / 86_400)} d ago`;
};
export const lastLine = (run: Run | undefined, now: number) =>
  run === undefined ? "never run" : `${run.status} · ${span(run.ms)} · ${ago(run.at, now)}`;

/** What differs between two runs: status, size, headers and body. */
export function compare(older: Run, newer: Run) {
  const body = lineDiff(older.body, newer.body, [`run #${older.n}`, `run #${newer.n}`]);
  const names = [
    ...new Set([...Object.keys(older.headers), ...Object.keys(newer.headers)]),
  ].toSorted();
  const volatile =
    /^(date|age|expires|x-request-id|x-trace-id|cf-ray|server-timing|x-amzn-requestid|x-runtime)$/iu;
  const headers = names.filter(
    (name) => older.headers[name] !== newer.headers[name] && !volatile.test(name),
  );
  const facts = [
    older.status !== newer.status ? `status ${older.status} → ${newer.status}` : "",
    older.size !== newer.size ? `size ${size(older.size)} → ${size(newer.size)}` : "",
    headers.length > 0 ? `${headers.length} header${headers.length === 1 ? "" : "s"} changed` : "",
    body.added + body.removed > 0 ? `body +${body.added} −${body.removed} lines` : "",
  ].filter((fact) => fact !== "");
  return { body, headers, summary: facts.length === 0 ? "identical" : facts.join(", ") };
}

/** The saved requests of a collection and its environments, as a table. */
export function listing(
  name: string,
  collection: Collection,
  last: (request: string) => Run | undefined,
  config: Configuration,
  now: number,
): Record<string, Json> {
  const requests = Object.values(collection.requests).toSorted((a, b) =>
    a.name.localeCompare(b.name),
  );
  const environments = Object.entries(collection.environments);
  return {
    type: "http-collection",
    summary: `${name}: ${requests.length} saved request${requests.length === 1 ? "" : "s"}, ${environments.length} environment${environments.length === 1 ? "" : "s"}${collection.env === "" ? "" : `, using ${collection.env}`}`,
    count: requests.length,
    truncated: requests.length > config.requestsShown,
    text: "",
    columns: ["Request", "Method", "URL", "Last run"],
    rows: requests
      .slice(0, config.requestsShown)
      .map((saved) => [
        clip(saved.name, 80),
        saved.method,
        clip(saved.url, 200),
        lastLine(last(saved.name), now),
      ]),
    meta: environments.slice(0, 12).map(([env, variables]) => ({
      key: `${env === collection.env ? "● " : ""}${clip(env, 40)}`,
      value: clip(
        Object.entries(variables)
          .map(([k, v]) => `${k}=${clip(v, 60)}`)
          .join(", ") || "(no variables)",
        300,
      ),
    })),
    notes: [],
  };
}
