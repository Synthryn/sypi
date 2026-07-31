/**
 * sypi-core/taskstore — writes task files in the same on-disk shape sypi-tasks
 * reads (`.ordna/config.yaml`, `tasks/*.md`), without importing that extension.
 * Frontmatter key order, scalar quoting, and the body template reproduce that
 * format exactly, so a task written here round-trips through the ordna reader
 * unchanged.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path";
import { projectDir } from "./paths.ts";

/** The subset of ordna config a plan needs to write a task. */
export interface TaskConfig {
  tasksDir: string;
  statuses: string[];
  idPrefix: string;
  zeroPad: number;
}

/** Default ordna config, used when no `.ordna/config.yaml` is found. */
const DEFAULT_CONFIG: TaskConfig = {
  tasksDir: "tasks",
  statuses: ["todo", "doing", "done"],
  idPrefix: "T",
  zeroPad: 3,
};

/** Where tasks land, and the config governing ids/statuses. */
export interface TaskTarget {
  /** Absolute path of the directory task files are written into. */
  dir: string;
  config: TaskConfig;
  /** Project root, when this target is an in-repository task directory. */
  root?: string;
}

export interface MaterializeTasksOptions {
  /** Deterministic check-to-create race seam; production callers omit it. */
  readonly beforeCreate?: (path: string) => void;
}

/** Any task-shaped filename: `<prefix>-<n>.md`, prefix agnostic (T-/MEM-/J-…). */
const TASK_FILE = /^[A-Za-z][A-Za-z0-9]*-\d+\.md$/;

/** Canonical task id: `<PREFIX>-<number>`. Guards writes against traversal. */
const VALID_ID = /^[A-Za-z][A-Za-z0-9]*-\d+$/;

/** Strip one layer of surrounding YAML quotes, else return the value trimmed. */
function unquote(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\(.)/g, "$1");
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replaceAll("''", "'");
  }
  return value;
}

/** Read a task directory scalar with the same type boundary as sypi-tasks. */
function readTasksDir(raw: string): string {
  const value = raw.trim();
  const quoted =
    (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) ||
    (value.length >= 2 && value.startsWith("'") && value.endsWith("'"));
  if (quoted) return unquote(value);

  const comment = value.indexOf(" #");
  const plain = comment >= 0 ? value.slice(0, comment).trimEnd() : value;
  if (
    plain === "null" ||
    plain === "~" ||
    plain === "true" ||
    plain === "false" ||
    /^-?\d+(?:\.\d+)?$/.test(plain)
  ) {
    throw new Error("ordna tasksDir must be a nonempty relative path below the project root");
  }
  return plain;
}

/** Resolve a configured task directory only when it remains below the project root. */
function resolveTasksDir(root: string, tasksDir: string): string {
  const resolved = resolve(root, tasksDir);
  const relativePath = relative(root, resolved);
  if (
    tasksDir === "" ||
    isAbsolute(tasksDir) ||
    win32.isAbsolute(tasksDir) ||
    tasksDir.split(/[\\/]+/).includes("..") ||
    relativePath === "" ||
    relativePath === ".." ||
    relativePath.startsWith("../") ||
    relativePath.startsWith("..\\") ||
    isAbsolute(relativePath)
  ) {
    throw new Error(`ordna tasksDir must be a nonempty relative path below the project root`);
  }
  let current = root;
  for (const segment of relativePath.split(sep)) {
    current = join(current, segment);
    if (!existsSync(current)) break;
    if (lstatSync(current).isSymbolicLink()) {
      throw new Error(`ordna tasksDir must be a nonempty relative path below the project root`);
    }
  }
  return resolved;
}

/** Handles block (`statuses:` + `  - x`) and flow (`[a, b]`) sequences. */
function readOrdnaConfig(root: string): TaskConfig {
  const text = readFileSync(join(root, ".ordna", "config.yaml"), "utf8");
  const config: TaskConfig = { ...DEFAULT_CONFIG };
  const statuses: string[] = [];
  let inStatuses = false;
  for (const line of text.split("\n")) {
    const seq = /^\s+-\s*(.+?)\s*$/.exec(line);
    if (inStatuses && seq !== null) {
      statuses.push(unquote(seq[1] ?? ""));
      continue;
    }
    inStatuses = false;
    const match = /^([A-Za-z][A-Za-z0-9]*)\s*:\s*(.*)$/.exec(line);
    if (match === null) continue;
    const key = match[1] ?? "";
    const value = (match[2] ?? "").trim();
    if (key === "tasksDir") config.tasksDir = readTasksDir(value);
    else if (key === "idPrefix" && value !== "") config.idPrefix = unquote(value);
    else if (key === "zeroPaddedIds" && /^\d+$/.test(value))
      config.zeroPad = Number.parseInt(value, 10);
    else if (key === "storage" && value !== "" && unquote(value) !== "file") {
      throw new Error(`ordna storage "${unquote(value)}" not supported (file backend only)`);
    } else if (key === "statuses") {
      if (value.startsWith("[") && value.endsWith("]")) {
        const inner = value.slice(1, -1).trim();
        if (inner !== "") {
          for (const part of inner.split(",")) statuses.push(unquote(part.trim()));
        }
      } else if (value === "") {
        inStatuses = true;
      }
    }
  }
  if (statuses.length > 0) config.statuses = statuses;
  return config;
}

/** Walk up from `startDir` to the nearest dir containing `.ordna/config.yaml`. */
function findOrdnaRoot(startDir: string): string | undefined {
  let dir = resolve(startDir);
  for (;;) {
    if (existsSync(join(dir, ".ordna", "config.yaml"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * The frontmatter check is what stops a docs repo whose filenames
 * coincidentally match (`part-2.md`) from being adopted as a task board.
 */
function hasTaskFiles(dir: string): boolean {
  try {
    if (!existsSync(dir)) return false;
    for (const name of readdirSync(dir)) {
      if (!TASK_FILE.test(name)) continue;
      const path = join(dir, name);
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) continue;
      const text = readFileSync(path, "utf8");
      if (!text.startsWith("---\n")) continue;
      const end = text.indexOf("\n---\n", 3);
      if (end < 0) continue;
      const front = text.slice(4, end);
      if (/^id:\s*\S/m.test(front) && /^status:\s*\S/m.test(front)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** Walk up for a bare in-repo `tasks/` dir with task files (no `.ordna` needed). */
function findBareTasksRoot(startDir: string): string | undefined {
  let dir = resolve(startDir);
  for (;;) {
    if (hasTaskFiles(join(dir, "tasks"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** Matches the task list's own detection so created tasks show up in `/tasks`. */
export function resolveTaskTarget(cwd: string): TaskTarget {
  const ordnaRoot = findOrdnaRoot(cwd);
  if (ordnaRoot !== undefined) {
    const config = readOrdnaConfig(ordnaRoot);
    return { dir: resolveTasksDir(ordnaRoot, config.tasksDir), config, root: ordnaRoot };
  }
  const bareRoot = findBareTasksRoot(cwd);
  if (bareRoot !== undefined) {
    return { dir: join(bareRoot, "tasks"), config: DEFAULT_CONFIG, root: bareRoot };
  }
  return { dir: projectDir("tasks", cwd), config: DEFAULT_CONFIG };
}

// ── YAML scalar serialization ────────────────────────────────────────────────

function needsQuote(value: string): boolean {
  if (value === "") return true;
  if (/^\s|\s$/.test(value)) return true;
  if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(value)) return true;
  if (value.includes(": ") || value.endsWith(":")) return true;
  if (value.includes(" #")) return true;
  if (/^(null|~|true|false)$/i.test(value)) return true;
  if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(value)) return true;
  return false;
}

/** Serialize one scalar, quoting the way a YAML serializer would. */
function serializeScalar(value: string | null): string {
  if (value === null) return "null";
  if (!needsQuote(value)) return value;
  if (value.includes('"') && !value.includes("'")) return `'${value}'`;
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

const LINE_WIDTH = 80;

/**
 * Render `key: value`, folding at spaces the way a YAML serializer does when the
 * line would exceed 80 columns, so titles fold identically and files round-trip
 * byte-for-byte.
 */
function renderScalarLine(key: string, value: string | null, indent = "  "): string {
  const scalar = serializeScalar(value);
  const prefix = `${key}: `;
  if (prefix.length + scalar.length <= LINE_WIDTH) return `${prefix}${scalar}`;
  const endStep = LINE_WIDTH - indent.length;
  let end = LINE_WIDTH - prefix.length;
  const folds: number[] = [];
  let split: number | undefined;
  for (let i = 0; i < scalar.length; i += 1) {
    if (
      scalar[i] === " " &&
      i > 0 &&
      scalar[i - 1] !== " " &&
      scalar[i - 1] !== "\\" &&
      scalar[i + 1] !== " "
    ) {
      split = i;
    }
    if (i >= end && split !== undefined) {
      folds.push(split);
      end = split + endStep;
      split = undefined;
    }
  }
  const parts: string[] = [];
  let start = 0;
  for (const fold of folds) {
    parts.push(scalar.slice(start, fold));
    start = fold + 1;
  }
  parts.push(scalar.slice(start));
  return prefix + parts.join(`\n${indent}`);
}

/** The ordna new-task body template. */
const TEMPLATE_BODY = "\n## Goal\n\n## Acceptance Criteria\n\n- [ ]\n\n## Notes\n\n## Progress\n";

/** Today's date, UTC, as `YYYY-MM-DD` (the date format ordna task files use). */
function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Exported so a cross-extension parity test can assert this stays
 * byte-identical to the task store's own serializer.
 */
export function serializeTask(id: string, title: string, status: string, today: string): string {
  const lines = [
    "---",
    renderScalarLine("id", id),
    renderScalarLine("title", title),
    renderScalarLine("status", status),
    renderScalarLine("assignee", null),
    renderScalarLine("priority", null),
    "tags: []",
    "depends_on: []",
    renderScalarLine("created_at", today),
    renderScalarLine("updated_at", today),
    "---",
  ];
  return `${lines.join("\n")}\n${TEMPLATE_BODY}`;
}

/** Next free id for the config prefix: max existing number + 1, zero-padded. */
function nextId(target: TaskTarget): string {
  const { idPrefix, zeroPad } = target.config;
  const pattern = new RegExp(
    `^${idPrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-(\\d+)\\.md$`,
    "i",
  );
  let max = 0;
  if (existsSync(target.dir)) {
    for (const name of readdirSync(target.dir)) {
      const match = pattern.exec(name);
      const digits = match?.[1];
      if (digits !== undefined) max = Math.max(max, Number.parseInt(digits, 10));
    }
  }
  return `${idPrefix}-${String(max + 1).padStart(zeroPad, "0")}`;
}

function isErrorCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

/** Create one task leaf without following or replacing an existing entry. */
function createTask(path: string, text: string): boolean {
  try {
    writeFileSync(path, text, { flag: "wx" });
    return true;
  } catch (error) {
    if (isErrorCode(error, "EEXIST")) return false;
    throw error;
  }
}

/**
 * Write one task per title, returning the ids created. Each write re-scans for
 * the next id so consecutive creates never collide.
 */
export function materializeTasks(
  cwd: string,
  titles: readonly string[],
  options: MaterializeTasksOptions = {},
): string[] {
  const target = resolveTaskTarget(cwd);
  const status = target.config.statuses[0] ?? "todo";
  const today = utcToday();
  if (target.root !== undefined) resolveTasksDir(target.root, relative(target.root, target.dir));
  mkdirSync(target.dir, { recursive: true });
  if (target.root !== undefined) resolveTasksDir(target.root, relative(target.root, target.dir));
  const ids: string[] = [];
  for (const title of titles) {
    for (;;) {
      const id = nextId(target);
      if (!VALID_ID.test(id)) {
        throw new Error(`invalid task id "${id}" — must be PREFIX-NUMBER (e.g. T-001)`);
      }
      if (target.root !== undefined)
        resolveTasksDir(target.root, relative(target.root, target.dir));
      const path = join(target.dir, `${id}.md`);
      options.beforeCreate?.(path);
      if (createTask(path, serializeTask(id, title, status, today))) {
        ids.push(id);
        break;
      }
    }
  }
  return ids;
}
