import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { isDeniedPath } from "./denied-paths.ts";
import { defaultSearchExcludes } from "./workspace-search.ts";

const LIST_MAX_ENTRIES = { min: 10, max: 2000 } as const;
let listMax = 200;
/** Most entries one directory read lists; set once at start. */
export function setListMaxEntries(entries: number): void {
  if (
    !Number.isSafeInteger(entries) ||
    entries < LIST_MAX_ENTRIES.min ||
    entries > LIST_MAX_ENTRIES.max
  )
    throw new RangeError(
      `directory listing must be ${LIST_MAX_ENTRIES.min} to ${LIST_MAX_ENTRIES.max} entries`,
    );
  listMax = entries;
}

export type DirectoryTree = {
  readonly text: string;
  /** Entries named in the text. */
  readonly entries: number;
  readonly truncated: boolean;
};

interface Item {
  readonly name: string;
  readonly kind: "dir" | "file" | "link" | "other";
  readonly size: number;
  readonly modified: number;
}

// A directory read stats every entry it lists, so a huge directory is cut before any are statted.
const READ_LIMIT = 5000;

const sizeText = (bytes: number): string =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(1)} KB`
      : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** A name as one line of text: control characters never reach the model as they are. */
function safeName(name: string): string {
  return name.replace(
    // oxlint-disable-next-line no-control-regex -- matches control characters to escape them
    /[\u0000-\u001f\u007f]/gu,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

async function list(directory: string): Promise<{ items: Item[]; cut: boolean }> {
  const names = (await readdir(directory, { withFileTypes: true })).filter(
    (entry) => !isDeniedPath(join(directory, entry.name)),
  );
  const cut = names.length > READ_LIMIT;
  const items = await Promise.all(
    names.slice(0, READ_LIMIT).map(async (entry): Promise<Item> => {
      const stats = await lstat(join(directory, entry.name)).catch(() => undefined);
      return {
        name: entry.name,
        kind: entry.isSymbolicLink()
          ? "link"
          : entry.isDirectory()
            ? "dir"
            : entry.isFile()
              ? "file"
              : "other",
        size: stats?.size ?? 0,
        modified: stats?.mtimeMs ?? 0,
      };
    }),
  );
  items.sort((a, b) => b.modified - a.modified || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { items, cut };
}

/**
 * The tree of `directory` two levels deep: each level most recently changed first, files with their
 * size, folders with their entry count. Links are named, never followed. Cut at the listing limit.
 */
export async function directoryTree(
  directory: string,
  label: string,
  excluded: readonly string[] = defaultSearchExcludes(),
): Promise<DirectoryTree> {
  const lines: string[] = [];
  const top = await list(directory);
  let budget = listMax;
  let shown = 0;
  let omitted = top.cut ? 1 : 0;
  const perFolder = Math.max(5, Math.floor(listMax / 4));
  for (const item of top.items) {
    if (budget === 0) {
      omitted += 1;
      continue;
    }
    budget -= 1;
    shown += 1;
    const name = safeName(item.name);
    if (item.kind === "link") lines.push(`  ${name}  (link, not followed)`);
    else if (item.kind === "other") lines.push(`  ${name}  (not a file or folder)`);
    else if (item.kind === "file") lines.push(`  ${name}  ${sizeText(item.size)}`);
    else if (excluded.includes(item.name)) lines.push(`  ${name}/  (not expanded)`);
    else {
      let children: Awaited<ReturnType<typeof list>> | undefined;
      try {
        children = await list(join(directory, item.name));
      } catch {
        lines.push(`  ${name}/  (cannot be read)`);
        continue;
      }
      lines.push(
        `  ${name}/  ${children.items.length}${children.cut ? "+" : ""} ${children.items.length === 1 && !children.cut ? "entry" : "entries"}`,
      );
      const room = Math.min(perFolder, budget);
      for (const child of children.items.slice(0, room)) {
        const childName = safeName(child.name);
        lines.push(
          child.kind === "dir"
            ? `    ${childName}/`
            : child.kind === "file"
              ? `    ${childName}  ${sizeText(child.size)}`
              : `    ${childName}  (${child.kind === "link" ? "link" : "other"})`,
        );
      }
      budget -= Math.min(room, children.items.length);
      shown += Math.min(room, children.items.length);
      omitted += Math.max(0, children.items.length - room) + (children.cut ? 1 : 0);
    }
  }
  const head = `${label}/  ${top.items.length}${top.cut ? "+" : ""} entries, most recent first`;
  const tail =
    omitted > 0
      ? [
          `… ${omitted > 1 ? `${omitted} more entries` : "more entries"} not shown (listing limit ${listMax})`,
        ]
      : [];
  return {
    text: [head, ...lines, ...tail].join("\n"),
    entries: shown,
    truncated: omitted > 0,
  };
}
