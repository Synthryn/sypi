import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import type { PluginHostJson } from "sypi/sdk/host";
import type { Configuration } from "./config.ts";
import type { CellResult, Display, Language } from "./kernel.ts";

/** One host frame is 64 KiB; leave room for the envelope. */
const FRAME_BUDGET = 56000;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const LABEL: Record<Language, string> = { python: "Python", javascript: "JavaScript" };

type Json = { [key: string]: PluginHostJson };

const clip = (value: string, limit: number) =>
  value.length > limit ? `${value.slice(0, limit - 1)}…` : value;

/** A table as aligned text, for tables after the first (the first is a structured result). */
export function tableText(
  columns: readonly string[],
  rows: readonly (readonly string[])[],
): string {
  const widths = columns.map((name, at) =>
    Math.max(name.length, ...rows.map((row) => (row[at] ?? "").length)),
  );
  const line = (cells: readonly string[]) =>
    cells
      .map((cell, at) => cell.padEnd(widths[at] ?? 0))
      .join("  ")
      .trimEnd();
  return [line(columns), ...rows.map(line)].join("\n");
}

/** The PNG files a cell produced, and the images that could not be kept (with why). */
export interface Saved {
  paths: string[];
  skipped: string[];
}

/** Saves a cell's PNGs under the workspace and returns their workspace-relative paths. */
export function saveImages(
  workspace: string,
  config: Configuration,
  language: Language,
  cell: number,
  images: readonly string[],
): Saved {
  const paths: string[] = [];
  const skipped: string[] = [];
  if (images.length === 0) return { paths, skipped };
  const root = realpathSync(workspace);
  const directory = join(root, ...config.outputDirectory.split("/"));
  mkdirSync(directory, { recursive: true });
  // A link inside the workspace must not send the picture somewhere else.
  const inside = relative(root, realpathSync(directory));
  if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside))
    return { paths, skipped: ["the image folder resolves outside the workspace"] };
  const stamp = Date.now().toString(36);
  for (const [at, data] of images.entries()) {
    const bytes = Buffer.from(data, "base64");
    if (at >= config.maxImages) skipped.push(`image ${at + 1} (only ${config.maxImages} are kept)`);
    else if (!bytes.subarray(0, 8).equals(PNG)) skipped.push(`image ${at + 1} (not a PNG)`);
    else if (bytes.length > config.maxImageBytes)
      skipped.push(`image ${at + 1} (${bytes.length} bytes is over ${config.maxImageBytes})`);
    else {
      const file = join(directory, `${language}-c${cell}-${stamp}-${at + 1}.png`);
      // "wx": an earlier picture is never overwritten.
      writeFileSync(file, bytes, { flag: "wx" });
      paths.push(relative(root, file).split(sep).join("/"));
    }
  }
  return { paths, skipped };
}

/** What the person (and the model) is told about the cell in one line. */
function summarize(language: Language, result: CellResult, notes: readonly string[]): string {
  const head = `${LABEL[language]}${result.version === "" ? "" : ` ${result.version}`} cell ${result.cell}`;
  const took =
    result.durationMs < 1000
      ? `${result.durationMs} ms`
      : `${(result.durationMs / 1000).toFixed(1)} s`;
  // A Python traceback ends with the error; a V8 stack starts with it (after any source excerpt).
  const lines = result.error.split("\n").filter((line) => line.trim() !== "");
  const lastLine =
    (language === "python"
      ? lines.at(-1)
      : (lines.find((line) => /^[A-Za-z]*Error\b/u.test(line)) ?? lines[0])) ?? "";
  const outcome = result.ok
    ? `ran in ${took}`
    : result.timedOut
      ? result.killed
        ? "timed out; the kernel was stopped and its variables are gone"
        : `timed out after ${took} and was interrupted; variables are kept`
      : result.killed
        ? "ended the kernel; its variables are gone"
        : `failed: ${clip(lastLine, 200)}`;
  return clip(
    [
      `${head} ${outcome}.`,
      result.restartedBecause ? `New kernel: ${result.restartedBecause}` : "",
      ...notes,
    ]
      .filter((part) => part !== "")
      .join(" "),
    600,
  );
}

/**
 * The tool result for one cell: the summary and printed text, the first table as columns and rows,
 * PNG file paths, flags. Shaped like a reader result so the generic card draws it as a table with
 * the output below.
 */
export function shape(
  language: Language,
  result: CellResult,
  config: Configuration,
  saved: Saved,
): Json {
  const notes: string[] = [];
  const tables = result.displays.filter(
    (item): item is Extract<Display, { kind: "table" }> => item.kind === "table",
  );
  const [first, ...more] = tables;
  const cut = (value: string) => clip(value, config.maxCellChars);
  const columns = (first?.columns ?? []).map(cut);
  let rows = (first?.rows ?? []).map((row) => row.map(cut));
  let truncated = result.dropped > 0;
  if (first && first.total > first.rows.length) {
    truncated = true;
    notes.push(`Showing ${first.rows.length} of ${first.total} rows.`);
  }
  if (saved.paths.length > 0)
    notes.push(`Saved ${saved.paths.length === 1 ? "an image" : `${saved.paths.length} images`}.`);
  for (const why of saved.skipped) notes.push(`Skipped ${why}.`);
  if (result.dropped > 0) notes.push(`${result.dropped} bytes of output were cut.`);
  const texts = result.displays.flatMap((item) => (item.kind === "text" ? [item.text] : []));
  const extra = more.map((table) => tableText(table.columns, table.rows));
  const parts = [result.stdout.replace(/\n+$/u, ""), ...texts, ...extra];
  if (result.stderr !== "") parts.push(`[stderr]\n${result.stderr.replace(/\n+$/u, "")}`);
  if (result.error !== "") parts.push(result.error.replace(/\n+$/u, ""));
  let text = parts.filter((part) => part !== "").join("\n");
  const output: Json = {
    type: language,
    ok: result.ok,
    refused: false,
    timedOut: result.timedOut,
    truncated,
    cell: result.cell,
    durationMs: result.durationMs,
    summary: summarize(language, result, notes),
    text,
    columns,
    rows,
    paths: saved.paths,
  };
  // Long text or a wide table can outgrow one host frame even under their own caps.
  while (Buffer.byteLength(JSON.stringify(output)) > FRAME_BUDGET) {
    output["truncated"] = true;
    if (rows.length > 0 && Buffer.byteLength(JSON.stringify(rows)) > text.length) {
      rows = rows.slice(0, rows.length >> 1);
      output["rows"] = rows;
    } else {
      text = text.slice(0, text.length >> 1);
      output["text"] = text;
    }
  }
  return output;
}

/** The result of a call that was refused before any code ran. */
export function refused(language: Language | "", reason: string): Json {
  return {
    type: language === "" ? "eval" : language,
    ok: false,
    refused: true,
    timedOut: false,
    truncated: false,
    cell: 0,
    durationMs: 0,
    summary: clip(`Nothing ran: ${reason}`, 600),
    text: "",
    columns: [],
    rows: [],
    paths: [],
  };
}
