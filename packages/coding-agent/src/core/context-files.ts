import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import chalk from "chalk";
import { resolvePath } from "../utils/paths.ts";

// AGENTS.md is the cross-tool default and leads within a directory; the rest are
// per-vendor instruction files merged in when present. Order here is the order
// they are inlined.
const CONTEXT_FILENAMES = [
  "AGENTS.md",
  "AGENTS.MD",
  "CLAUDE.md",
  "CLAUDE.MD",
  "GEMINI.md",
  "CODEX.md",
];
// Editors that keep several rule files instead of one put them in a directory.
const CONTEXT_SUBDIRS = [join(".cursor", "rules"), join(".claude", "rules")];
const CONTEXT_DIR_EXTS = new Set([".md", ".mdc"]);

function readContextFile(filePath: string): { path: string; content: string } | null {
  if (!existsSync(filePath)) {
    return null;
  }
  try {
    if (!statSync(filePath).isFile()) {
      return null;
    }
    return { path: filePath, content: readFileSync(filePath, "utf-8") };
  } catch (error) {
    const message = chalk.yellow(`Warning: Could not read ${filePath}: ${String(error)}`);
    process.stderr.write(`${message}\n`);
    return null;
  }
}

/** The `*.md`/`*.mdc` files of a rules directory, sorted; unreadable means none. */
function readContextDir(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((name) => CONTEXT_DIR_EXTS.has(extname(name).toLowerCase()))
    .toSorted()
    .map((name) => join(dir, name));
}

function loadContextFilesFromDir(dir: string): Array<{ path: string; content: string }> {
  const found: Array<{ path: string; content: string }> = [];
  // A case-insensitive filesystem resolves AGENTS.md and AGENTS.MD to one file;
  // keying on the lowercased path keeps it from being inlined twice.
  const seenNames = new Set<string>();
  const take = (filePath: string): void => {
    const key = filePath.toLowerCase();
    if (seenNames.has(key)) {
      return;
    }
    const file = readContextFile(filePath);
    if (file) {
      seenNames.add(key);
      found.push(file);
    }
  };
  for (const filename of CONTEXT_FILENAMES) {
    take(join(dir, filename));
  }
  for (const subdir of CONTEXT_SUBDIRS) {
    for (const filePath of readContextDir(join(dir, subdir))) {
      take(filePath);
    }
  }
  return found;
}

export function loadProjectContextFiles(options: {
  cwd: string;
  agentDir: string;
}): Array<{ path: string; content: string }> {
  const resolvedCwd = resolvePath(options.cwd);
  const resolvedAgentDir = resolvePath(options.agentDir);

  const contextFiles: Array<{ path: string; content: string }> = [];
  const seenPaths = new Set<string>();
  const seenContent = new Set<string>();

  // A repo mirroring AGENTS.md into CLAUDE.md must not ship the same bytes
  // twice; line endings are folded so the two copies compare equal.
  const accept = (
    files: Array<{ path: string; content: string }>,
  ): Array<{ path: string; content: string }> =>
    files.filter((file) => {
      const key = file.content.replace(/\r\n?/g, "\n").trim();
      if (key === "" || seenPaths.has(file.path) || seenContent.has(key)) {
        return false;
      }
      seenPaths.add(file.path);
      seenContent.add(key);
      return true;
    });

  contextFiles.push(...accept(loadContextFilesFromDir(resolvedAgentDir)));

  const ancestorContextFiles: Array<{ path: string; content: string }> = [];

  let currentDir = resolvedCwd;

  while (true) {
    // Walking cwd upward and unshifting leaves the nearest directory last,
    // so a nearer file wins on read order and on content dedup.
    ancestorContextFiles.unshift(...accept(loadContextFilesFromDir(currentDir)));

    const parentDir = dirname(currentDir);
    if (parentDir === currentDir) break;
    currentDir = parentDir;
  }

  contextFiles.push(...ancestorContextFiles);

  return contextFiles;
}
