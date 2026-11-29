import { createHash } from "node:crypto";
import { access } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import type { PluginHostEffectSpec } from "sypi/sdk/host";
import type { Configuration } from "./config.ts";
import type { Dataset } from "./dataset.ts";
import { Refusal, typed, type Cell } from "./infer.ts";
import { MAX_WRITE, patchOf } from "./patch.ts";

export type ExportFormat = "csv" | "json";

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const csvField = (cell: Cell) => {
  if (cell === null) return "";
  const text = String(cell);
  return /[",\n\r]|^\s|\s$/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

/** The lines of the export, as many whole rows as fit in `budget` bytes, and how many rows that is. */
export function serialize(
  data: Dataset,
  rows: readonly Cell[][],
  format: ExportFormat,
  budget: number,
) {
  const { columns, kinds, emptyIsNull } = data.schema;
  const lines: string[] = [];
  let bytes = 0;
  let count = 0;
  const add = (line: string) => {
    bytes += Buffer.byteLength(line) + 1;
    lines.push(line);
  };
  if (format === "csv") add(columns.map(csvField).join(","));
  for (const row of rows) {
    const line =
      format === "csv"
        ? columns.map((_, c) => csvField(row[c] ?? null)).join(",")
        : `  ${JSON.stringify(
            Object.fromEntries(
              columns.map((name, c) => [
                name,
                typed(row[c] ?? null, kinds[c] ?? "string", emptyIsNull),
              ]),
            ),
          )}`;
    if (bytes + Buffer.byteLength(line) + 2 > budget && count > 0) break;
    add(line);
    count++;
  }
  if (format === "json") {
    const body = lines.map((line, i) => (i < lines.length - 1 ? `${line},` : line));
    return { lines: ["[", ...body, "]"], count };
  }
  return { lines, count };
}

/** Whole lines grouped into pieces of at most `size` bytes. */
function pieces(lines: readonly string[], size: number): string[] {
  const out: string[] = [];
  let current = "";
  for (const line of lines) {
    const text = `${line}\n`;
    if (Buffer.byteLength(text) > MAX_WRITE / 2)
      throw new Refusal("A row is too large to write to the workspace in one piece.");
    if (current !== "" && Buffer.byteLength(current) + Buffer.byteLength(text) > size) {
      out.push(current);
      current = "";
    }
    current += text;
  }
  return current === "" ? out : [...out, current];
}

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

/** A path next to the data file (or in `exportDirectory`) that does not exist yet. */
export async function targetFor(
  workspace: string,
  data: Dataset,
  format: ExportFormat,
  config: Configuration,
) {
  const folder = config.exportDirectory === "" ? dirname(data.file) : config.exportDirectory;
  const stem = basename(data.file, extname(data.file));
  const label = data.format === "sqlite" ? `${stem}-${data.table ?? "table"}` : stem;
  const safe = label.replace(/[^A-Za-z0-9._-]+/gu, "_");
  for (let n = 1; n < 1000; n++) {
    const name = `${safe}.filtered${n === 1 ? "" : `-${n}`}.${format}`;
    const path = folder === "." ? name : join(folder, name);
    if (!(await exists(join(workspace, path)))) return path;
  }
  throw new Refusal("Too many exports of this file already exist.");
}

/**
 * Creates a new file with the rows, in pieces the host can take: the first creates it, each next
 * one is a patch against the text before it. The host asks to approve every write; a refusal
 * leaves the file as far as it got and is thrown with how far.
 */
export async function writeExport(
  workspace: string,
  path: string,
  lines: readonly string[],
  chunkBytes: number,
  effect: (spec: PluginHostEffectSpec) => Promise<unknown>,
): Promise<number> {
  const parts = pieces(lines, chunkBytes);
  let before = "";
  for (const [i, piece] of parts.entries()) {
    const after = before + piece;
    const patch = i === 0 ? { oldText: undefined, newText: after } : patchOf(before, after);
    if (!patch) continue;
    if (
      Buffer.byteLength(patch.newText) > MAX_WRITE ||
      Buffer.byteLength(patch.oldText ?? "") > MAX_WRITE
    )
      throw new Refusal(`${path} could not be written in pieces: too much repeats.`);
    try {
      await effect({
        kind: "workspace.write",
        path: join(workspace, path),
        expectedDigest: i === 0 ? null : digest(before),
        ...(patch.oldText === undefined ? {} : { oldText: patch.oldText }),
        newText: patch.newText,
      });
    } catch (error) {
      const why = (error instanceof Error ? error.message : String(error)).slice(0, 160);
      throw new Refusal(
        `Export stopped after ${i} of ${parts.length} pieces (${why}); ${path}${i > 0 ? " holds what was written" : " was not created"}.`,
      );
    }
    before = after;
  }
  return parts.length;
}
