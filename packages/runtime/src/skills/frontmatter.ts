import { yaml } from "./yaml-lazy.ts";

/**
 * The one front-matter reader for skills, agent role files and command files, in the runtime and the
 * client. Front matter is untrusted data: the core schema only, bounded aliases, no custom tags.
 */
export interface FrontmatterFields {
  readonly fields: ReadonlyMap<string, unknown>;
  /** Why the block is not valid YAML; `fields` then holds its plain `key: value` lines. */
  readonly error?: string;
}

export interface Frontmatter extends FrontmatterFields {
  /** What follows the closing `---`. */
  readonly body: string;
}

const BLOCK = /^---\r?\n(?:([\s\S]*?)\r?\n)??---[ \t]*(?:\r?\n|$)/u;
const MAX_ALIAS_COUNT = 16;

/** Hand-written files often hold a bare `: ` in a value; their plain lines still say what they meant. */
function plainLines(block: string): Map<string, string> {
  const fields = new Map<string, string>();
  for (const line of block.split(/\r?\n/u)) {
    const pair = /^([A-Za-z0-9_-]+):\s*(.*?)\s*$/u.exec(line);
    if (pair?.[1] !== undefined && pair[2] !== undefined)
      fields.set(pair[1], pair[2].replace(/^(["'])(.*)\1$/u, "$2"));
  }
  return fields;
}

export function readFrontmatterFields(block: string): FrontmatterFields {
  let error: string;
  try {
    const document = yaml().parseDocument(block, {
      version: "1.2",
      schema: "core",
      uniqueKeys: true,
      strict: true,
      logLevel: "error",
    });
    // Warnings include unresolved custom tags, which are not safe to read as plain data.
    const problem = document.errors[0] ?? document.warnings[0];
    if (problem === undefined) {
      const value: unknown = document.toJS({ mapAsMap: true, maxAliasCount: MAX_ALIAS_COUNT });
      if (value === null) return { fields: new Map() };
      if (value instanceof Map) return { fields: value as Map<string, unknown> };
      error = "front matter is not a list of fields";
    } else error = problem.message.split("\n", 1)[0] ?? "invalid YAML";
  } catch (caught) {
    error = caught instanceof Error ? (caught.message.split("\n", 1)[0] ?? "") : "invalid YAML";
  }
  return { fields: plainLines(block), error: error.replace(/:$/u, "").slice(0, 200) };
}

/** `undefined` when the document does not open with a `---` block. */
export function parseFrontmatter(document: string): Frontmatter | undefined {
  const match = BLOCK.exec(document);
  if (!match) return undefined;
  return {
    ...readFrontmatterFields(match[1] ?? ""),
    body: document.slice(match[0].length),
  };
}

/** A field written as text, a number or a boolean; `""` for anything else. */
export function frontmatterText(value: unknown): string {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
    ? String(value).trim()
    : "";
}

/** A field written as a YAML list or as comma-separated text. */
export function frontmatterList(value: unknown): string[] {
  const items = Array.isArray(value) ? value : frontmatterText(value).split(",");
  return items.map(frontmatterText).filter(Boolean);
}
