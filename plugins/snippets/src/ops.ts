import { createHash } from "node:crypto";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { Sort } from "./config.ts";
import { SnippetError, type Host } from "./host.ts";
import { parseFile, refOf, serialize, StoreError, type Snippet, type Store } from "./store.ts";

export interface Filter {
  readonly query?: string;
  readonly tag?: string;
  readonly folder?: string;
}

const byRef = (a: Snippet, b: Snippet) => refOf(a).localeCompare(refOf(b));

/** Snippets whose ref, tags, description or text hold every word of the query, in the given order. */
export function matching(all: readonly Snippet[], filter: Filter, sort: Sort): Snippet[] {
  const words = (filter.query ?? "").toLowerCase().split(/\s+/u).filter(Boolean);
  const folder = (filter.folder ?? "").toLowerCase();
  const kept = all.filter((snippet) => {
    if (filter.tag && !snippet.tags.some((tag) => tag.toLowerCase() === filter.tag?.toLowerCase()))
      return false;
    const where = snippet.folder.toLowerCase();
    if (folder !== "" && where !== folder && !where.startsWith(`${folder}/`)) return false;
    const haystack = [refOf(snippet), ...snippet.tags, snippet.description, snippet.body]
      .join("\n")
      .toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
  return kept.toSorted((a, b) =>
    sort === "recent"
      ? b.updated - a.updated || byRef(a, b)
      : sort === "name"
        ? a.name.localeCompare(b.name) || byRef(a, b)
        : byRef(a, b),
  );
}

/** The snippet a person or the model means: the exact ref, a unique name, else a unique partial match. */
export function resolveRef(all: readonly Snippet[], given: string): Snippet {
  const wanted = given.trim().toLowerCase();
  if (wanted === "") throw new SnippetError("Name a snippet.");
  const tiers = [
    (snippet: Snippet) => refOf(snippet).toLowerCase() === wanted,
    (snippet: Snippet) => snippet.name.toLowerCase() === wanted,
    (snippet: Snippet) => refOf(snippet).toLowerCase().includes(wanted),
  ];
  for (const same of tiers) {
    const found = all.filter(same);
    if (found.length === 1) return found[0] as Snippet;
    if (found.length > 1)
      throw new SnippetError(
        `“${given}” matches ${found
          .slice(0, 6)
          .map(refOf)
          .join(", ")}${found.length > 6 ? ", …" : ""}; use the full name with its folder.`,
      );
  }
  throw new SnippetError(`No snippet “${given}”. Use snippets.list to see what exists.`);
}

/** The library as one markdown file: each snippet headed with its own name and folder. */
export const bundle = (snippets: readonly Snippet[]): string =>
  snippets.map((snippet) => serialize(snippet, true)).join("");

const MAX_FILE = 256 * 1024;
const MAX_FILES = 100;

/** A workspace path that really lies inside the workspace; the error says why not. */
function inside(workspace: string, path: string): string {
  const full = resolve(workspace, path);
  let real: string;
  try {
    real = realpathSync(full);
  } catch {
    throw new SnippetError(`Nothing at ${path} in the workspace.`);
  }
  const rel = relative(realpathSync(workspace), real);
  if (rel.startsWith("..") || isAbsolute(rel))
    throw new SnippetError("Only files inside the workspace can be imported.");
  return real;
}

/** Imports a markdown file, or the .md files directly inside a folder, of the workspace. */
export function importFrom(
  store: Store,
  workspace: string,
  path: string,
  overwrite: boolean,
  fallbackFolder: string,
): { names: string[]; notes: string[] } {
  const real = inside(workspace, path);
  const files = statSync(real).isDirectory()
    ? readdirSync(real, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
        .map((entry) => join(real, entry.name))
        .slice(0, MAX_FILES)
    : [real];
  if (files.length === 0) throw new SnippetError(`No .md files in ${path}.`);
  const names: string[] = [];
  const notes: string[] = [];
  for (const file of files) {
    const label = relative(realpathSync(workspace), file);
    if (!file.endsWith(".md")) throw new SnippetError("Only .md files can be imported.");
    if (statSync(file).size > MAX_FILE) {
      notes.push(`${label}: larger than 256 KB, skipped.`);
      continue;
    }
    const drafts = parseFile(readFileSync(file, "utf8"), file.split("/").at(-1) ?? "");
    for (const draft of drafts) {
      const placed = { ...draft, folder: draft.folder || fallbackFolder };
      try {
        const old = overwrite ? store.find(refOf(placed)) : undefined;
        store.save(placed, old && refOf(old));
        names.push(refOf(placed));
      } catch (error) {
        if (!(error instanceof StoreError)) throw error;
        notes.push(`${label}: ${refOf(placed) || "(unnamed)"}: ${error.message}`);
      }
    }
  }
  return { names, notes };
}

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const WRITE_LIMIT = 24 * 1024;

/** Writes the snippets as one markdown bundle into the workspace; the person approves the diff first. */
export async function exportTo(
  host: Host,
  occurrenceId: string,
  workspace: string,
  path: string,
  snippets: readonly Snippet[],
): Promise<string> {
  if (snippets.length === 0) throw new SnippetError("No snippets to export.");
  if (!/\.md$/iu.test(path) || path.includes("..") || path.includes("\0") || path.startsWith("/"))
    throw new SnippetError("Export to a relative .md path inside the workspace.");
  const text = bundle(snippets);
  if (Buffer.byteLength(text) > WRITE_LIMIT)
    throw new SnippetError(
      `${snippets.length} snippets are ${Math.ceil(Buffer.byteLength(text) / 1024)} KB; one export holds at most 24 KB. Narrow it with a folder or tag.`,
    );
  const full = resolve(workspace, path);
  let before: string | undefined;
  try {
    before = readFileSync(full, "utf8");
  } catch {
    before = undefined;
  }
  const result = await host.effect(
    occurrenceId,
    {
      kind: "workspace.write",
      path: full,
      expectedDigest: before === undefined ? null : digest(before),
      newText: text,
    },
    120_000,
  );
  if (result.status !== "completed")
    throw new SnippetError(
      `Export ${result.status}${result.reason ? ` (${result.reason})` : ""}; nothing was written.`,
    );
  return `Exported ${snippets.length} snippet${snippets.length === 1 ? "" : "s"} to ${path}.`;
}
