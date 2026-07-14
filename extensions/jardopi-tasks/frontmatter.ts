/**
 * Task markdown ↔ typed doc. Frontmatter is YAML between `---` delimiters;
 * the body (everything after the closing `---`) is kept verbatim so files
 * round-trip byte-for-byte with ordna's writer (fixed key order, block
 * sequences, `[]` when empty, `null` when unset).
 *
 * Format adapted from ordna — https://github.com/FreHilm/ordna (MIT).
 */
import { parseYamlBlock, renderScalarLine, serializeScalar, type YamlValue } from "./yaml.ts";

export interface TaskMeta {
  id: string;
  title: string;
  status: string;
  assignee: string | null;
  priority: string | null;
  tags: string[];
  depends_on: string[];
  created_at: string;
  updated_at: string;
}

export interface TaskDoc {
  meta: TaskMeta;
  /** Verbatim text after the closing `---\n` (usually starts with `\n## Goal`). */
  body: string;
}

function scalarString(record: Record<string, YamlValue>, key: string): string {
  const value = record[key];
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  throw new Error(`task frontmatter: missing/invalid "${key}"`);
}

function scalarOrNull(record: Record<string, YamlValue>, key: string): string | null {
  const value = record[key];
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) throw new Error(`task frontmatter: invalid "${key}"`);
  return String(value);
}

function stringList(record: Record<string, YamlValue>, key: string): string[] {
  const value = record[key];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error(`task frontmatter: "${key}" is not a list`);
  return value.map((item) => String(item));
}

const OPEN = "---\n";
const CLOSE = "\n---\n";

export function parseTask(text: string): TaskDoc {
  if (!text.startsWith(OPEN)) throw new Error("task file: missing frontmatter");
  const end = text.indexOf(CLOSE, OPEN.length - 1);
  if (end < 0) throw new Error("task file: unterminated frontmatter");
  const record = parseYamlBlock(text.slice(OPEN.length, end));
  const meta: TaskMeta = {
    id: scalarString(record, "id"),
    title: scalarString(record, "title"),
    status: scalarString(record, "status"),
    assignee: scalarOrNull(record, "assignee"),
    priority: scalarOrNull(record, "priority"),
    tags: stringList(record, "tags"),
    depends_on: stringList(record, "depends_on"),
    created_at: scalarString(record, "created_at"),
    updated_at: scalarString(record, "updated_at"),
  };
  return { meta, body: text.slice(end + CLOSE.length) };
}

function sequence(key: string, items: string[]): string[] {
  if (items.length === 0) return [`${key}: []`];
  return [`${key}:`, ...items.map((item) => `  - ${serializeScalar(item)}`)];
}

export function serializeTask(doc: TaskDoc): string {
  const meta = doc.meta;
  const lines = [
    "---",
    renderScalarLine("id", meta.id),
    renderScalarLine("title", meta.title),
    renderScalarLine("status", meta.status),
    renderScalarLine("assignee", meta.assignee),
    renderScalarLine("priority", meta.priority),
    ...sequence("tags", meta.tags),
    ...sequence("depends_on", meta.depends_on),
    renderScalarLine("created_at", meta.created_at),
    renderScalarLine("updated_at", meta.updated_at),
    "---",
  ];
  return `${lines.join("\n")}\n${doc.body}`;
}
