/** Task-board integrity, parsed with YAML rather than frontmatter regexes. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDocument } from "yaml";

const TASK_FILE = /^[A-Za-z][A-Za-z0-9]*-\d+\.md$/u;
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u;
const ACCEPTANCE = /^##[ \t]+Acceptance Criteria[ \t]*$/imu;
const HEADING = /^#{1,6}[ \t]/mu;
const TASK_ID = /^[A-Za-z][A-Za-z0-9]*-\d+$/u;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;

type Meta = {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly assignee: string | null;
  readonly priority: string | null;
  readonly tags: readonly string[];
  readonly dependsOn: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly body: string;
};

export type IntegrityFinding =
  | { readonly kind: "invalid-frontmatter"; readonly path: string; readonly detail: string }
  | { readonly kind: "unknown-status"; readonly path: string; readonly status: string }
  | { readonly kind: "unchecked-acceptance"; readonly path: string }
  | { readonly kind: "epic-dependency"; readonly path: string; readonly epic: string };

export interface IntegrityResult {
  readonly findings: readonly IntegrityFinding[];
  readonly liveCount: number;
  readonly archiveCount: number;
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${path}: frontmatter must be a mapping`);
  }
  return value as Record<string, unknown>;
}

function string(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "")
    throw new Error(`${field}: expected string`);
  return value;
}

function nullableString(value: unknown, field: string): string | null {
  if (value === null) return null;
  return string(value, field);
}

function strings(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`${field}: expected string list`);
  }
  return value;
}

function date(value: unknown, field: string): string {
  const parsed = string(value, field);
  if (!ISO_DATE.test(parsed)) throw new Error(`${field}: expected YYYY-MM-DD`);
  const instant = new Date(`${parsed}T00:00:00.000Z`);
  if (Number.isNaN(instant.getTime()) || instant.toISOString().slice(0, 10) !== parsed) {
    throw new Error(`${field}: expected calendar date`);
  }
  return parsed;
}

function parseTask(path: string): Meta {
  const text = readFileSync(path, "utf8");
  const match = FRONTMATTER.exec(text);
  if (match?.[1] === undefined) throw new Error("frontmatter fence missing or unterminated");
  const document = parseDocument(match[1]);
  if (document.errors.length > 0) throw new Error(document.errors[0]?.message ?? "invalid YAML");
  const meta = record(document.toJS(), path);
  const id = string(meta["id"], "id");
  if (!TASK_ID.test(id)) throw new Error("id: expected task identifier");
  const title = string(meta["title"], "title");
  const status = string(meta["status"], "status");
  const assignee = nullableString(meta["assignee"], "assignee");
  const priority = nullableString(meta["priority"], "priority");
  const tags = strings(meta["tags"], "tags");
  const dependsOn = strings(meta["depends_on"], "depends_on");
  const createdAt = date(meta["created_at"], "created_at");
  const updatedAt = date(meta["updated_at"], "updated_at");
  if (updatedAt < createdAt) throw new Error("updated_at: must not precede created_at");
  return {
    id,
    title,
    status,
    assignee,
    priority,
    tags,
    dependsOn,
    createdAt,
    updatedAt,
    body: text.slice(match[0].length),
  };
}

function readStatuses(root: string): readonly string[] {
  const path = join(root, ".ordna", "config.yaml");
  const document = parseDocument(readFileSync(path, "utf8"));
  if (document.errors.length > 0)
    throw new Error(document.errors[0]?.message ?? "invalid board config");
  const config = record(document.toJS(), path);
  const statuses = strings(config["statuses"], "statuses");
  if (statuses.length === 0) throw new Error("statuses: expected non-empty list");
  return statuses;
}

function uncheckedAcceptance(body: string): boolean {
  const match = ACCEPTANCE.exec(body);
  if (match === null) return false;
  const rest = body.slice((match.index ?? 0) + match[0].length);
  const next = HEADING.exec(rest);
  return /^[ \t]*-[ \t]+\[[ \t]\]/mu.test(next === null ? rest : rest.slice(0, next.index));
}

function files(dir: string): readonly string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => TASK_FILE.test(name))
    .toSorted()
    .map((name) => join(dir, name));
}

/** Scans live and archived namespaces separately; duplicate ids across them are valid. */
export function scanTaskIntegrity(root: string): IntegrityResult {
  const statuses = new Set(readStatuses(root));
  const live = files(join(root, "tasks"));
  const archived = files(join(root, "tasks", "archive"));
  const parsed = new Map<string, Meta>();
  const findings: IntegrityFinding[] = [];

  for (const path of [...live, ...archived]) {
    try {
      parsed.set(path, parseTask(path));
    } catch (error: unknown) {
      findings.push({
        kind: "invalid-frontmatter",
        path,
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const epics = new Set(
    [...parsed.values()].filter((task) => task.tags.includes("epic")).map((task) => task.id),
  );
  for (const [path, task] of parsed) {
    if (!statuses.has(task.status))
      findings.push({ kind: "unknown-status", path, status: task.status });
    if (task.status === "done" && uncheckedAcceptance(task.body)) {
      findings.push({ kind: "unchecked-acceptance", path });
    }
    for (const dependency of task.dependsOn) {
      if (epics.has(dependency)) findings.push({ kind: "epic-dependency", path, epic: dependency });
    }
  }
  return {
    findings: findings.toSorted((a, b) =>
      `${a.path}:${a.kind}`.localeCompare(`${b.path}:${b.kind}`),
    ),
    liveCount: live.length,
    archiveCount: archived.length,
  };
}

function format(finding: IntegrityFinding): string {
  switch (finding.kind) {
    case "invalid-frontmatter":
      return `${finding.path}: invalid frontmatter: ${finding.detail}`;
    case "unknown-status":
      return `${finding.path}: status "${finding.status}" is not declared by board config`;
    case "unchecked-acceptance":
      return `${finding.path}: done task has unchecked acceptance criteria`;
    case "epic-dependency":
      return `${finding.path}: depends_on ${finding.epic}, an epic; record membership separately`;
  }
}

function main(): void {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  // The board is gitignored, so an absent one reads as "nothing to report"
  // rather than "no problems"; say so instead of exiting green on no files.
  const tracker = join(root, "tasks");
  if (!existsSync(tracker)) {
    console.error(`task-ids: no tracker at ${tracker} - this checkout carries no board`);
    process.exitCode = 1;
    return;
  }
  const result = scanTaskIntegrity(root);
  for (const finding of result.findings) console.error(format(finding));
  if (result.findings.length > 0) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
