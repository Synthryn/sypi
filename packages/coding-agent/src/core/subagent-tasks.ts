/**
 * sypi-coding-agent/subagent-tasks — batch orchestration helpers over the task board
 * (collision preview, ticket↔worktree binding + auto-close).
 *
 * This extension may NOT import sypi-tasks. The on-disk task board is a
 * documented markdown-with-frontmatter contract (ordna-compatible), so this
 * reads and writes it directly through its package state paths — never a cross-extension
 * import. Source detection mirrors sypi-tasks/store.ts (`.ordna/config.yaml`
 * → bare `tasks/` → product per-project store) so both see the
 * same board, but the two share no code. Everything here is deterministic and
 * zero-LLM.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { projectStateDir } from "./state-paths.ts";

/** Any task-shaped filename: `<prefix>-<n>.md`, prefix-agnostic (T-/MEM-/J-…). */
const TASK_FILE = /^[A-Za-z][A-Za-z0-9]*-\d+\.md$/;

/** ordna's default status ladder; terminal (done) status is the last entry. */
const DEFAULT_STATUSES = ["todo", "doing", "done"] as const;

const OPEN = "---\n";
const CLOSE = "\n---\n";

/** The resolved task board for a cwd: where files live + its status ladder. */
export interface TaskSource {
  /** Directory holding the `<id>.md` task files. */
  dir: string;
  /** Ordered status ladder; the terminal ("done") status is the last entry. */
  statuses: string[];
}

/** A parsed task file: its id/status plus the raw frontmatter + body slices. */
export interface RawTask {
  id: string;
  status: string;
  /** Frontmatter block text (between the `---` fences), without the fences. */
  fm: string;
  /** Verbatim body after the closing `---`. */
  body: string;
}

// ── source detection (mirrors sypi-tasks/store.ts, no shared code) ───────

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Split a task file into its frontmatter block + body (same rule as parseTask). */
function splitFrontmatter(text: string): { fm: string; body: string } {
  if (!text.startsWith(OPEN)) return { fm: "", body: text };
  const end = text.indexOf(CLOSE, OPEN.length - 1);
  if (end < 0) return { fm: "", body: text };
  return { fm: text.slice(OPEN.length, end), body: text.slice(end + CLOSE.length) };
}

/** Strip surrounding quotes/backticks from a YAML scalar. */
function unquote(raw: string): string {
  const s = raw.trim();
  if (s.length >= 2) {
    const first = s[0];
    if ((first === '"' || first === "'" || first === "`") && s.endsWith(first)) {
      return s.slice(1, -1);
    }
  }
  return s;
}

/** A YAML scalar value for `key` in a small block, or undefined (also undefined
 *  for a block-sequence header like `statuses:` with nothing after the colon). */
function yamlScalar(block: string, key: string): string | undefined {
  const match = new RegExp(`^${escapeRe(key)}:[ \\t]*(.*)$`, "m").exec(block);
  if (match === null) return undefined;
  const raw = (match[1] ?? "").trim();
  if (raw === "" || raw === "|" || raw === ">") return undefined;
  return unquote(raw);
}

/** Split a comma-separated inline list into trimmed, unquoted, non-empty items. */
function splitCsv(inline: string): string[] {
  return inline
    .split(",")
    .map((part) => unquote(part.trim()))
    .filter((part) => part !== "");
}

/**
 * A YAML string list for `key` in a small block — handles the inline `[a, b]`
 * form, a comma scalar (`key: a, b`), and the block-sequence form (`key:` then
 * `  - a` lines). Empty when the key is absent.
 */
function yamlList(block: string, key: string): string[] {
  const lines = block.split("\n");
  const head = new RegExp(`^${escapeRe(key)}:[ \\t]*(.*)$`);
  for (let i = 0; i < lines.length; i++) {
    const match = head.exec(lines[i] ?? "");
    if (match === null) continue;
    const inline = (match[1] ?? "").trim();
    if (inline.startsWith("[") && inline.endsWith("]")) return splitCsv(inline.slice(1, -1));
    if (inline !== "") return splitCsv(inline);
    const items: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const item = /^[ \t]*-[ \t]*(.*)$/.exec(lines[j] ?? "");
      if (item === null) break; // block sequence ends at the first non-item line
      const value = unquote((item[1] ?? "").trim());
      if (value !== "") items.push(value);
    }
    return items;
  }
  return [];
}

/** Read `.ordna/config.yaml`'s tasksDir + statuses (defaults on any failure). */
function readOrdnaConfig(root: string): { tasksDir: string; statuses: string[] } {
  let text: string;
  try {
    text = readFileSync(join(root, ".ordna", "config.yaml"), "utf8");
  } catch {
    return { tasksDir: "tasks", statuses: [...DEFAULT_STATUSES] };
  }
  const statuses = yamlList(text, "statuses");
  return {
    tasksDir: yamlScalar(text, "tasksDir") ?? "tasks",
    statuses: statuses.length > 0 ? statuses : [...DEFAULT_STATUSES],
  };
}

/** True when `dir` holds at least one file that looks AND parses as a task. */
function hasTaskFiles(dir: string): boolean {
  try {
    if (!existsSync(dir)) return false;
    for (const name of readdirSync(dir)) {
      if (!TASK_FILE.test(name)) continue;
      const { fm } = splitFrontmatter(readFileSync(join(dir, name), "utf8"));
      if (yamlScalar(fm, "id") !== undefined && yamlScalar(fm, "status") !== undefined) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** Walk up from `startDir` to the nearest dir with `.ordna/config.yaml`. */
function findOrdnaRoot(startDir: string): string | undefined {
  let dir = resolve(startDir);
  for (;;) {
    if (existsSync(join(dir, ".ordna", "config.yaml"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** Walk up for a bare in-repo `tasks/` dir holding task files. */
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
 * Resolve the task board for `cwd`, in the same order sypi-tasks does:
 * `.ordna/config.yaml`, else a bare `tasks/`, else the native per-repo store
 * under product state. Never throws — an empty native store is a valid first run.
 */
export function resolveTaskSource(cwd: string): TaskSource {
  const ordnaRoot = findOrdnaRoot(cwd);
  if (ordnaRoot !== undefined) {
    const config = readOrdnaConfig(ordnaRoot);
    return { dir: join(ordnaRoot, config.tasksDir), statuses: config.statuses };
  }
  const bareRoot = findBareTasksRoot(cwd);
  if (bareRoot !== undefined) {
    return { dir: join(bareRoot, "tasks"), statuses: [...DEFAULT_STATUSES] };
  }
  return { dir: projectStateDir("tasks", cwd), statuses: [...DEFAULT_STATUSES] };
}

/** Canonical id key: `PREFIX-<number>` (pad/case-agnostic), or undefined. */
function idKey(raw: string): string | undefined {
  const match = /^([A-Za-z][A-Za-z0-9]*)-0*(\d+)$/.exec(raw.trim());
  if (match === null) return undefined;
  return `${(match[1] ?? "").toUpperCase()}-${Number.parseInt(match[2] ?? "0", 10)}`;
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

/** The on-disk path backing an id in `dir`, matched pad/case-agnostically. */
function findTaskFile(dir: string, id: string): string | undefined {
  const key = idKey(id);
  if (key === undefined) return undefined;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return undefined;
  }
  for (const name of names) {
    if (TASK_FILE.test(name) && idKey(name.slice(0, -3)) === key) return join(dir, name);
  }
  return undefined;
}

/** Tasks parsed from a board directory, plus any non-fatal read failures. */
export interface ListTasksResult {
  tasks: RawTask[];
  /** Directory- or file-level read failures; empty on a genuinely empty board. */
  errors: string[];
}

/** Read + parse every task file in `dir` (id from frontmatter, filename fallback).
 *  A directory or per-file read failure is reported in `errors`, not swallowed
 *  into an indistinguishable empty board. */
export function listTasks(dir: string): ListTasksResult {
  const errors: string[] = [];
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (error) {
    const message = error instanceof Error ? error.message : "failed to read task directory";
    errors.push(`tasks: ${message}`);
    return { tasks: [], errors };
  }
  const tasks: RawTask[] = [];
  for (const name of [...names].toSorted()) {
    if (!TASK_FILE.test(name)) continue;
    let text: string;
    try {
      text = readFileSync(join(dir, name), "utf8");
    } catch (error) {
      const message = error instanceof Error ? error.message : "failed to read task file";
      errors.push(`tasks: ${name}: ${message}`);
      continue;
    }
    const { fm, body } = splitFrontmatter(text);
    tasks.push({
      id: yamlScalar(fm, "id") ?? name.slice(0, -3),
      status: yamlScalar(fm, "status") ?? "",
      fm,
      body,
    });
  }
  tasks.sort((a, b) => compareIds(a.id, b.id));
  return { tasks, errors };
}

// ── file-scope derivation + collision analysis ──────────────────────────────────

/** How a ticket's file scope was derived (drives confidence in the preview). */
export type ScopeSource = "declared" | "section" | "heuristic" | "none";

/** A ticket's target file scope for the collision graph. */
export interface TicketScope {
  id: string;
  /** Normalized target files/dir-globs (empty ⇒ unknown scope). */
  files: string[];
  source: ScopeSource;
}

/** Normalize one path token: strip wrappers + leading `./`, keep dir markers. */
function normPath(raw: string): string {
  return unquote(raw.trim()).trim().replace(/^\.\//, "");
}

/** A single whitespace-free path-ish token (not a URL, not prose). */
function isToken(p: string): boolean {
  return p !== "" && !p.includes("://") && /^[\w./\-*@]+$/.test(p);
}

/**
 * Extract normalized path tokens from `text`. Pulls inline-code spans and plain
 * bullet items; `requireSlash` keeps the whole-body heuristic honest (a token
 * must look like a real path, not a `func()` or a bare word).
 */
function extractPaths(text: string, requireSlash: boolean): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string): void => {
    const p = normPath(raw);
    if (!isToken(p) || (requireSlash && !p.includes("/")) || seen.has(p)) return;
    seen.add(p);
    out.push(p);
  };
  for (const match of text.matchAll(/`([^`\n]+)`/g)) add(match[1] ?? "");
  for (const line of text.split("\n")) {
    const bullet = /^[ \t]*[-*][ \t]+(.+?)[ \t]*$/.exec(line);
    if (bullet !== null && !(bullet[1] ?? "").includes("`")) add(bullet[1] ?? "");
  }
  return out;
}

/** The body text under a `## Files|Scope|Target Files|Touches` heading, if any. */
function scopeSection(body: string): string | undefined {
  const heading = /^#{1,6}[ \t]*(files|target files|scope|touches)[ \t]*$/gim;
  const match = heading.exec(body);
  if (match === null) return undefined;
  const rest = body.slice(heading.lastIndex);
  const next = /^#{1,6}[ \t]/m.exec(rest);
  return next === null ? rest : rest.slice(0, next.index);
}

/**
 * Derive a ticket's file scope, most-authoritative first: frontmatter
 * `files:`/`touches:` list, else a `## Files`/`## Scope` body section, else
 * path-like backtick spans; nothing → "none" (flagged, never assumed disjoint).
 */
export function ticketScope(id: string, fm: string, body: string): TicketScope {
  const declared = [...yamlList(fm, "files"), ...yamlList(fm, "touches")]
    .map(normPath)
    .filter(isToken);
  if (declared.length > 0) return { id, files: [...new Set(declared)], source: "declared" };

  const section = scopeSection(body);
  if (section !== undefined) {
    const files = extractPaths(section, false);
    if (files.length > 0) return { id, files, source: "section" };
  }
  const heuristic = extractPaths(body, true);
  if (heuristic.length > 0) return { id, files: heuristic, source: "heuristic" };
  return { id, files: [], source: "none" };
}

/** A directory-prefix form of a token (`a/b/**`, `a/b/*`, `a/b/`), else undefined. */
function dirPrefix(token: string): string | undefined {
  if (token.endsWith("/**")) return token.slice(0, -2);
  if (token.endsWith("/*")) return token.slice(0, -1);
  if (token.endsWith("/")) return token;
  return undefined;
}

/** True when `file` sits at or under the directory `prefix`. */
function underPrefix(file: string, prefix: string): boolean {
  const base = prefix.replace(/\/+$/, "");
  return file === base || file.startsWith(`${base}/`) || file.startsWith(prefix);
}

/** True when two path tokens collide (equal, or one contains the other's dir). */
function overlaps(a: string, b: string): boolean {
  if (a === b) return true;
  const pa = dirPrefix(a);
  if (pa !== undefined && underPrefix(b, pa)) return true;
  const pb = dirPrefix(b);
  if (pb !== undefined && underPrefix(a, pb)) return true;
  return false;
}

/** The (deduped) tokens shared between two scopes — empty ⇒ disjoint. */
function sharedFiles(as: readonly string[], bs: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const a of as) {
    for (const b of bs) {
      if (!overlaps(a, b)) continue;
      const key = a.length <= b.length ? a : b; // report the broader token
      if (!seen.has(key)) {
        seen.add(key);
        out.push(key);
      }
    }
  }
  return out;
}

/** One overlapping ticket pair. */
export interface CollisionPair {
  a: string;
  b: string;
  shared: string[];
}

/** The full deterministic preview handed back to the orchestrator. */
export interface CollisionReport {
  scopes: TicketScope[];
  pairs: CollisionPair[];
  /** Known-scope tickets that overlap nobody — safe to fire in parallel. */
  parallel: string[];
  /** Overlap components (≥2 tickets) that must be serialized; each id-sorted. */
  serialize: string[][];
  /** Unknown-scope tickets — cannot be proven disjoint, so serialize to be safe. */
  unknown: string[];
  /** Board read failures (directory or per-file); empty on a genuinely empty board. */
  errors: string[];
}

/**
 * Compute the file-overlap graph across `scopes` and recommend a
 * serialization: known-scope tickets sharing no files fire in parallel, each
 * overlap component is serialized, unknown-scope tickets are flagged.
 */
export function analyzeCollisions(scopes: readonly TicketScope[]): CollisionReport {
  const known = scopes.filter((s) => s.source !== "none" && s.files.length > 0);
  const unknown = scopes
    .filter((s) => s.source === "none" || s.files.length === 0)
    .map((s) => s.id)
    .toSorted(compareIds);

  const adj = new Map<string, Set<string>>();
  for (const scope of known) adj.set(scope.id, new Set());
  const pairs: CollisionPair[] = [];
  for (let i = 0; i < known.length; i++) {
    const a = known[i];
    if (a === undefined) continue;
    for (let j = i + 1; j < known.length; j++) {
      const b = known[j];
      if (b === undefined) continue;
      const shared = sharedFiles(a.files, b.files);
      if (shared.length === 0) continue;
      pairs.push({ a: a.id, b: b.id, shared });
      adj.get(a.id)?.add(b.id);
      adj.get(b.id)?.add(a.id);
    }
  }

  // Connected components over the overlap edges.
  const parallel: string[] = [];
  const serialize: string[][] = [];
  const visited = new Set<string>();
  for (const scope of known) {
    if (visited.has(scope.id)) continue;
    const component: string[] = [];
    const stack = [scope.id];
    while (stack.length > 0) {
      const node = stack.pop();
      if (node === undefined || visited.has(node)) continue;
      visited.add(node);
      component.push(node);
      for (const neighbor of adj.get(node) ?? []) {
        if (!visited.has(neighbor)) stack.push(neighbor);
      }
    }
    if (component.length === 1 && component[0] !== undefined) parallel.push(component[0]);
    else serialize.push(component.toSorted(compareIds));
  }
  parallel.sort(compareIds);
  serialize.sort((x, y) => compareIds(x[0] ?? "", y[0] ?? ""));

  return { scopes: [...scopes], pairs, parallel, serialize, unknown, errors: [] };
}

/** Build the collision preview for a cwd's board, optionally scoped to `ids`. */
export function collisionReport(cwd: string, ids?: readonly string[]): CollisionReport {
  const source = resolveTaskSource(cwd);
  const { tasks, errors } = listTasks(source.dir);
  const byKey = new Map<string, RawTask>();
  for (const task of tasks) {
    const key = idKey(task.id);
    if (key !== undefined) byKey.set(key, task);
  }
  const selected =
    ids !== undefined && ids.length > 0
      ? ids.map((id): TicketScope => {
          const key = idKey(id);
          const task = key === undefined ? undefined : byKey.get(key);
          // A requested id with no matching task file has genuinely unknown scope.
          return task === undefined
            ? { id, files: [], source: "none" }
            : ticketScope(task.id, task.fm, task.body);
        })
      : tasks.map((task) => ticketScope(task.id, task.fm, task.body));
  return { ...analyzeCollisions(selected), errors };
}

/** Render the collision preview as terminal text for the tool result. */
export function renderCollisionReport(report: CollisionReport): string {
  if (report.scopes.length === 0) {
    return report.errors.length > 0 ? report.errors.join("\n") : "no tasks found to analyze";
  }
  const lines: string[] = [`collision preview — ${report.scopes.length} ticket(s)`];
  if (report.errors.length > 0) lines.push(...report.errors);
  if (report.parallel.length > 0) {
    lines.push(`parallel (disjoint, fire together): ${report.parallel.join(", ")}`);
  }
  if (report.serialize.length > 0) {
    lines.push("serialize (shared files):");
    for (const group of report.serialize) {
      const shared = report.pairs
        .filter((p) => group.includes(p.a) && group.includes(p.b))
        .flatMap((p) => p.shared);
      const files = [...new Set(shared)].join(", ");
      lines.push(`  ${group.join(" → ")}${files === "" ? "" : `  (${files})`}`);
    }
  }
  if (report.unknown.length > 0) {
    lines.push(
      `unknown scope (declare files: in frontmatter, or serialize): ${report.unknown.join(", ")}`,
    );
  }
  if (report.serialize.length === 0 && report.unknown.length === 0 && report.parallel.length > 0) {
    lines.push("no file overlaps — safe to run all in parallel");
  }
  return lines.join("\n");
}

// ── bind a worktree to a ticket, auto-close on a clean merge ───────────────────────

/** Today's date, UTC, as `YYYY-MM-DD` (matches the ordna writer). */
function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Rewrite one scalar `key` value INSIDE the frontmatter block only (format-
 *  preserving — everything else round-trips byte-for-byte). No-op if absent. */
function rewriteFrontmatterScalar(text: string, key: string, value: string): string {
  if (!text.startsWith(OPEN)) return text;
  const end = text.indexOf(CLOSE, OPEN.length - 1);
  if (end < 0) return text;
  const fm = text.slice(OPEN.length, end);
  const re = new RegExp(`^(${escapeRe(key)}:[ \\t]*).*$`, "m");
  if (!re.test(fm)) return text;
  return OPEN + fm.replace(re, `$1${value}`) + text.slice(end);
}

/** Outcome of an auto-close; `note` is always a human-readable one-liner. */
export interface CloseResult {
  ok: boolean;
  note: string;
}

/**
 * Move a ticket to the board's terminal (done) status by rewriting its `.md`
 * status + `updated_at` in place. Missing/unreadable/unwritable ticket ⇒
 * `ok:false` with a reason; an already-terminal ticket ⇒ `ok:true` no-op.
 */
export function closeTicket(cwd: string, ticketId: string): CloseResult {
  const source = resolveTaskSource(cwd);
  const file = findTaskFile(source.dir, ticketId);
  if (file === undefined) return { ok: false, note: `ticket ${ticketId} not found on the board` };
  const terminal = source.statuses.at(-1) ?? "done";
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return { ok: false, note: `ticket ${ticketId} unreadable` };
  }
  const { fm } = splitFrontmatter(text);
  // Report the canonical frontmatter id, not the (possibly lower-cased/padded)
  // string the caller passed in.
  const displayId = yamlScalar(fm, "id") ?? ticketId;
  const current = yamlScalar(fm, "status");
  if (current === terminal) return { ok: true, note: `ticket ${displayId} already ${terminal}` };
  const closed = rewriteFrontmatterScalar(text, "status", terminal);
  // rewriteFrontmatterScalar no-ops on a missing key; claiming success then
  // would leave the board stale while reporting the ticket closed.
  if (closed === text) {
    return { ok: false, note: `ticket ${displayId} has no status field to rewrite` };
  }
  const stamped = rewriteFrontmatterScalar(closed, "updated_at", utcToday());
  try {
    writeFileSync(file, stamped);
  } catch {
    return { ok: false, note: `ticket ${displayId} write failed` };
  }
  return { ok: true, note: `closed ${displayId} (${current ?? "?"} → ${terminal})` };
}
