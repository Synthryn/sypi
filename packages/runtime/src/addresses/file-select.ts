import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { splitSelectors, type MetaRange } from "../../../protocol/src/meta-address.ts";
import type { ManagedFileToolResult } from "../tools/managed-files/types.ts";
import { runJq } from "./file-jq.ts";
import { AddressError, clipText, intQuery, lineRange } from "./types.ts";

/** A plain file path with the selectors the read tool understands: lines, `:raw`, and `?query`. */
export interface FileTarget {
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly range?: MetaRange;
}

/** The read tool's own gated reads, which this module wraps; it never opens a file the gate refused. */
export interface FileIo {
  /** The whole file as text (the read tool's `read`). */
  whole(path: string): Promise<ManagedFileToolResult>;
  /** The model's view of a whole file's text (line anchors or numbers when the run uses them). */
  view(text: string): string;
}

const JSON_FILE = /\.(?:json|jsonl|ndjson)$/iu;
const MAX_TEXT_BYTES = 64 * 1024;

/** Whether a plain file path carries a selector for `readTarget` to handle. */
export const selects = (target: FileTarget): boolean =>
  target.range !== undefined || Object.keys(target.query).length > 0;

/** The selectors on a model's plain file path, or undefined when it is an ordinary path. A path that exists as written is never split (`notes:v2.txt`). */
export function plainTarget(root: string, path: string): FileTarget | AddressError | undefined {
  if (!/[:?]/u.test(path)) return undefined;
  // No Windows name holds `:` or `?`, and asking about a network path there would contact the server.
  const asWritten = process.platform !== "win32" && existsSync(resolve(root, path));
  // `\\\\?\\` is not a query: the path check refuses it, with its own reason.
  if (process.platform === "win32" && /^[\\/]{2}/u.test(path)) return undefined;
  const split = asWritten ? { path, query: {} } : splitSelectors(path);
  if ("error" in split) return new AddressError(split.error);
  return selects(split) ? split : undefined;
}

const completed = (text: string): ManagedFileToolResult => {
  const bytes = Buffer.byteLength(text);
  return {
    status: "completed",
    operation: "read-range",
    offset: 0,
    requestedBytes: bytes,
    bytesRead: bytes,
    eof: true,
    encoding: "utf-8",
    text,
  };
};

const rejected = (error: unknown): ManagedFileToolResult => {
  if (!(error instanceof AddressError)) throw error;
  return { status: "rejected", reason: error.message };
};

/** A rendered listing or table, paged by `:lines` and cut at 64 KiB. */
const shown = (text: string, range: MetaRange | undefined): string =>
  clipText(lineRange(text, range), MAX_TEXT_BYTES);

/** Parses JSON, falling back to JSON Lines (one value per line) as an array. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    const lines = text.split("\n").filter((line) => line.trim() !== "");
    try {
      if (lines.length > 1) return lines.map((line) => JSON.parse(line) as unknown);
    } catch {
      // The whole-document error below is the useful one.
    }
    throw new AddressError(
      `not valid JSON: ${error instanceof Error ? error.message : "parse error"}`,
    );
  }
}

function queryJson(text: string, target: FileTarget, query: string): string {
  const outputs = runJq(parseJson(text), query);
  if (outputs.length === 0) throw new AddressError("the query matched nothing");
  // Several outputs page like one array of them; one output is shown as it is (an array pages too).
  const result: unknown = outputs.length === 1 ? outputs[0] : outputs;
  if (!Array.isArray(result)) return JSON.stringify(result, null, 2) ?? "null";
  const offset = intQuery(target, "offset", 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = intQuery(target, "limit", 50, 1, 1000);
  const page = result.slice(offset, offset + limit);
  const end = offset + page.length;
  return `${JSON.stringify(page, null, 2)}\n[items ${offset}-${Math.max(offset, end - 1)} of ${result.length}${end < result.length ? `; continue with offset=${end}` : ""}]`;
}

/** Reads a plain file with selectors: `:lines`/`:raw` on text and `?q=` on JSON, through the read tool's gate. */
export async function readTarget(io: FileIo, target: FileTarget): Promise<ManagedFileToolResult> {
  try {
    const whole = await io.whole(target.path);
    if (whole.status !== "completed" || whole.operation !== "read") return whole;
    const { query } = target;
    const queried = JSON_FILE.test(target.path) ? ["q", "offset", "limit"] : [];
    const stray = Object.keys(query).find((key) => !queried.includes(key));
    if (stray !== undefined)
      throw new AddressError(
        queried.length === 0
          ? `?${stray}= selects nothing in ${target.path}; ?q= is for JSON files`
          : `unknown ?${stray}= selector; JSON files take ?q=, &offset= and &limit=`,
      );
    if (query["q"] !== undefined)
      return completed(shown(queryJson(whole.text, target, query["q"]), target.range));
    if (query["offset"] !== undefined || query["limit"] !== undefined)
      throw new AddressError("&offset= and &limit= page a ?q= result");
    const { range } = target;
    // A raw read is the file's bytes as text; otherwise the view the run's edit format reads.
    return completed(lineRange(range?.raw === true ? whole.text : io.view(whole.text), range));
  } catch (error) {
    return rejected(error);
  }
}
