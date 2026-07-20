/**
 * Task materializer — writes approved plan steps as task files in the SAME
 * on-disk shape jardopi-tasks (T-209) reads, WITHOUT importing that extension
 * (L1: an extension imports only jardopi-core). The frontmatter key order, the
 * scalar quoting, and the body template are mirrored byte-for-byte from
 * jardopi-tasks' `frontmatter.ts` / `yaml.ts` / `store.ts` so a plan-created
 * task round-trips through ordna's writer unchanged.
 *
 * This duplication is the cost of L1 with no shared task-store helper in core.
 * The right fix is to promote the task write path to `jardopi-core` so both
 * extensions share one implementation — flagged for T-231 review; NOT done here
 * because this ticket may not edit `core/**`.
 *
 * On-disk format adapted from ordna — https://github.com/FreHilm/ordna (MIT).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { projectDir } from "../../core/index.ts";

/** The subset of ordna config a plan needs to write a task. */
export interface TaskConfig {
  tasksDir: string;
  statuses: string[];
  idPrefix: string;
  zeroPad: number;
}

/** Upstream ordna defaults (mirror of jardopi-tasks' DEFAULT_CONFIG). */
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

/**
 * Minimal `.ordna/config.yaml` reader — only the four keys a write needs.
 * Handles block (`statuses:` + `  - x`) and flow (`[a, b]`) sequences. Throws
 * for a non-`file` storage backend, matching jardopi-tasks (which supports only
 * the file backend).
 */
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
    if (key === "tasksDir" && value !== "") config.tasksDir = unquote(value);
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
 * True when `dir` holds at least one file that both looks like a task
 * (`<prefix>-<n>.md`) AND carries frontmatter with a non-empty `id:` and
 * `status:`. The frontmatter check is what stops a docs repo whose filenames
 * coincidentally match (`part-2.md`) from being adopted as a task board.
 */
function hasTaskFiles(dir: string): boolean {
  try {
    if (!existsSync(dir)) return false;
    for (const name of readdirSync(dir)) {
      if (!TASK_FILE.test(name)) continue;
      const text = readFileSync(join(dir, name), "utf8");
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

/**
 * Resolve where a plan's tasks should land, matching jardopi-tasks' detection so
 * the created tasks show up in `/tasks`:
 *   1. `.ordna/config.yaml` at/above cwd → its `tasksDir` + config.
 *   2. bare `tasks/` with task files at/above cwd → that dir, default config.
 *   3. otherwise → per-repo native store under `~/.pi` (never the repo, L3).
 */
export function resolveTaskTarget(cwd: string): TaskTarget {
  const ordnaRoot = findOrdnaRoot(cwd);
  if (ordnaRoot !== undefined) {
    const config = readOrdnaConfig(ordnaRoot);
    return { dir: join(ordnaRoot, config.tasksDir), config };
  }
  const bareRoot = findBareTasksRoot(cwd);
  if (bareRoot !== undefined) {
    return { dir: join(bareRoot, "tasks"), config: DEFAULT_CONFIG };
  }
  return { dir: projectDir("tasks", cwd), config: DEFAULT_CONFIG };
}

// ── YAML scalar serialization (mirror of jardopi-tasks' yaml.ts) ─────────────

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

/** Serialize one scalar, quoting like the `yaml` npm package would. */
function serializeScalar(value: string | null): string {
  if (value === null) return "null";
  if (!needsQuote(value)) return value;
  if (value.includes('"') && !value.includes("'")) return `'${value}'`;
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

const LINE_WIDTH = 80;

/**
 * Render `key: value`, folding at spaces like the `yaml` npm package when the
 * line would exceed 80 columns. Copied from jardopi-tasks so titles fold
 * identically and files round-trip byte-for-byte.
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

/** ordna's new-task body template (mirror of jardopi-tasks' TEMPLATE_BODY). */
const TEMPLATE_BODY = "\n## Goal\n\n## Acceptance Criteria\n\n- [ ]\n\n## Notes\n\n## Progress\n";

/** Today's date, UTC, as `YYYY-MM-DD` (matches upstream ordna). */
function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Serialize a task doc in ordna's fixed key order + block sequences. Exported so
 * a cross-extension parity test can assert this stays byte-identical to
 * jardopi-tasks' `serializeTask` (they intentionally duplicate the format under
 * L1; the guard test catches drift — T-267).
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

/**
 * Materialize `steps` as one task file each, in id order, and return the created
 * ids. `status` is the config's first status (default "todo"). Each write
 * re-scans for the next id so consecutive creates never collide. Throws if a
 * derived id is not a safe `PREFIX-NUMBER` (traversal guard).
 */
export function materializePlan(cwd: string, steps: readonly string[]): string[] {
  const target = resolveTaskTarget(cwd);
  const status = target.config.statuses[0] ?? "todo";
  const today = utcToday();
  mkdirSync(target.dir, { recursive: true });
  const ids: string[] = [];
  for (const step of steps) {
    const id = nextId(target);
    if (!VALID_ID.test(id)) {
      throw new Error(`invalid task id "${id}" — must be PREFIX-NUMBER (e.g. T-001)`);
    }
    writeFileSync(join(target.dir, `${id}.md`), serializeTask(id, step, status, today));
    ids.push(id);
  }
  return ids;
}
