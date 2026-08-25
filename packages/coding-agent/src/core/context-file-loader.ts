import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import chalk from "chalk";
import { resolvePath } from "../utils/paths.ts";
import {
  CONTEXT_DIR_EXTS,
  CONTEXT_FILENAMES,
  CONTEXT_SUBDIRS,
  type ContextFile,
} from "./context-files.ts";

function readContextFile(filePath: string): ContextFile | null {
  if (!existsSync(filePath)) {
    return null;
  }
  try {
    if (!statSync(filePath).isFile()) {
      return null;
    }
    return { path: filePath, content: readFileSync(filePath, "utf-8") };
  } catch (error) {
    const message = chalk.bold(`Warning: Could not read ${filePath}: ${String(error)}`);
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

function loadContextFilesFromDir(dir: string): ContextFile[] {
  const found: ContextFile[] = [];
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

export function loadProjectContextFiles(options: { cwd: string; agentDir: string }): ContextFile[] {
  const resolvedCwd = resolvePath(options.cwd);
  const resolvedAgentDir = resolvePath(options.agentDir);

  const contextFiles: ContextFile[] = [];
  const seenPaths = new Set<string>();
  const seenContent = new Set<string>();

  // A repo mirroring AGENTS.md into CLAUDE.md must not ship the same bytes
  // twice; line endings are folded so the two copies compare equal.
  const accept = (files: ContextFile[]): ContextFile[] =>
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

  const ancestorContextFiles: ContextFile[] = [];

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
