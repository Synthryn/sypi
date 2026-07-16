/**
 * Task store — file backend CRUD over ordna's on-disk format: markdown task
 * files (frontmatter + body) in `tasksDir`, IDs `<prefix>-<zero-padded N>`,
 * statuses driven by `.ordna/config.yaml`.
 *
 * Adapted from ordna — https://github.com/FreHilm/ordna (MIT).
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findOrdnaRoot, readConfig, type OrdnaConfig } from "./config.ts";
import { parseTask, serializeTask, type TaskDoc, type TaskMeta } from "./frontmatter.ts";

export interface TaskStore {
  root: string;
  config: OrdnaConfig;
  tasksDir: string;
}

/** Open the nearest ordna project at/above `cwd`. */
export function openStore(cwd: string): TaskStore {
  const root = findOrdnaRoot(cwd);
  if (root === undefined) throw new Error("no .ordna/config.yaml found (not an ordna project)");
  const config = readConfig(root);
  return { root, config, tasksDir: join(root, config.tasksDir) };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** `32` / `t-32` / `T-032` → `T-032` (prefix + zero-pad from config). */
export function normalizeId(store: TaskStore, id: string): string {
  const prefix = store.config.idPrefix;
  const match = new RegExp(`^(?:${escapeRegExp(prefix)}-)?(\\d+)$`, "i").exec(id.trim());
  if (match === null) return id.trim();
  const digits = match[1] ?? "";
  return `${prefix}-${Number.parseInt(digits, 10).toString().padStart(store.config.zeroPaddedIds, "0")}`;
}

export function taskPath(store: TaskStore, id: string): string {
  return join(store.tasksDir, `${normalizeId(store, id)}.md`);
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

/**
 * Read + parse every task file, isolating each in its own try/catch so a single
 * corrupt file is skipped (and reported in `skipped`) instead of throwing and
 * hiding the whole board. Docs are sorted by id (filename order). Never throws
 * for a bad file — only for an unreadable tasks dir, which is a real fault.
 */
export function listTasksWithDiagnostics(store: TaskStore): TaskListing {
  if (!existsSync(store.tasksDir)) return { docs: [], skipped: [] };
  const pattern = new RegExp(`^${escapeRegExp(store.config.idPrefix)}-\\d+\\.md$`);
  const docs: TaskDoc[] = [];
  const skipped: SkippedTask[] = [];
  for (const name of readdirSync(store.tasksDir).toSorted()) {
    if (!pattern.test(name)) continue;
    try {
      docs.push(parseTask(readFileSync(join(store.tasksDir, name), "utf8")));
    } catch (error) {
      skipped.push({ file: name, error: (error as Error).message });
    }
  }
  return { docs, skipped };
}

/** All well-formed task files (`<prefix>-N.md`), parsed, sorted by id; corrupt files skipped. */
export function listTasks(store: TaskStore): TaskDoc[] {
  return listTasksWithDiagnostics(store).docs;
}

export function readTask(store: TaskStore, id: string): TaskDoc {
  const path = taskPath(store, id);
  if (!existsSync(path)) throw new Error(`task ${normalizeId(store, id)} not found`);
  return parseTask(readFileSync(path, "utf8"));
}

export function writeTask(store: TaskStore, doc: TaskDoc): void {
  mkdirSync(store.tasksDir, { recursive: true });
  writeFileSync(join(store.tasksDir, `${doc.meta.id}.md`), serializeTask(doc));
}

/** Next free id: max existing number + 1, zero-padded per config. */
export function nextId(store: TaskStore): string {
  const pattern = new RegExp(`^${escapeRegExp(store.config.idPrefix)}-(\\d+)\\.md$`);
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

/** Today's date, UTC, as `YYYY-MM-DD` (matches upstream ordna). */
export function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Upstream ordna's new-task body template. */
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
  const meta: TaskMeta = {
    id: nextId(store),
    title: input.title,
    status,
    assignee: input.assignee ?? null,
    priority: input.priority ?? null,
    tags: input.tags ?? [],
    depends_on: (input.dependsOn ?? []).map((id) => normalizeId(store, id)),
    created_at: today,
    updated_at: today,
  };
  const doc: TaskDoc = { meta, body: TEMPLATE_BODY };
  writeTask(store, doc);
  return doc;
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

/** Stage `tasksDir` and git commit (default message matches upstream). */
export function commitTasks(store: TaskStore, message?: string): string {
  const git = (args: string[]): string =>
    execFileSync("git", ["-C", store.root, ...args], { encoding: "utf8" });
  git(["add", "--", store.config.tasksDir]);
  const staged = git(["diff", "--cached", "--name-only"]).trim();
  if (staged === "") return "nothing to commit";
  git(["commit", "-m", message ?? "chore(tasks): update"]);
  return `committed ${staged.split("\n").length} file(s)`;
}
