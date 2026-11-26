import { existsSync, realpathSync } from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import type { Format } from "./render.ts";

export interface ExportRequest {
  readonly format: Format;
  /** Absolute, inside the workspace, not yet existing. */
  readonly path: string;
}

const DEFAULT_DIRECTORY = "sypi-exports";

/** `[path] [--format html|md]`: the format may also come from the path's extension; html is the default. */
export function parseRequest(
  input: string,
  workspace: string,
  now: Date,
  sessionId: string,
): ExportRequest {
  const words = input.split(/\s+/u).filter((word) => word !== "");
  let format: Format | undefined;
  let path: string | undefined;
  for (let i = 0; i < words.length; i++) {
    const word = words[i] ?? "";
    const value =
      word === "--format" ? words[++i] : word.startsWith("--format=") ? word.slice(9) : undefined;
    if (word === "--format" || word.startsWith("--format=")) {
      if (value !== "html" && value !== "md") throw new Error("--format must be html or md");
      format = value;
    } else if (word.startsWith("--")) throw new Error(`Unknown option ${word}`);
    else if (path !== undefined)
      throw new Error("Use /export [path] [--format html|md]; quote-free paths only");
    else path = word;
  }
  const extension = path === undefined ? "" : extname(path).toLowerCase();
  const inferred: Format | undefined =
    extension === ".md" ? "md" : extension === ".html" || extension === ".htm" ? "html" : undefined;
  if (format !== undefined && inferred !== undefined && format !== inferred)
    throw new Error(`The path ends in ${extension} but --format is ${format}`);
  const chosen = format ?? inferred ?? "html";
  const stamp = now.toISOString().replaceAll(/[-:]/gu, "").slice(0, 15);
  const file =
    path ?? join(DEFAULT_DIRECTORY, `session-${stamp}-${sessionId.slice(0, 8)}.${chosen}`);
  const withExtension = extension === "" && path !== undefined ? `${file}.${chosen}` : file;
  return { format: chosen, path: confine(withExtension, workspace) };
}

/** `file` resolved against the workspace; refuses anything outside it (also through symlinks) or already present. */
export function confine(file: string, workspace: string): string {
  const root = realpathSync(workspace);
  const target = resolve(root, file);
  const inside = (candidate: string): boolean => {
    const path = relative(root, candidate);
    return path !== "" && !path.startsWith("..") && !isAbsolute(path);
  };
  if (!inside(target)) throw new Error("The export must stay inside the workspace");
  let existing = dirname(target);
  while (!existsSync(existing)) existing = dirname(existing);
  if (!inside(join(realpathSync(existing), "x")))
    throw new Error("The export must stay inside the workspace");
  if (existsSync(target))
    throw new Error(`${relative(root, target)} already exists; pick another name`);
  return target;
}
