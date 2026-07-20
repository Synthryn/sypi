/**
 * jardopi-scope/allowed — derive the "declared scope" for the session WITHOUT
 * importing jardopi-goal or jardopi-tasks (L1). Two sources, read by their
 * on-disk / session-entry shapes:
 *
 *   • the active goal  — the last `jardopi.goal` session entry (customType +
 *     `data.goal.{text,criteria}`), the same entry jardopi-goal persists.
 *   • the active tasks — task markdown files (ordna format) whose `status:` is
 *     doing-like, located via `.ordna/config.yaml` or a bare `tasks/` dir.
 *
 * From each, path-shaped tokens (anything with a `/`, incl. `dir/**` globs) are
 * lifted out of the free text and unioned into the allowed set. The set is
 * advisory: an empty set means "nothing declared" and the scope flag stays
 * silent, so a missing goal/board never produces false warnings.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const GOAL_ENTRY_TYPE = "jardopi.goal";
/** Statuses that mean "being worked on now" (ordna default is `doing`). */
const DOING_STATUSES = new Set([
  "doing",
  "in_progress",
  "in-progress",
  "in progress",
  "active",
  "wip",
]);
/** `<prefix>-<n>.md`, prefix-agnostic (T-/MEM-/J-…) — an ordna task filename. */
const TASK_FILE = /^[A-Za-z][A-Za-z0-9]*-\d+\.md$/;
/** A path-shaped token: at least one `/`, allowing `*`/`**` glob segments. */
const PATH_TOKEN = /(?:\.\/)?(?:[\w@.-]+\/)+[\w@.*-]+/g;

/** The declared allowed paths plus the root they are relative to. */
export interface AllowedScope {
  /** Repo/tasks root the allowed entries (and edit paths) are compared against. */
  root: string;
  /** Declared path entries: exact files, `dir/` prefixes, or `dir/**` globs. */
  allowed: Set<string>;
}

/** Strip wrapping punctuation and a leading `./` from a raw path token. */
function cleanToken(token: string): string {
  const trimmed = token.replace(/^[`'"([]+/, "").replace(/[`'".,;:)\]]+$/, "");
  return trimmed.startsWith("./") ? trimmed.slice(2) : trimmed;
}

/** Lift every path-shaped token out of a block of free text. */
export function extractPathTokens(text: string): string[] {
  const out: string[] = [];
  for (const match of text.match(PATH_TOKEN) ?? []) {
    const cleaned = cleanToken(match);
    if (cleaned !== "") out.push(cleaned);
  }
  return out;
}

interface GoalLike {
  text?: unknown;
  criteria?: unknown;
}

/** The most recent active goal recorded in the session entries, if any. */
function goalFromEntries(entries: readonly unknown[]): GoalLike | undefined {
  let found: GoalLike | undefined;
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (record["customType"] !== GOAL_ENTRY_TYPE) continue;
    const data = record["data"];
    const goal =
      typeof data === "object" && data !== null
        ? (data as Record<string, unknown>)["goal"]
        : undefined;
    if (goal === null)
      found = undefined; // an explicit clear wipes the scope
    else if (typeof goal === "object") found = goal as GoalLike;
  }
  return found;
}

/** Path tokens declared by the active goal's text + criteria. */
function goalPaths(entries: readonly unknown[]): string[] {
  const goal = goalFromEntries(entries);
  if (goal === undefined) return [];
  const text = typeof goal.text === "string" ? goal.text : "";
  const criteria = typeof goal.criteria === "string" ? goal.criteria : "";
  return extractPathTokens(`${text}\n${criteria}`);
}

/** Read `tasksDir:` out of an `.ordna/config.yaml` (defaults to `tasks`). */
function ordnaTasksDir(root: string): string {
  try {
    const yaml = readFileSync(join(root, ".ordna", "config.yaml"), "utf8");
    const match = /^\s*tasksDir:\s*(.+?)\s*$/m.exec(yaml);
    const dir = match?.[1]?.replace(/^["']|["']$/g, "").trim();
    return dir !== undefined && dir !== "" ? dir : "tasks";
  } catch {
    return "tasks";
  }
}

/** True when `dir` holds at least one task-shaped `.md` file with frontmatter. */
function hasTaskFiles(dir: string): boolean {
  try {
    for (const name of readdirSync(dir)) {
      if (TASK_FILE.test(name)) return true;
    }
  } catch {
    // unreadable / absent dir
  }
  return false;
}

/** Walk up from cwd for the tasks root: an `.ordna/config.yaml` or a bare `tasks/`. */
function findTasksRoot(cwd: string): { root: string; tasksDir: string } | undefined {
  let dir = resolve(cwd);
  for (;;) {
    if (existsSync(join(dir, ".ordna", "config.yaml"))) {
      return { root: dir, tasksDir: join(dir, ordnaTasksDir(dir)) };
    }
    if (hasTaskFiles(join(dir, "tasks"))) return { root: dir, tasksDir: join(dir, "tasks") };
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** The `status:` value from a task file's YAML frontmatter, lowercased. */
function taskStatus(text: string): string | undefined {
  if (!text.startsWith("---\n")) return undefined;
  const end = text.indexOf("\n---\n", 3);
  if (end < 0) return undefined;
  const match = /^\s*status:\s*(.+?)\s*$/m.exec(text.slice(0, end));
  return match?.[1]
    ?.replace(/^["']|["']$/g, "")
    .trim()
    .toLowerCase();
}

/** Path tokens declared by every doing-like task under `tasksDir`. */
function activeTaskPaths(tasksDir: string): string[] {
  const out: string[] = [];
  let names: string[];
  try {
    names = readdirSync(tasksDir);
  } catch {
    return out;
  }
  for (const name of names) {
    if (!TASK_FILE.test(name)) continue;
    let text: string;
    try {
      text = readFileSync(join(tasksDir, name), "utf8");
    } catch {
      continue;
    }
    const status = taskStatus(text);
    if (status === undefined || !DOING_STATUSES.has(status)) continue;
    for (const token of extractPathTokens(text)) out.push(token);
  }
  return out;
}

/**
 * The declared allowed scope for `cwd`: the union of the active goal's and every
 * doing-task's path tokens, plus the root they are keyed on. An empty set means
 * nothing is declared (the scope flag then stays silent).
 */
export function readAllowedPaths(cwd: string, entries: readonly unknown[]): AllowedScope {
  const tasks = findTasksRoot(cwd);
  const root = tasks?.root ?? resolve(cwd);
  const allowed = new Set<string>(goalPaths(entries));
  if (tasks !== undefined) {
    for (const token of activeTaskPaths(tasks.tasksDir)) allowed.add(token);
  }
  return { root, allowed };
}

/** Convert one allowed entry (glob, dir prefix, or exact file) into a matcher. */
function matchesEntry(relPath: string, entry: string): boolean {
  const target = entry.startsWith("./") ? entry.slice(2) : entry;
  if (target === "") return false;
  if (target.includes("*")) {
    const pattern = target
      .split(/(\*\*|\*)/)
      .map((part) => (part === "**" ? ".*" : part === "*" ? "[^/]*" : escapeRegExp(part)))
      .join("");
    return new RegExp(`^${pattern}$`).test(relPath);
  }
  if (relPath === target) return true;
  const prefix = target.endsWith("/") ? target : `${target}/`;
  return relPath.startsWith(prefix);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Is a repo-relative edit path within the declared scope? Matches an exact file,
 * a directory prefix (`dir` or `dir/`), or a glob (`dir/**`, `*.ts`). An empty
 * allowed set is treated as "no declared scope" → always in scope (no flag).
 */
export function inScope(relPath: string, allowed: ReadonlySet<string>): boolean {
  if (allowed.size === 0) return true;
  const normalized = relPath.startsWith("./") ? relPath.slice(2) : relPath;
  for (const entry of allowed) {
    if (matchesEntry(normalized, entry)) return true;
  }
  return false;
}
