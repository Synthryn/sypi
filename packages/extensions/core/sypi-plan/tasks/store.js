/**
 * Task store — file backend CRUD over ordna's on-disk markdown format. Two
 * homes, auto-detected per repo: `interop` — an existing in-repo task source
 * (`.ordna/config.yaml` or a bare `tasks/` dir), read/written in place; or
 * `native` — per-repo store under product state. Ids
 * are prefix-agnostic (`T-`, `MEM-`, `J-`, …); new tasks use the config's
 * `idPrefix`, every existing prefix is still listed and looked up.
 */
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
import { DEFAULT_CONFIG, findOrdnaRoot, readConfig, resolveTasksDir } from "./config.js";
import { parseTask, serializeTask } from "./frontmatter.js";
import { reconcileStore } from "./reconcile.js";
import { compareIds, idKey } from "./task-id.js";
/** Any task-shaped filename: `<prefix>-<n>.md`, prefix agnostic (T-/MEM-/J-…). */
const TASK_FILE = /^[A-Za-z][A-Za-z0-9]*-\d+\.md$/;
/** Canonical task id: `<PREFIX>-<number>`. Guards writes against traversal. */
const VALID_ID = /^[A-Za-z][A-Za-z0-9]*-\d+$/;
/** Escape a string for safe interpolation into a `RegExp`. */
function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
/** A task leaf is safe only when it is an unlinked regular file. */
function isUnlinkedTaskFile(dir, name) {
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
function hasTaskFiles(dir) {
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
function findBareTasksRoot(startDir) {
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
export function openStore(cwd) {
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
/** Lookup key for a user-supplied id — bare digits take the config's prefix. */
function requestKey(store, id) {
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
export function normalizeId(store, id) {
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
function findTaskFilename(store, id) {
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
/**
 * Read + parse every task file, isolating each in its own try/catch so a
 * single corrupt file is skipped (and reported in `skipped`) instead of
 * hiding the whole board. Docs are sorted by (prefix, id number).
 */
export function listTasksWithDiagnostics(store) {
  if (!existsSync(store.tasksDir)) return { docs: [], skipped: [] };
  const docs = [];
  const skipped = [];
  for (const name of readdirSync(store.tasksDir).toSorted()) {
    if (!TASK_FILE.test(name)) continue;
    if (!isUnlinkedTaskFile(store.tasksDir, name)) {
      skipped.push({ file: name, error: "task file must be an unlinked regular file" });
      continue;
    }
    try {
      docs.push(parseTask(readFileSync(join(store.tasksDir, name), "utf8")));
    } catch (error) {
      skipped.push({ file: name, error: error.message });
    }
  }
  docs.sort((a, b) => compareIds(a.meta.id, b.meta.id));
  return { docs, skipped };
}
/** All well-formed task files (any prefix), parsed, sorted by id; corrupt files skipped. */
export function listTasks(store) {
  return listTasksWithDiagnostics(store).docs;
}
export function readTask(store, id) {
  const name = findTaskFilename(store, id);
  if (name === undefined) throw new Error(`task ${normalizeId(store, id)} not found`);
  return parseTask(readFileSync(join(store.tasksDir, name), "utf8"));
}
function isErrorCode(error, code) {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}
function revalidateTaskDirectory(store) {
  if (store.mode !== "interop") return;
  resolveTasksDir(store.root, relative(store.root, store.tasksDir));
}
let temporaryTaskSequence = 0;
function temporaryTaskPath(path) {
  const sequence = temporaryTaskSequence;
  temporaryTaskSequence += 1;
  return join(dirname(path), `.${basename(path)}.${process.pid}.${sequence}.tmp`);
}
function removeTemporaryTask(path) {
  try {
    unlinkSync(path);
  } catch (error) {
    if (!isErrorCode(error, "ENOENT")) throw error;
  }
}
function replaceTaskFile(store, path, text) {
  let temporary;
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
export function writeTask(store, doc, options = {}) {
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
export function nextId(store) {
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
function assertStatus(store, status) {
  if (!store.config.statuses.includes(status)) {
    throw new Error(`invalid status "${status}" (statuses: ${store.config.statuses.join(", ")})`);
  }
}
const PRIORITIES = ["high", "medium", "low"];
/** Today's date, UTC, as `YYYY-MM-DD` (matches ordna's format). */
export function utcToday() {
  return new Date().toISOString().slice(0, 10);
}
/** ordna's new-task body template. */
export const TEMPLATE_BODY =
  "\n## Goal\n\n## Acceptance Criteria\n\n- [ ]\n\n## Notes\n\n## Progress\n";
export function createTask(store, input, options = {}) {
  const status = input.status ?? store.config.statuses[0] ?? "todo";
  assertStatus(store, status);
  if (input.priority !== undefined && !PRIORITIES.includes(input.priority)) {
    throw new Error(`invalid priority "${input.priority}" (${PRIORITIES.join(" | ")})`);
  }
  const today = utcToday();
  for (;;) {
    const meta = {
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
    const doc = { meta, body: TEMPLATE_BODY };
    try {
      writeTask(store, doc, {
        exclusive: true,
        ...(options.beforeCreate === undefined ? {} : { beforeReplace: options.beforeCreate }),
      });
      return doc;
    } catch (error) {
      if (isErrorCode(error, "EEXIST")) continue;
      throw error;
    }
  }
}
/**
 * Public package seam used by optional planning workflows. Each title becomes
 * one task through the same validated, exclusive-create path as the tool.
 */
export function materializeTasks(cwd, titles, options = {}) {
  const store = openStore(cwd);
  const ids = [];
  const createOptions =
    options.beforeCreate === undefined ? {} : { beforeCreate: options.beforeCreate };
  for (const title of titles) {
    ids.push(
      createTask(
        store,
        options.tags === undefined ? { title } : { title, tags: [...options.tags] },
        createOptions,
      ).meta.id,
    );
  }
  return ids;
}
export function moveTask(store, id, status) {
  assertStatus(store, status);
  const doc = readTask(store, id);
  doc.meta.status = status;
  doc.meta.updated_at = utcToday();
  writeTask(store, doc);
  return doc;
}
export function assignTask(store, id, name) {
  const doc = readTask(store, id);
  doc.meta.assignee = name;
  doc.meta.updated_at = utcToday();
  writeTask(store, doc);
  return doc;
}
export function updateTask(store, id, patch) {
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
export function terminalStatus(store) {
  return store.config.statuses.at(-1) ?? "done";
}
/** Index docs by their canonical id key, so `depends_on` matches regardless of pad/case. */
function indexByKey(docs) {
  const map = new Map();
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
export function blockingDeps(doc, all, terminal) {
  const map = indexByKey(all);
  return doc.meta.depends_on.filter((dep) => {
    const key = idKey(dep);
    if (key === undefined) return false;
    const target = map.get(key);
    return target !== undefined && target.meta.status !== terminal;
  });
}
/** True when any of `doc`'s dependencies are unmet (task hidden until unblocked). */
export function isBlocked(doc, all, store) {
  return blockingDeps(doc, all, terminalStatus(store)).length > 0;
}
export function visibleTasks(store) {
  const { docs, skipped } = listTasksWithDiagnostics(store);
  const terminal = terminalStatus(store);
  const visible = [];
  const blocked = [];
  for (const doc of docs) {
    if (blockingDeps(doc, docs, terminal).length > 0) blocked.push(doc);
    else visible.push(doc);
  }
  return { docs: visible, blocked, skipped };
}
export function buildBoard(store) {
  const { docs, blocked, skipped } = visibleTasks(store);
  const columns = new Map();
  for (const status of store.config.statuses) columns.set(status, []);
  for (const doc of docs) {
    const column = columns.get(doc.meta.status);
    if (column !== undefined) column.push(doc);
    else columns.set(doc.meta.status, [doc]); // status outside config order → own column
  }
  return { statuses: [...columns.keys()], columns, blocked, skipped };
}
/** Subject used when the caller supplies none. */
export const DEFAULT_COMMIT_MESSAGE = "chore(tasks): update";
/** A single git invocation is bounded; a hung index lock must not wedge the turn. */
const GIT_TIMEOUT_MS = 30_000;
/**
 * Stage `tasksDir` and git commit through `exec`. No-op for a native store
 * (lives outside the repo). A non-zero git throws, so a half-staged index is
 * reported rather than read as success.
 */
export async function commitTasks(store, exec, message) {
  if (store.mode === "native") return "native store (outside the repo) — nothing to commit";
  const git = async (args) => {
    const result = await exec("git", ["-C", store.root, ...args], { timeout: GIT_TIMEOUT_MS });
    if (result.code !== 0) {
      const detail = result.stderr.trim() === "" ? `exit ${result.code}` : result.stderr.trim();
      throw new Error(`git ${args[0] ?? ""} failed: ${detail}`);
    }
    return result.stdout;
  };
  await git(["add", "--", store.config.tasksDir]);
  const staged = (await git(["diff", "--cached", "--name-only"])).trim();
  if (staged === "") return "nothing to commit";
  await git(["commit", "-m", message ?? DEFAULT_COMMIT_MESSAGE]);
  return `committed ${staged.split("\n").length} file(s)`;
}
/** Reconcile board against git ground truth. */
export function reconcile(store) {
  const terminal = terminalStatus(store);
  const open = listTasks(store).filter((doc) => doc.meta.status !== terminal);
  return reconcileStore(store, open);
}
