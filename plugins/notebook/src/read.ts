import { createHash } from "node:crypto";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import type { PluginHostJson } from "sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { Refusal, sourceOf, type Notebook, type RawCell } from "./notebook.ts";

type Json = { [key: string]: PluginHostJson };

/** One host frame is 64 KiB; leave room for the envelope. */
const FRAME_BUDGET = 56000;
/** The most outputs listed for one cell. */
const MAX_OUTPUTS = 12;
const PICTURES: Readonly<Record<string, string>> = { "image/png": "png", "image/jpeg": "jpg" };
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, "gu");

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const joined = (value: unknown): string =>
  Array.isArray(value) ? value.join("") : typeof value === "string" ? value : "";
const clip = (value: string, limit: number) =>
  value.length > limit ? `${value.slice(0, Math.max(0, limit - 1))}…` : value;

export interface Picture {
  readonly ext: string;
  readonly bytes: Buffer;
}

/** The text and pictures of one nbformat output. */
interface Shown {
  readonly kind: "stream" | "result" | "display" | "error";
  readonly text: string;
  readonly pictures: readonly Picture[];
}

function shownOf(output: unknown): Shown | undefined {
  const o = record(output);
  if (!o) return undefined;
  switch (o["output_type"]) {
    case "stream":
      return { kind: "stream", text: joined(o["text"]), pictures: [] };
    case "error": {
      const tail = (Array.isArray(o["traceback"]) ? o["traceback"] : [])
        .slice(-6)
        .join("\n")
        .replace(ANSI, "")
        .trim();
      const head = `${joined(o["ename"]) || "Error"}: ${joined(o["evalue"])}`;
      // The traceback usually ends with the error itself; say it once.
      return {
        kind: "error",
        text: tail.includes(head) ? tail : `${head}\n${tail}`.trim(),
        pictures: [],
      };
    }
    case "execute_result":
    case "display_data": {
      const data = record(o["data"]) ?? {};
      const pictures: Picture[] = [];
      for (const [mime, ext] of Object.entries(PICTURES)) {
        const body = joined(data[mime]).replace(/\s+/gu, "");
        if (body !== "") pictures.push({ ext, bytes: Buffer.from(body, "base64") });
      }
      const text =
        joined(data["text/plain"]) ||
        joined(data["text/markdown"]) ||
        (data["application/json"] === undefined ? "" : JSON.stringify(data["application/json"])) ||
        (pictures.length > 0
          ? ""
          : `[${Object.keys(data).join(", ") || "empty"} output; no text form]`);
      return { kind: o["output_type"] === "display_data" ? "display" : "result", text, pictures };
    }
    default:
      return undefined;
  }
}

/** Saves a picture under the workspace (named by its content, so a second read adds nothing) and returns its path. */
export function savePicture(
  workspace: string,
  config: Configuration,
  stem: string,
  picture: Picture,
): string {
  const root = realpathSync(workspace);
  const directory = join(root, ...config.outputDirectory.split("/"));
  mkdirSync(directory, { recursive: true });
  // A link inside the workspace must not send the picture somewhere else.
  const inside = relative(root, realpathSync(directory));
  if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside))
    throw new Refusal("the picture folder resolves outside the workspace");
  const hash = createHash("sha256").update(picture.bytes).digest("hex").slice(0, 8);
  const file = join(directory, `${stem}-${hash}.${picture.ext}`);
  // "wx": an identical earlier picture is left as it is.
  try {
    writeFileSync(file, picture.bytes, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  return relative(root, file).split(sep).join("/");
}

const typeOf = (cell: RawCell) =>
  cell.cell_type === "code" || cell.cell_type === "markdown" ? cell.cell_type : "raw";

/** Window of cells a read returns: from `start`, `limit` of them (bounded by the settings). */
export interface Window {
  readonly start: number;
  readonly limit: number;
}

/**
 * The read result: each cell with its type, source and a summary of its outputs, pictures saved
 * and listed in `paths`. Cut to fit one host frame; the summary says where to continue.
 */
export function readResult(
  workspace: string,
  nb: Notebook,
  window: Window,
  config: Configuration,
): Json {
  const all = nb.document.cells;
  const end = Math.min(all.length, window.start + Math.min(window.limit, config.maxCells));
  const paths: string[] = [];
  const cellPaths: string[][] = [];
  const notes: string[] = [];
  const cells: Json[] = [];
  const stem =
    nb.path
      .replace(/\.ipynb$/iu, "")
      .split("/")
      .at(-1) ?? "notebook";
  for (let index = window.start; index < end; index++) {
    const raw = all[index];
    if (!raw) break;
    const kind = typeOf(raw);
    const source = sourceOf(raw);
    const cell: Json = {
      index,
      kind,
      language: kind === "code" ? nb.language : kind === "markdown" ? "markdown" : "",
      source: clip(source, config.maxSourceChars),
      sourceTruncated: source.length > config.maxSourceChars,
      outputs: [],
      images: 0,
    };
    if (typeof raw["id"] === "string") cell["id"] = raw["id"];
    if (typeof raw["execution_count"] === "number") cell["executionCount"] = raw["execution_count"];
    const outputs: Json[] = [];
    let images = 0;
    const saved: string[] = [];
    const list =
      kind === "code" && config.includeOutputs && Array.isArray(raw["outputs"])
        ? raw["outputs"]
        : [];
    for (const [at, output] of list.entries()) {
      const shown = shownOf(output);
      if (!shown) continue;
      if (outputs.length < MAX_OUTPUTS && shown.text.trim() !== "")
        outputs.push({
          kind: shown.kind,
          text: clip(shown.text.replace(/\n+$/u, ""), config.maxOutputChars),
        });
      for (const [p, picture] of shown.pictures.entries()) {
        images++;
        if (paths.length >= config.maxImages)
          notes.push(`picture of cell ${index} skipped (only ${config.maxImages} are saved)`);
        else if (picture.bytes.length > config.maxImageBytes)
          notes.push(
            `picture of cell ${index} skipped (${picture.bytes.length} bytes is over ${config.maxImageBytes})`,
          );
        else {
          const path = savePicture(workspace, config, `${stem}-c${index}-o${at}${p}`, picture);
          paths.push(path);
          saved.push(path);
        }
      }
    }
    cell["outputs"] = outputs;
    cell["images"] = images;
    cells.push(cell);
    cellPaths.push(saved);
  }
  const output: Json = {
    type: "notebook",
    ok: true,
    refused: false,
    path: nb.path,
    revision: nb.revision,
    language: nb.language,
    nbformat: `4.${nb.minor}`,
    count: all.length,
    start: window.start,
    truncated: false,
    summary: "",
    cells,
    paths,
  };
  // Long notebooks can outgrow one host frame even under their own caps: drop cells from the end.
  let shown = cells.length;
  while (shown > 1 && Buffer.byteLength(JSON.stringify(output)) > FRAME_BUDGET) {
    cells.pop();
    cellPaths.pop();
    shown--;
  }
  output["paths"] = cellPaths.flat();
  const last = window.start + shown;
  output["truncated"] = last < all.length;
  if (cells.length > 0 && last < all.length)
    notes.unshift(
      `Showing cells ${window.start}-${last - 1} of ${all.length}; read again with start ${last} for the rest`,
    );
  else if (cells.length === 0)
    notes.unshift(`No cells from ${window.start}; the notebook has ${all.length}`);
  output["summary"] =
    `${nb.path}: ${all.length} ${all.length === 1 ? "cell" : "cells"}${nb.language === "" ? "" : `, ${nb.language} kernel`}. ` +
    `${notes.join(". ")}${notes.length > 0 ? "." : ""} Revision ${nb.revision}.`.trim();
  return output;
}
