import { closeSync, constants, fstatSync, openSync, readdirSync, readSync } from "node:fs";
import { join } from "node:path";
import { MAX_FILE_BYTES, parseDefinition, type ToolDefinition } from "./schema.ts";

export const MAX_TOOLS = 32;
/** Files looked at per directory; the rest are one summary error. Two directories stay under custom.list's 128 errors. */
export const MAX_ENTRIES = 48;
/** The limits `custom.list` declares for its output; a longer value would fail the whole call at the host. */
export const MAX_SHADOWED = 32;
const MAX_TEXT = 300;
export type Source = "workspace" | "home";
export interface FoundTool extends ToolDefinition {
  readonly source: Source;
  readonly file: string;
}
export interface Discovery {
  readonly tools: readonly FoundTool[];
  /** A file that could not be used, with why; the rest still load. */
  readonly errors: readonly { file: string; error: string }[];
  /** Workspace tools hidden by a home tool of the same name (the trusted one wins). */
  readonly shadowed: readonly { name: string; file: string }[];
}

interface Found {
  tools: FoundTool[];
  errors: { file: string; error: string }[];
  shadowed: { name: string; file: string }[];
}

/** One regular file, opened without following a link and read through the same descriptor that was checked. */
function readSmallFile(file: string): string {
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    throw new Error("not a regular file (links are not followed) or unreadable");
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error("not a regular file");
    if (stat.size > MAX_FILE_BYTES) throw new Error(`larger than ${MAX_FILE_BYTES} bytes`);
    // The file may grow after fstat; never read past the limit.
    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
    let length = 0;
    for (let n = 1; n > 0 && length < buffer.length; length += n)
      n = readSync(fd, buffer, length, buffer.length - length, null);
    if (length > MAX_FILE_BYTES) throw new Error(`larger than ${MAX_FILE_BYTES} bytes`);
    return buffer.toString("utf8", 0, length);
  } finally {
    closeSync(fd);
  }
}

/** Reads every `*.tool.json` of one directory; a missing directory holds none. */
function scan(directory: string, source: Source, into: Found) {
  let names: string[];
  try {
    names = readdirSync(directory)
      .filter((entry) => entry.endsWith(".tool.json"))
      .toSorted();
  } catch {
    return;
  }
  const prefix = `${source === "home" ? "~/.sypi" : ".sypi"}/tools/`;
  if (names.length > MAX_ENTRIES) {
    into.errors.push({
      file: `${prefix}*.tool.json`,
      error: `${names.length} files; only the first ${MAX_ENTRIES} are read`,
    });
    names.length = MAX_ENTRIES;
  }
  for (const entry of names) {
    const label = `${prefix}${entry}`;
    const refuse = (error: string) =>
      into.errors.push({ file: label, error: error.slice(0, MAX_TEXT) });
    try {
      let json: unknown;
      const text = readSmallFile(join(directory, entry));
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error("not valid JSON");
      }
      const tool = parseDefinition(json);
      const same = into.tools.find((known) => known.name === tool.name);
      if (same?.source === "home" && source === "workspace") {
        if (into.shadowed.length < MAX_SHADOWED)
          into.shadowed.push({ name: tool.name, file: label });
      } else if (same) {
        throw new Error(`name ${tool.name} is already defined by ${same.file}`);
      } else if (into.tools.length >= MAX_TOOLS) {
        throw new Error(`more than ${MAX_TOOLS} tools; this one is ignored`);
      } else {
        into.tools.push({ ...tool, source, file: label });
      }
    } catch (error) {
      refuse(error instanceof Error ? error.message : "unreadable");
    }
  }
}

/** The tools of the home directory, then of the workspace; home wins a name clash, because a repository must not hide a tool you wrote, and the hidden workspace tool is reported. */
export function discoverTools(workspace: string, home: string): Discovery {
  const found: Found = { tools: [], errors: [], shadowed: [] };
  if (home) scan(join(home, ".sypi", "tools"), "home", found);
  scan(join(workspace, ".sypi", "tools"), "workspace", found);
  return found;
}
