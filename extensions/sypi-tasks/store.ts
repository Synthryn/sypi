/**
 * Task store — file backend CRUD over ordna's on-disk markdown format. Two
 * homes, auto-detected per repo: `interop` — an existing in-repo task source
 * (`.ordna/config.yaml` or a bare `tasks/` dir), read/written in place; or
 * `native` — per-repo store under product state. Ids
 * are prefix-agnostic (`T-`, `MEM-`, `J-`, …); new tasks use the config's
 * `idPrefix`, every existing prefix is still listed and looked up.
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  renameSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { projectStateDir } from "@synthryn/sypi-coding-agent/extension-api";
import {
  DEFAULT_CONFIG,
  findOrdnaRoot,
  readConfig,
  resolveTasksDir,
  type OrdnaConfig,
} from "./config.ts";
import { parseTask, serializeTask, type TaskDoc, type TaskMeta } from "./frontmatter.ts";

/** interop = an in-repo task source; native = per-repo product state. */
export type StoreMode = "interop" | "native";

export interface TaskStore {
  root: string;
  config: OrdnaConfig;
  tasksDir: string;
  mode: StoreMode;
}

/** Any task-shaped filename: `<prefix>-<n>.md`, prefix agnostic (T-/MEM-/J-…). */
const TASK_FILE = /^[A-Za-z][A-Za-z0-9]*-\d+\.md$/;

/** Canonical task id: `<PREFIX>-<number>`. Guards writes against traversal. */
const VALID_ID = /^[A-Za-z][A-Za-z0-9]*-\d+$/;

/** Escape a string for safe interpolation into a `RegExp`. */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A task leaf is safe only when it is an unlinked regular file. */
function isUnlinkedTaskFile(dir: string, name: string): boolean {
  try {
    const stat = lstatSync(join(dir, name));
    return stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1;
  } catch {
    return false;
  }
}

/**
 * True when `dir` holds at least one file that both looks like a task
 * (`<prefix>-<n>.md`) AND parses as one. The parse check stops a docs repo
 * whose filenames coincidentally match from being adopted as an interop board.
 */
function hasTaskFiles(dir: string): boolean {
  try {
    if (!existsSync(dir) || lstatSync(dir).isSymbolicLink()) return false;
    for (const name of readdirSync(dir)) {
      if (!TASK_FILE.test(name)) continue;
      if (!isUnlinkedTaskFile(dir, name)) continue;
      try {
        const doc = parseTask(readFileSync(join(dir, name), "utf8"));
        if (doc.meta.id !== "" && doc.meta.status !== "") return true;
      } catch {
        // not a real task file — keep scanning
      }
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
 * Open the task store for `cwd`. Detection order: `.ordna/config.yaml`, else
 * a bare `tasks/` with task files, else the native store under product state.
 * Never throws for "no tasks" — an empty native store is a valid first run.
 */
export function openStore(cwd: string): TaskStore {
  const ordnaRoot = findOrdnaRoot(cwd);
  if (ordnaRoot !== undefined) {
    const config = readConfig(ordnaRoot);
    return {
      root: ordnaRoot,
      config,
      tasksDir: resolveTasksDir(ordnaRoot, config.tasksDir),
      mode: "interop",
    };
  }
  const bareRoot = findBareTasksRoot(cwd);
  if (bareRoot !== undefined) {
    return {
      root: bareRoot,
      config: DEFAULT_CONFIG,
      tasksDir: join(bareRoot, "tasks"),
      mode: "interop",
    };
  }
  return {
    root: cwd,
    config: DEFAULT_CONFIG,
    tasksDir: projectStateDir("tasks", cwd),
    mode: "native",
  };
}

/** Canonical comparison key for a raw id: `PREFIX-<number>` (pad/case-agnostic). */
function idKey(raw: string): string | undefined {
  const match = /^([A-Za-z][A-Za-z0-9]*)-0*(\d+)$/.exec(raw.trim());
  if (match === null) return undefined;
  return `${(match[1] ?? "").toUpperCase()}-${Number.parseInt(match[2] ?? "0", 10)}`;
}

/** Lookup key for a user-supplied id — bare digits take the config's prefix. */
function requestKey(store: TaskStore, id: string): string | undefined {
  const explicit = idKey(id);
  if (explicit !== undefined) return explicit;
  const digits = /^0*(\d+)$/.exec(id.trim());
  if (digits === null) return undefined;
  return `${store.config.idPrefix.toUpperCase()}-${Number.parseInt(digits[1] ?? "0", 10)}`;
}

/**
 * `32` / `t-32` / `T-032` → `T-032`; `mem-5` → `MEM-005`. Explicit prefixes are
 * uppercased and kept; bare numbers take the config prefix. Zero-pad from config.
 */
export function normalizeId(store: TaskStore, id: string): string {
  const explicit = /^([A-Za-z][A-Za-z0-9]*)-0*(\d+)$/.exec(id.trim());
  if (explicit !== null) {
    const num = (explicit[2] ?? "").padStart(store.config.zeroPaddedIds, "0");
    return `${(explicit[1] ?? "").toUpperCase()}-${num}`;
  }
  const digits = /^0*(\d+)$/.exec(id.trim());
  if (digits !== null) {
    return `${store.config.idPrefix}-${(digits[1] ?? "").padStart(store.config.zeroPaddedIds, "0")}`;
  }
  return id.trim();
}

/** The on-disk filename backing an id, matched pad/case-agnostically; else undefined. */
function findTaskFilename(store: TaskStore, id: string): string | undefined {
  const key = requestKey(store, id);
  if (key === undefined || !existsSync(store.tasksDir)) return undefined;
  for (const name of readdirSync(store.tasksDir)) {
    if (
      TASK_FILE.test(name) &&
      isUnlinkedTaskFile(store.tasksDir, name) &&
      idKey(name.slice(0, -3)) === key
    )
      return name;
  }
  return undefined;
}

/** A task file that couldn't be read/parsed (corrupt frontmatter or YAML), and why. */
export interface SkippedTask {
  file: string;
  error: string;
}

/** Well-formed task docs, plus any files that failed to parse. */
export interface TaskListing {
  docs: TaskDoc[];
  skipped: SkippedTask[];
}

/** Order by prefix, then numeric id — stable across zero-pad widths. */
function compareIds(a: string, b: string): number {
  const ka = idKey(a);
  const kb = idKey(b);
  if (ka === undefined || kb === undefined) return a.localeCompare(b);
  const [pa = "", na = "0"] = ka.split("-");
  const [pb = "", nb = "0"] = kb.split("-");
  return pa === pb ? Number(na) - Number(nb) : pa.localeCompare(pb);
}

/**
 * Read + parse every task file, isolating each in its own try/catch so a
 * single corrupt file is skipped (and reported in `skipped`) instead of
 * hiding the whole board. Docs are sorted by (prefix, id number).
 */
export function listTasksWithDiagnostics(store: TaskStore): TaskListing {
  if (!existsSync(store.tasksDir)) return { docs: [], skipped: [] };
  const docs: TaskDoc[] = [];
  const skipped: SkippedTask[] = [];
  for (const name of readdirSync(store.tasksDir).toSorted()) {
    if (!TASK_FILE.test(name)) continue;
    if (!isUnlinkedTaskFile(store.tasksDir, name)) {
      skipped.push({ file: name, error: "task file must be an unlinked regular file" });
      continue;
    }
    try {
      docs.push(parseTask(readFileSync(join(store.tasksDir, name), "utf8")));
    } catch (error) {
      skipped.push({ file: name, error: (error as Error).message });
    }
  }
  docs.sort((a, b) => compareIds(a.meta.id, b.meta.id));
  return { docs, skipped };
}

/** All well-formed task files (any prefix), parsed, sorted by id; corrupt files skipped. */
export function listTasks(store: TaskStore): TaskDoc[] {
  return listTasksWithDiagnostics(store).docs;
}

export function readTask(store: TaskStore, id: string): TaskDoc {
  const name = findTaskFilename(store, id);
  if (name === undefined) throw new Error(`task ${normalizeId(store, id)} not found`);
  return parseTask(readFileSync(join(store.tasksDir, name), "utf8"));
}

function isErrorCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

function revalidateTaskDirectory(store: TaskStore): void {
  if (store.mode !== "interop") return;
  resolveTasksDir(store.root, relative(store.root, store.tasksDir));
}

export interface WriteTaskOptions {
  /** Create only; callers retry a colliding id rather than replacing its file. */
  readonly exclusive?: boolean;
  /** Deterministic leaf-swap seam; production callers omit it. */
  readonly beforeReplace?: (path: string) => void;
}

let temporaryTaskSequence = 0;

function temporaryTaskPath(path: string): string {
  const sequence = temporaryTaskSequence;
  temporaryTaskSequence += 1;
  return join(dirname(path), `.${basename(path)}.${process.pid}.${sequence}.tmp`);
}

function removeTemporaryTask(path: string): void {
  try {
    unlinkSync(path);
  } catch (error) {
    if (!isErrorCode(error, "ENOENT")) throw error;
  }
}

function replaceTaskFile(store: TaskStore, path: string, text: string): void {
  let temporary: string;
  for (;;) {
    temporary = temporaryTaskPath(path);
    try {
      writeFileSync(temporary, text, { flag: "wx" });
      break;
    } catch (error) {
      if (isErrorCode(error, "EEXIST")) continue;
      throw error;
    }
  }
  try {
    revalidateTaskDirectory(store);
    renameSync(temporary, path);
  } catch (error) {
    removeTemporaryTask(temporary);
    throw error;
  }
}

export function writeTask(store: TaskStore, doc: TaskDoc, options: WriteTaskOptions = {}): void {
  // Filename is derived from the id — reject a poisoned/traversal id
  // (`../../etc/foo`) before it escapes tasksDir.
  if (!VALID_ID.test(doc.meta.id)) {
    throw new Error(`invalid task id "${doc.meta.id}" — must be PREFIX-NUMBER (e.g. T-001)`);
  }
  revalidateTaskDirectory(store);
  mkdirSync(store.tasksDir, { recursive: true });
  revalidateTaskDirectory(store);
  const name = `${doc.meta.id}.md`;
  const path = join(store.tasksDir, name);
  if (existsSync(path) && !isUnlinkedTaskFile(store.tasksDir, name)) {
    throw new Error(`task ${doc.meta.id} is not an unlinked regular file`);
  }
  options.beforeReplace?.(path);
  const text = serializeTask(doc);
  if (options.exclusive === true) {
    writeFileSync(path, text, { flag: "wx" });
    return;
  }
  replaceTaskFile(store, path, text);
}

/** Next free id for the config prefix: max existing number + 1, zero-padded. */
export function nextId(store: TaskStore): string {
  const pattern = new RegExp(`^${escapeRegExp(store.config.idPrefix)}-(\\d+)\\.md$`, "i");
  let max = 0;
  if (existsSync(store.tasksDir)) {
    for (const name of readdirSync(store.tasksDir)) {
      const match = pattern.exec(name);
      const digits = match?.[1];
      if (digits !== undefined) max = Math.max(max, Number.parseInt(digits, 10));
    }
  }
  return `${store.config.idPrefix}-${String(max + 1).padStart(store.config.zeroPaddedIds, "0")}`;
}

function assertStatus(store: TaskStore, status: string): void {
  if (!store.config.statuses.includes(status)) {
    throw new Error(`invalid status "${status}" (statuses: ${store.config.statuses.join(", ")})`);
  }
}

const PRIORITIES = ["high", "medium", "low"];

/** Today's date, UTC, as `YYYY-MM-DD` (matches ordna's format). */
export function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}

/** ordna's new-task body template. */
export const TEMPLATE_BODY =
  "\n## Goal\n\n## Acceptance Criteria\n\n- [ ]\n\n## Notes\n\n## Progress\n";

export interface CreateInput {
  title: string;
  status?: string;
  priority?: string;
  assignee?: string;
  tags?: string[];
  dependsOn?: string[];
}

export function createTask(store: TaskStore, input: CreateInput): TaskDoc {
  const status = input.status ?? store.config.statuses[0] ?? "todo";
  assertStatus(store, status);
  if (input.priority !== undefined && !PRIORITIES.includes(input.priority)) {
    throw new Error(`invalid priority "${input.priority}" (${PRIORITIES.join(" | ")})`);
  }
  const today = utcToday();
  for (;;) {
    const meta: TaskMeta = {
      id: nextId(store),
      // Collapse every whitespace run (incl. embedded newlines/tabs) to a single
      // space so a multi-line title can't emit an unparseable multi-line
      // frontmatter line. A plain single-line title is byte-unchanged.
      title: input.title.trim().replace(/\s+/g, " "),
      status,
      assignee: input.assignee ?? null,
      priority: input.priority ?? null,
      tags: input.tags ?? [],
      depends_on: (input.dependsOn ?? []).map((id) => normalizeId(store, id)),
      created_at: today,
      updated_at: today,
    };
    const doc: TaskDoc = { meta, body: TEMPLATE_BODY };
    try {
      writeTask(store, doc, { exclusive: true });
      return doc;
    } catch (error) {
      if (isErrorCode(error, "EEXIST")) continue;
      throw error;
    }
  }
}

export function moveTask(store: TaskStore, id: string, status: string): TaskDoc {
  assertStatus(store, status);
  const doc = readTask(store, id);
  doc.meta.status = status;
  doc.meta.updated_at = utcToday();
  writeTask(store, doc);
  return doc;
}

export function assignTask(store: TaskStore, id: string, name: string | null): TaskDoc {
  const doc = readTask(store, id);
  doc.meta.assignee = name;
  doc.meta.updated_at = utcToday();
  writeTask(store, doc);
  return doc;
}

/** Editable-field patch for `updateTask` — absent fields are left untouched. */
export interface UpdateInput {
  title?: string;
  priority?: string | null;
  tags?: string[];
  /** Replaces the task body (the markdown after the frontmatter). */
  body?: string;
}

export function updateTask(store: TaskStore, id: string, patch: UpdateInput): TaskDoc {
  const doc = readTask(store, id);
  if (patch.title !== undefined) {
    // Same whitespace collapse as createTask — a multi-line title would emit
    // unparseable multi-line frontmatter.
    const title = patch.title.trim().replace(/\s+/g, " ");
    if (title === "") throw new Error("title cannot be empty");
    doc.meta.title = title;
  }
  if (patch.priority !== undefined) {
    if (patch.priority !== null && !PRIORITIES.includes(patch.priority)) {
      throw new Error(`invalid priority "${patch.priority}" (${PRIORITIES.join(" | ")})`);
    }
    doc.meta.priority = patch.priority;
  }
  if (patch.tags !== undefined) doc.meta.tags = patch.tags;
  if (patch.body !== undefined) doc.body = patch.body;
  doc.meta.updated_at = utcToday();
  writeTask(store, doc);
  return doc;
}

// ── dependency edges ────────────────────────────────────────────────

/** The status a dependency must reach to stop blocking — the last configured one. */
export function terminalStatus(store: TaskStore): string {
  return store.config.statuses.at(-1) ?? "done";
}

/** Index docs by their canonical id key, so `depends_on` matches regardless of pad/case. */
function indexByKey(docs: readonly TaskDoc[]): Map<string, TaskDoc> {
  const map = new Map<string, TaskDoc>();
  for (const doc of docs) {
    const key = idKey(doc.meta.id);
    if (key !== undefined) map.set(key, doc);
  }
  return map;
}

/**
 * The `depends_on` ids that still block `doc`: those pointing at a task that
 * exists in `all` and has not reached `terminal`. A dependency on a missing id
 * does not block (a dangling edge never hides a task forever).
 */
export function blockingDeps(doc: TaskDoc, all: readonly TaskDoc[], terminal: string): string[] {
  const map = indexByKey(all);
  return doc.meta.depends_on.filter((dep) => {
    const key = idKey(dep);
    if (key === undefined) return false;
    const target = map.get(key);
    return target !== undefined && target.meta.status !== terminal;
  });
}

/** True when any of `doc`'s dependencies are unmet (task hidden until unblocked). */
export function isBlocked(doc: TaskDoc, all: readonly TaskDoc[], store: TaskStore): boolean {
  return blockingDeps(doc, all, terminalStatus(store)).length > 0;
}

/** Non-blocked tasks (for the model-facing list), with blocked/skipped counts. */
export interface VisibleListing {
  docs: TaskDoc[];
  blocked: TaskDoc[];
  skipped: SkippedTask[];
}

export function visibleTasks(store: TaskStore): VisibleListing {
  const { docs, skipped } = listTasksWithDiagnostics(store);
  const terminal = terminalStatus(store);
  const visible: TaskDoc[] = [];
  const blocked: TaskDoc[] = [];
  for (const doc of docs) {
    if (blockingDeps(doc, docs, terminal).length > 0) blocked.push(doc);
    else visible.push(doc);
  }
  return { docs: visible, blocked, skipped };
}

/** Board grouping: visible tasks bucketed by status column, plus blocked/skipped. */
export interface BoardData {
  statuses: string[];
  columns: Map<string, TaskDoc[]>;
  blocked: TaskDoc[];
  skipped: SkippedTask[];
}

export function buildBoard(store: TaskStore): BoardData {
  const { docs, blocked, skipped } = visibleTasks(store);
  const columns = new Map<string, TaskDoc[]>();
  for (const status of store.config.statuses) columns.set(status, []);
  for (const doc of docs) {
    const column = columns.get(doc.meta.status);
    if (column !== undefined) column.push(doc);
    else columns.set(doc.meta.status, [doc]); // status outside config order → own column
  }
  return { statuses: [...columns.keys()], columns, blocked, skipped };
}

/** Stage `tasksDir` and git commit. No-op for a native store (lives outside the repo). */
export function commitTasks(store: TaskStore, message?: string): string {
  if (store.mode === "native") return "native store (outside the repo) — nothing to commit";
  const git = (args: string[]): string =>
    execFileSync("git", ["-C", store.root, ...args], { encoding: "utf8" });
  git(["add", "--", store.config.tasksDir]);
  const staged = git(["diff", "--cached", "--name-only"]).trim();
  if (staged === "") return "nothing to commit";
  git(["commit", "-m", message ?? "chore(tasks): update"]);
  return `committed ${staged.split("\n").length} file(s)`;
}

// ── reconciliation: board vs ground truth ───────────────────────────
//
// Two zero-LLM, deterministic checks against git, the only external view an
// ordna file-storage board has. The `.md` `status:` field is always truth;
// git is the lagging view. See StaleFlag/DivergentFlag below for what each
// check means.

/**
 * Advisory flag: an open task whose id appears in a commit subject — likely
 * shipped-but-open, but possibly just an in-progress/follow-up commit (see the
 * `stale` note above). The `subject` is the evidence to verify against, not a
 * guarantee the work is done.
 */
export interface StaleFlag {
  id: string;
  status: string;
  /** The most recent commit subject that references the id — the signal to verify. */
  subject: string;
}

/** A task whose working-tree `status:` (truth) disagrees with the committed board (HEAD). */
export interface DivergentFlag {
  id: string;
  /** Working-tree status — the truth. */
  status: string;
  /** The lagging status recorded in the committed copy at HEAD. */
  committed: string;
}

export interface ReconcileResult {
  stale: StaleFlag[];
  divergent: DivergentFlag[];
}

/**
 * Run git in `root`, returning stdout, or `undefined` when git exits
 * non-zero — reconciliation degrades to "nothing to report" rather than
 * throwing. stderr is discarded so a missing object never leaks.
 */
function tryGit(root: string, args: readonly string[]): string | undefined {
  try {
    return execFileSync("git", ["-C", root, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return undefined;
  }
}

/**
 * Every `PREFIX-NUMBER` token in a string, prefix-agnostic (T-/MEM-/J-…).
 * Deliberately loose: spurious matches (`UTF-8`, `fable-5`) are harmless because
 * the sweep only keeps tokens that resolve to an actually-open task id.
 */
const ID_IN_TEXT = /\b[A-Za-z][A-Za-z0-9]*-\d+\b/g;

/**
 * Open tasks whose id appears in any commit subject — advisory, deliberately
 * loose (a subject can't reliably distinguish a completion commit from an
 * in-progress one). Empty when `root` is not a git repo.
 */
function staleFromLog(store: TaskStore, open: readonly TaskDoc[]): StaleFlag[] {
  const log = tryGit(store.root, ["log", "--format=%s"]);
  if (log === undefined) return [];
  const openByKey = new Map<string, TaskDoc>();
  for (const doc of open) {
    const key = idKey(doc.meta.id);
    if (key !== undefined) openByKey.set(key, doc);
  }
  // Log is newest-first; the first subject to reference an id wins (dedup by id).
  const flags = new Map<string, StaleFlag>();
  for (const subject of log.split("\n")) {
    for (const token of subject.match(ID_IN_TEXT) ?? []) {
      const key = idKey(token);
      if (key === undefined || flags.has(key)) continue;
      const doc = openByKey.get(key);
      if (doc !== undefined) flags.set(key, { id: doc.meta.id, status: doc.meta.status, subject });
    }
  }
  return [...flags.values()].toSorted((a, b) => compareIds(a.id, b.id));
}

/**
 * Tasks whose on-disk `status:` differs from the committed copy at HEAD.
 * A file absent from HEAD (new, untracked) is not divergence; a copy that
 * fails to parse is skipped.
 */
function divergentFromHead(store: TaskStore): DivergentFlag[] {
  if (!existsSync(store.tasksDir)) return [];
  const flags: DivergentFlag[] = [];
  for (const name of readdirSync(store.tasksDir)) {
    if (!TASK_FILE.test(name)) continue;
    let working: TaskDoc;
    try {
      working = parseTask(readFileSync(join(store.tasksDir, name), "utf8"));
    } catch {
      continue; // corrupt working file — reported as skipped elsewhere
    }
    const rel = relative(store.root, join(store.tasksDir, name));
    const committedText = tryGit(store.root, ["show", `HEAD:./${rel}`]);
    if (committedText === undefined) continue; // not in HEAD → new, not divergent
    let committed: TaskDoc;
    try {
      committed = parseTask(committedText);
    } catch {
      continue;
    }
    if (working.meta.status !== committed.meta.status) {
      flags.push({
        id: working.meta.id,
        status: working.meta.status,
        committed: committed.meta.status,
      });
    }
  }
  return flags.toSorted((a, b) => compareIds(a.id, b.id));
}

/**
 * Reconcile the board against git ground truth. Staleness runs anywhere git
 * history is reachable; divergence only in interop mode (a native store lives
 * under `~/.sypi`, outside the repo, so HEAD says nothing about it).
 */
export function reconcile(store: TaskStore): ReconcileResult {
  const terminal = terminalStatus(store);
  const open = listTasks(store).filter((doc) => doc.meta.status !== terminal);
  return {
    stale: staleFromLog(store, open),
    divergent: store.mode === "interop" ? divergentFromHead(store) : [],
  };
}
