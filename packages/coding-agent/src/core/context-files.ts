import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import chalk from "chalk";
import { Type } from "typebox";
import { Check } from "typebox/value";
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

export interface ContextFile {
  readonly path: string;
  readonly content: string;
}

export const CONTEXT_INSTRUCTION_ENTRY_TYPE = "sypi.context-instructions";
export const CONTEXT_INSTRUCTION_DETAILS_VERSION = 1;

export type ContextInstructionChange =
  | {
      readonly action: "remove";
      readonly path: string;
      readonly baseline: boolean;
    }
  | {
      readonly action: "set" | "replace";
      readonly path: string;
      readonly content: string;
      readonly digest: string;
      readonly trimmedDigest: string;
      readonly version: string;
      readonly baseline: boolean;
    };

export type PersistedContextInstructionChange =
  | Extract<ContextInstructionChange, { readonly action: "remove" }>
  | Omit<Extract<ContextInstructionChange, { readonly action: "set" | "replace" }>, "content">;

interface ContextInstructionState {
  readonly path: string;
  readonly scopeDirectory: string;
  readonly version: string;
  readonly digest: string;
  readonly trimmedDigest: string;
  readonly active: boolean;
  readonly baseline: boolean;
}

export type ContextInstructionFileProbe =
  | { readonly kind: "file"; readonly realPath: string; readonly version: string }
  | { readonly kind: "absent" }
  | { readonly kind: "unavailable" };

export type ContextInstructionDirectoryProbe =
  | { readonly kind: "directory"; readonly realPath: string; readonly names: readonly string[] }
  | { readonly kind: "absent" }
  | { readonly kind: "unavailable" };

export type ContextInstructionRead =
  | { readonly kind: "content"; readonly content: string }
  | { readonly kind: "unavailable" };

export interface ContextInstructionIo {
  readonly realPath: (path: string) => string | undefined;
  readonly probeFile: (path: string) => ContextInstructionFileProbe;
  readonly readFile: (path: string) => ContextInstructionRead;
  readonly readDirectory: (path: string) => ContextInstructionDirectoryProbe;
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

function missingPath(error: unknown): boolean {
  const code = errorCode(error);
  return code === "ENOENT" || code === "ENOTDIR";
}

const localContextInstructionIo: ContextInstructionIo = {
  realPath(path) {
    try {
      return realpathSync(path);
    } catch {
      return undefined;
    }
  },
  probeFile(path) {
    let realPath: string;
    try {
      realPath = realpathSync(path);
    } catch (error: unknown) {
      return missingPath(error) ? { kind: "absent" } : { kind: "unavailable" };
    }
    try {
      const stat = statSync(realPath, { bigint: true });
      if (!stat.isFile()) return { kind: "absent" };
      return {
        kind: "file",
        realPath,
        version: `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`,
      };
    } catch (error: unknown) {
      return missingPath(error) ? { kind: "absent" } : { kind: "unavailable" };
    }
  },
  readFile(path) {
    try {
      return { kind: "content", content: readFileSync(path, "utf8") };
    } catch {
      return { kind: "unavailable" };
    }
  },
  readDirectory(path) {
    let realPath: string;
    try {
      realPath = realpathSync(path);
    } catch (error: unknown) {
      return missingPath(error) ? { kind: "absent" } : { kind: "unavailable" };
    }
    try {
      const stat = statSync(realPath);
      if (!stat.isDirectory()) return { kind: "absent" };
      return { kind: "directory", realPath, names: readdirSync(realPath) };
    } catch (error: unknown) {
      return missingPath(error) ? { kind: "absent" } : { kind: "unavailable" };
    }
  },
};

function contentDigest(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

function trimmedContentDigest(content: string): string {
  return contentDigest(content.replace(/\r\n?/g, "\n").trim());
}

function pathWithin(root: string, path: string): boolean {
  const child = relative(root, path);
  return child === "" || (!child.startsWith(`..${sep}`) && child !== ".." && !isAbsolute(child));
}

function scopeDirectory(path: string): string {
  for (const subdir of CONTEXT_SUBDIRS) {
    const marker = `${sep}${subdir}${sep}`;
    const index = path.lastIndexOf(marker);
    if (index !== -1) return path.slice(0, index);
  }
  return dirname(path);
}

function directoriesBetween(root: string, path: string): string[] {
  const targetDirectory = dirname(path);
  const child = relative(root, targetDirectory);
  if (child.startsWith(`..${sep}`) || child === ".." || isAbsolute(child)) return [];
  const directories = [root];
  if (child === "") return directories;
  let current = root;
  for (const part of child.split(sep)) {
    current = join(current, part);
    directories.push(current);
  }
  return directories;
}

const persistedSetSchema = Type.Object({
  action: Type.Union([Type.Literal("set"), Type.Literal("replace")]),
  path: Type.String(),
  digest: Type.String(),
  trimmedDigest: Type.String(),
  version: Type.String(),
  baseline: Type.Boolean(),
});
const persistedRemoveSchema = Type.Object({
  action: Type.Literal("remove"),
  path: Type.String(),
  baseline: Type.Boolean(),
});
const contextInstructionDetailsSchema = Type.Object({
  version: Type.Literal(CONTEXT_INSTRUCTION_DETAILS_VERSION),
  changes: Type.Array(Type.Union([persistedSetSchema, persistedRemoveSchema])),
});

export interface ContextInstructionDetails {
  readonly version: typeof CONTEXT_INSTRUCTION_DETAILS_VERSION;
  readonly changes: readonly PersistedContextInstructionChange[];
}

export function parseContextInstructionDetails(
  value: unknown,
): ContextInstructionDetails | undefined {
  return Check(contextInstructionDetailsSchema, value) ? value : undefined;
}

export function contextInstructionDetails(
  changes: readonly ContextInstructionChange[],
): ContextInstructionDetails {
  return {
    version: CONTEXT_INSTRUCTION_DETAILS_VERSION,
    changes: changes.map((change) => {
      if (change.action === "remove") return change;
      const { content: _content, ...persisted } = change;
      return persisted;
    }),
  };
}

function displayPath(path: string, cwd: string): string {
  const child = relative(cwd, path);
  return child !== "" && !child.startsWith(`..${sep}`) && child !== ".." && !isAbsolute(child)
    ? child
    : path;
}

export function renderContextInstructionChanges(
  changes: readonly ContextInstructionChange[],
  cwd: string,
): string {
  const lines = [
    "<context-file-changes>",
    "Apply these trusted instruction changes to subsequent work.",
  ];
  for (const change of changes) {
    const path = JSON.stringify(displayPath(change.path, cwd));
    if (change.action === "remove") {
      lines.push(`<instruction action="remove" path=${path} />`);
      continue;
    }
    lines.push(
      `<instruction action="${change.action}" path=${path}>`,
      change.content,
      "</instruction>",
    );
  }
  lines.push("</context-file-changes>");
  return lines.join("\n");
}

export interface ContextInstructionReconcilerOptions {
  readonly cwd: string;
  readonly baseline: readonly ContextFile[];
  readonly restored?: readonly PersistedContextInstructionChange[];
  readonly io?: ContextInstructionIo;
}

/** Session-local metadata cache and touched-scope instruction reconciler. */
export class ContextInstructionReconciler {
  readonly #cwd: string;
  readonly #trustedRoot: string | undefined;
  readonly #io: ContextInstructionIo;
  readonly #states = new Map<string, ContextInstructionState>();
  readonly #initialChanges: ContextInstructionChange[];

  constructor(options: ContextInstructionReconcilerOptions) {
    this.#cwd = resolve(options.cwd);
    this.#io = options.io ?? localContextInstructionIo;
    this.#trustedRoot = this.#io.realPath(this.#cwd);
    const restoredByPath = new Map<string, PersistedContextInstructionChange>();
    for (const change of options.restored ?? []) {
      restoredByPath.set(change.path, change);
      this.#restore(change);
    }
    this.#initialChanges = this.#initialBaselineChanges(options.baseline, restoredByPath);
    this.#reconcileBaseline(options.baseline, false);
  }

  takeInitialChanges(): ContextInstructionChange[] {
    return this.#initialChanges.splice(0);
  }

  reconcileBaseline(files: readonly ContextFile[]): ContextInstructionChange[] {
    return this.#reconcileBaseline(files, true);
  }

  reconcileTouched(
    touchedPaths: readonly string[],
    projectTrusted: boolean,
  ): ContextInstructionChange[] {
    if (!projectTrusted || this.#trustedRoot === undefined) return [];
    const directories = new Set<string>();
    for (const path of touchedPaths) {
      const absolutePath = isAbsolute(path) ? resolve(path) : resolve(this.#cwd, path);
      if (!pathWithin(this.#cwd, absolutePath) || absolutePath === this.#cwd) continue;
      for (const directory of directoriesBetween(this.#cwd, absolutePath)) {
        directories.add(directory);
      }
    }
    const changes: ContextInstructionChange[] = [];
    for (const directory of directories) changes.push(...this.#reconcileDirectory(directory));
    return changes;
  }

  #restore(change: PersistedContextInstructionChange): void {
    if (change.action === "remove") {
      this.#states.delete(change.path);
      return;
    }
    this.#states.set(change.path, {
      path: change.path,
      scopeDirectory: scopeDirectory(change.path),
      version: change.version,
      digest: change.digest,
      trimmedDigest: change.trimmedDigest,
      active: true,
      baseline: change.baseline,
    });
  }

  #initialBaselineChanges(
    files: readonly ContextFile[],
    restored: ReadonlyMap<string, PersistedContextInstructionChange>,
  ): ContextInstructionChange[] {
    const filesByPath = new Map(files.map((file) => [file.path, file]));
    const changes: ContextInstructionChange[] = [];
    for (const previous of restored.values()) {
      const file = filesByPath.get(previous.path);
      if (file === undefined) {
        if (previous.baseline && previous.action !== "remove") {
          changes.push({ action: "remove", path: previous.path, baseline: true });
        }
        continue;
      }
      const digest = contentDigest(file.content);
      if (previous.action !== "remove" && previous.digest === digest) continue;
      const trimmedDigest = trimmedContentDigest(file.content);
      const probe = this.#io.probeFile(file.path);
      const version = probe.kind === "file" ? probe.version : `sha256:${digest}`;
      changes.push({
        action: previous.action === "remove" ? "set" : "replace",
        path: file.path,
        content: file.content,
        digest,
        trimmedDigest,
        version,
        baseline: true,
      });
    }
    return changes;
  }

  #reconcileBaseline(files: readonly ContextFile[], emit: boolean): ContextInstructionChange[] {
    const changes: ContextInstructionChange[] = [];
    const paths = new Set(files.map((file) => file.path));
    for (const state of this.#states.values()) {
      if (!state.baseline || paths.has(state.path)) continue;
      if (emit && state.active) {
        changes.push({ action: "remove", path: state.path, baseline: true });
      }
      this.#states.delete(state.path);
    }
    for (const file of files) {
      const previous = this.#states.get(file.path);
      const digest = contentDigest(file.content);
      const trimmedDigest = trimmedContentDigest(file.content);
      const probe = this.#io.probeFile(file.path);
      const version = probe.kind === "file" ? probe.version : `sha256:${digest}`;
      if (emit && (previous === undefined || !previous.active || previous.digest !== digest)) {
        changes.push({
          action: previous?.active === true ? "replace" : "set",
          path: file.path,
          content: file.content,
          digest,
          trimmedDigest,
          version,
          baseline: true,
        });
      }
      this.#states.set(file.path, {
        path: file.path,
        scopeDirectory: scopeDirectory(file.path),
        version,
        digest,
        trimmedDigest,
        active: true,
        baseline: true,
      });
    }
    return changes;
  }

  #candidatePaths(directory: string): string[] | undefined {
    const paths = CONTEXT_FILENAMES.map((file) => join(directory, file));
    for (const subdir of CONTEXT_SUBDIRS) {
      const rulesDirectory = join(directory, subdir);
      const probe = this.#io.readDirectory(rulesDirectory);
      if (probe.kind === "unavailable") return undefined;
      if (probe.kind === "directory") {
        if (this.#trustedRoot === undefined || !pathWithin(this.#trustedRoot, probe.realPath)) {
          return undefined;
        }
        paths.push(
          ...probe.names
            .filter((name) => CONTEXT_DIR_EXTS.has(extname(name).toLowerCase()))
            .toSorted()
            .map((name) => join(rulesDirectory, name)),
        );
      }
    }
    paths.push(
      ...[...this.#states.values()]
        .filter((state) => state.scopeDirectory === directory)
        .map((state) => state.path)
        .toSorted(),
    );
    const seen = new Set<string>();
    return paths.filter((path) => {
      if (seen.has(path)) return false;
      seen.add(path);
      return true;
    });
  }

  #reconcileDirectory(directory: string): ContextInstructionChange[] {
    const candidates = this.#candidatePaths(directory);
    if (candidates === undefined) return [];
    const updates = new Map<string, ContextInstructionState | undefined>();
    const changes: ContextInstructionChange[] = [];
    const keptDigests = new Set<string>();
    const keptRealPaths = new Set<string>();
    const remove = (state: ContextInstructionState): void => {
      if (state.active) {
        changes.push({ action: "remove", path: state.path, baseline: state.baseline });
      }
      updates.set(state.path, undefined);
    };

    for (const path of candidates) {
      const previous = this.#states.get(path);
      const probe = this.#io.probeFile(path);
      if (probe.kind === "unavailable") return [];
      if (probe.kind === "absent") {
        if (previous !== undefined) remove(previous);
        continue;
      }
      if (this.#trustedRoot === undefined || !pathWithin(this.#trustedRoot, probe.realPath))
        return [];
      const duplicateRealPath = keptRealPaths.has(probe.realPath);
      if (!duplicateRealPath) keptRealPaths.add(probe.realPath);
      if (previous !== undefined && previous.version === probe.version) {
        const duplicate = duplicateRealPath || keptDigests.has(previous.trimmedDigest);
        if (!duplicate) keptDigests.add(previous.trimmedDigest);
        if (previous.active && duplicate) {
          changes.push({ action: "remove", path, baseline: previous.baseline });
          updates.set(path, { ...previous, active: false });
        } else if (previous.active || duplicate) {
          updates.set(path, previous);
        } else {
          const read = this.#io.readFile(probe.realPath);
          if (read.kind === "unavailable") return [];
          this.#stageContent(
            path,
            directory,
            read.content,
            probe.version,
            previous,
            keptDigests,
            updates,
            changes,
          );
        }
        continue;
      }
      const read = this.#io.readFile(probe.realPath);
      if (read.kind === "unavailable") return [];
      this.#stageContent(
        path,
        directory,
        read.content,
        probe.version,
        previous,
        keptDigests,
        updates,
        changes,
        duplicateRealPath,
      );
    }

    for (const [path, state] of updates) {
      if (state === undefined) this.#states.delete(path);
      else this.#states.set(path, state);
    }
    return changes;
  }

  #stageContent(
    path: string,
    directory: string,
    content: string,
    version: string,
    previous: ContextInstructionState | undefined,
    keptDigests: Set<string>,
    updates: Map<string, ContextInstructionState | undefined>,
    changes: ContextInstructionChange[],
    duplicateRealPath = false,
  ): void {
    const digest = contentDigest(content);
    const trimmedDigest = trimmedContentDigest(content);
    const duplicate =
      content.replace(/\r\n?/g, "\n").trim() === "" ||
      duplicateRealPath ||
      keptDigests.has(trimmedDigest);
    if (!duplicate) keptDigests.add(trimmedDigest);
    const baseline = previous?.baseline ?? false;
    const state: ContextInstructionState = {
      path,
      scopeDirectory: directory,
      version,
      digest,
      trimmedDigest,
      active: !duplicate,
      baseline,
    };
    updates.set(path, state);
    if (duplicate) {
      if (previous?.active === true) {
        changes.push({ action: "remove", path, baseline });
      }
      return;
    }
    if (previous?.active === true && previous.digest === digest) return;
    changes.push({
      action: previous?.active === true ? "replace" : "set",
      path,
      content,
      digest,
      trimmedDigest,
      version,
      baseline,
    });
  }
}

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
