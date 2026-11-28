import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

/** One cell as nbformat stores it; only the fields this package reads are typed. */
export interface RawCell extends Record<string, unknown> {
  cell_type: string;
  source: string | string[];
}

export interface Notebook {
  readonly path: string;
  readonly abs: string;
  readonly revision: string;
  readonly document: Record<string, unknown> & { cells: RawCell[] };
  /** The indent the file used, so a write changes only the edited cell. */
  readonly indent: string;
  readonly trailingNewline: boolean;
  /** The language of the notebook's kernel, lower case; empty when it says none. */
  readonly language: string;
  readonly minor: number;
}

/** A refusal before anything is read or written: the reason is told to the model as a result. */
export class Refusal extends Error {}

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

export const revisionOf = (bytes: Uint8Array): string =>
  `sha256:${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}`;

/** A cell's source as one string (nbformat allows a string or a list of lines). */
export const sourceOf = (cell: RawCell): string =>
  Array.isArray(cell.source) ? cell.source.join("") : cell.source;

/** A cell's source as nbformat's list of lines, each keeping its newline. */
export const linesOf = (text: string): string[] => text.split(/(?<=\n)/u).filter((l) => l !== "");

/** The workspace-relative path and real file of a notebook; symlinks are followed before the containment check. */
export function locate(workspace: string, input: unknown, maxBytes: number) {
  if (typeof input !== "string" || input === "" || input.length > 4096 || input.includes("\0"))
    throw new Refusal("path must be a non-empty string");
  if (!input.toLowerCase().endsWith(".ipynb")) throw new Refusal("path must be a .ipynb file");
  const root = realpathSync(workspace);
  let abs: string;
  try {
    abs = realpathSync(resolve(root, input));
  } catch {
    throw new Refusal(`No such file: ${input}`);
  }
  const rel = relative(root, abs);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel))
    throw new Refusal("The notebook must be inside the workspace");
  const stat = statSync(abs);
  if (!stat.isFile()) throw new Refusal(`Not a regular file: ${rel}`);
  if (stat.size > maxBytes)
    throw new Refusal(`${rel} is ${stat.size} bytes; the limit is ${maxBytes} bytes`);
  return { abs, rel: rel.split("\\").join("/") };
}

/** Parses an nbformat 4 notebook; anything else is refused with what is wrong. */
export function open(workspace: string, input: unknown, maxBytes: number): Notebook {
  const { abs, rel } = locate(workspace, input, maxBytes);
  const bytes = readFileSync(abs);
  const text = bytes.toString("utf8");
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    throw new Refusal(`${rel} is not valid JSON`);
  }
  const root = record(document);
  if (!root || root["nbformat"] !== 4 || !Array.isArray(root["cells"]))
    throw new Refusal(`${rel} is not an nbformat 4 notebook`);
  for (const cell of root["cells"] as unknown[]) {
    const c = record(cell);
    const source = c?.["source"];
    if (
      !c ||
      typeof c["cell_type"] !== "string" ||
      !(
        typeof source === "string" ||
        (Array.isArray(source) && source.every((l) => typeof l === "string"))
      )
    )
      throw new Refusal(`${rel} has a cell without a cell_type and source`);
  }
  const metadata = record(root["metadata"]);
  const language =
    record(metadata?.["kernelspec"])?.["language"] ?? record(metadata?.["language_info"])?.["name"];
  const minor = root["nbformat_minor"];
  return {
    path: rel,
    abs,
    revision: revisionOf(bytes),
    document: root as Notebook["document"],
    indent: /^\{\r?\n([ \t]+)"/u.exec(text)?.[1] ?? " ",
    trailingNewline: text.endsWith("\n"),
    language: typeof language === "string" ? language.toLowerCase() : "",
    minor: typeof minor === "number" ? minor : 0,
  };
}

/** The notebook as the file stores it after an edit: the same indent and final newline. */
export const serialize = (nb: Notebook): string =>
  JSON.stringify(nb.document, null, nb.indent) + (nb.trailingNewline ? "\n" : "");
