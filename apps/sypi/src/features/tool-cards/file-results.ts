import type { SearchConfig } from "../../config/domains/search.ts";

type Json = Record<string, unknown>;

/** The runtime's JSON result of a file tool when it is one of `operations`; `undefined` for any other output. */
function resultOf(output: string, ...operations: string[]): Json | undefined {
  if (!output.includes('"operation"')) return undefined;
  try {
    const value: unknown = JSON.parse(output);
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    const record = value as Json;
    return operations.includes(String(record["operation"])) ? record : undefined;
  } catch {
    return undefined;
  }
}

/** The caution an edit or write result carries beside its outcome. */
export function noticeOf(output: string): string | undefined {
  const notice = resultOf(output, "edit", "write")?.["notice"];
  return typeof notice === "string" && notice.trim() !== "" ? notice : undefined;
}

export interface GlobMatches {
  readonly lines: readonly string[];
  readonly truncated: boolean;
  readonly timedOut: boolean;
}

/** The paths a glob matched, one line each. */
export function globMatches(output: string): GlobMatches | undefined {
  const result = resultOf(output, "glob");
  const paths = result?.["paths"];
  if (result === undefined || !Array.isArray(paths)) return undefined;
  return {
    lines: paths.filter((path): path is string => typeof path === "string"),
    truncated: result["truncated"] === true,
    timedOut: result["timedOut"] === true,
  };
}

export interface PdfListing {
  readonly lines: readonly string[];
  /** One line saying which pages were read and how many page images came with them. */
  readonly summary: string;
}

/** A PDF read: its text lines and a summary line; the page images' bytes are not shown here. */
export function pdfListing(output: string): PdfListing | undefined {
  const result = resultOf(output, "read-pdf");
  const text = result?.["text"];
  if (result === undefined || typeof text !== "string") return undefined;
  const shown = Array.isArray(result["shown"]) ? result["shown"] : [];
  const images = Array.isArray(result["images"]) ? result["images"].length : 0;
  const note = typeof result["imageNote"] === "string" ? `; ${result["imageNote"]}` : "";
  return {
    lines: text.split("\n"),
    summary: `PDF, ${String(result["pages"])} pages; read ${shown.length}${images > 0 ? `, ${images} page ${images === 1 ? "image" : "images"} attached` : ""}${note}`,
  };
}

export interface FolderListing {
  readonly lines: readonly string[];
  readonly entries: number;
  readonly truncated: boolean;
}

/** A folder read: the tree the runtime drew, its entry count, and whether it was cut. */
export function folderListing(output: string): FolderListing | undefined {
  const result = resultOf(output, "read-directory");
  const text = result?.["text"];
  if (result === undefined || typeof text !== "string") return undefined;
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return {
    lines,
    entries: typeof result["entries"] === "number" ? result["entries"] : lines.length,
    truncated: result["truncated"] === true,
  };
}

/** One line above a picture the read tool returned: its path, type and size. */
export function imageCaption(output: string, t: SearchConfig): string | undefined {
  const result = resultOf(output, "read-image");
  if (result === undefined) return undefined;
  const field = (key: string): string => {
    const value = result[key];
    return typeof value === "string" || typeof value === "number" ? String(value) : "";
  };
  return t.imageLabel
    .replace("{path}", field("path"))
    .replace("{type}", field("mimeType"))
    .replace("{size}", field("bytes"));
}
