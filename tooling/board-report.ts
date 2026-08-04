/**
 * Deterministic local-board facts. This reads task frontmatter only; it never
 * changes a task. Callers may choose an ignored receipt path when they need a
 * durable scheduling snapshot.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseYamlBlock,
  type YamlValue,
} from "../packages/extensions/core/sypi-plan/tasks/yaml.ts";

const TASK_FILE = /^T-\d+\.md$/;
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/;
const STATUSES = ["blocked", "backlog", "todo", "doing", "done"] as const;

export type BoardStatus = (typeof STATUSES)[number];

type TaskFact = {
  readonly id: string;
  readonly status: BoardStatus;
  readonly dependsOn: readonly string[];
};

export type DependencyHold = {
  readonly id: string;
  readonly unmetDependencies: readonly string[];
};

export type BoardStatusReport = {
  readonly schema_revision: 2;
  readonly source_glob: "T-*.md";
  readonly source_file_count: number;
  readonly source_receipt: {
    readonly algorithm: "sha256 of sorted file sha256 records";
    readonly value: string;
  };
  readonly status_counts: Readonly<Record<BoardStatus, number>>;
  readonly schedule: {
    readonly ready: readonly string[];
    readonly dependency_held: readonly DependencyHold[];
    readonly active: readonly string[];
    readonly owner_or_external_held: readonly string[];
    readonly backlog: readonly string[];
    readonly done: readonly string[];
  };
};

function scalar(record: Record<string, YamlValue>, key: string): string {
  const value = record[key];
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  throw new Error(`board report: ${key} must be a scalar`);
}

function list(record: Record<string, YamlValue>, key: string): string[] {
  const value = record[key];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error(`board report: ${key} must be a list`);
  return value.map((item) => String(item));
}

function parseFact(file: string, text: string): TaskFact {
  const match = FRONTMATTER.exec(text);
  const frontmatter = match?.[1];
  if (frontmatter === undefined) throw new Error(`board report: ${file} has no frontmatter`);
  const record = parseYamlBlock(frontmatter);
  const id = scalar(record, "id");
  const status = scalar(record, "status");
  if (!STATUSES.includes(status as BoardStatus)) {
    throw new Error(`board report: ${file} has unknown status ${JSON.stringify(status)}`);
  }
  return { id, status: status as BoardStatus, dependsOn: list(record, "depends_on") };
}

function receipt(files: readonly { readonly name: string; readonly text: string }[]): string {
  const records = files
    .map(({ name, text }) => `${createHash("sha256").update(text).digest("hex")}  ${name}\n`)
    .toSorted();
  return createHash("sha256").update(records.join("")).digest("hex");
}

/** Build current board facts from one task directory without writing anything. */
export function buildBoardStatusReport(tasksDir: string): BoardStatusReport {
  const dir = resolve(tasksDir);
  if (!existsSync(dir)) throw new Error(`board report: task directory not found: ${dir}`);
  const files = readdirSync(dir)
    .filter((name) => TASK_FILE.test(name))
    .toSorted()
    .map((name) => ({ name, text: readFileSync(join(dir, name), "utf8") }));
  const facts = files.map(({ name, text }) => parseFact(name, text));
  const byId = new Map(facts.map((fact) => [fact.id, fact]));
  const status_counts: Record<BoardStatus, number> = {
    blocked: 0,
    backlog: 0,
    todo: 0,
    doing: 0,
    done: 0,
  };
  const ready: string[] = [];
  const dependency_held: DependencyHold[] = [];
  const active: string[] = [];
  const owner_or_external_held: string[] = [];
  const backlog: string[] = [];
  const done: string[] = [];

  for (const fact of facts) {
    status_counts[fact.status] += 1;
    switch (fact.status) {
      case "todo": {
        const unmetDependencies = fact.dependsOn.filter((id) => {
          const dependency = byId.get(id);
          return dependency !== undefined && dependency.status !== "done";
        });
        if (unmetDependencies.length === 0) ready.push(fact.id);
        else dependency_held.push({ id: fact.id, unmetDependencies });
        break;
      }
      case "doing":
        active.push(fact.id);
        break;
      case "blocked":
        owner_or_external_held.push(fact.id);
        break;
      case "backlog":
        backlog.push(fact.id);
        break;
      case "done":
        done.push(fact.id);
        break;
    }
  }

  return {
    schema_revision: 2,
    source_glob: "T-*.md",
    source_file_count: files.length,
    source_receipt: { algorithm: "sha256 of sorted file sha256 records", value: receipt(files) },
    status_counts,
    schedule: { ready, dependency_held, active, owner_or_external_held, backlog, done },
  };
}

function usage(): string {
  return "usage: tsx tooling/tasks/board-report.ts --tasks-dir <dir> [--output <report.json>]";
}

function argument(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
}

export function run(argv: readonly string[]): void {
  const tasksDir = argument(argv, "--tasks-dir");
  const output = argument(argv, "--output");
  if (tasksDir === undefined || tasksDir === "" || (output !== undefined && output === "")) {
    throw new Error(usage());
  }
  const report = buildBoardStatusReport(tasksDir);
  const rendered = `${JSON.stringify(report, null, 2)}\n`;
  if (output === undefined) process.stdout.write(rendered);
  else writeFileSync(resolve(output), rendered);
}

const isEntrypoint =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  try {
    run(process.argv.slice(2));
  } catch (error: unknown) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
