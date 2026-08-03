/** Package-owned roster tool declarations. */
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "../config.ts";
import { parseFrontmatter } from "../utils/frontmatter.ts";
import type { ToolsSpec } from "./subagent-roster-policy.ts";

const FILE_NAME = /^[a-z0-9][a-z0-9_-]*\.md$/u;

function regularFile(path: string): boolean {
  try {
    const stat = lstatSync(path);
    return stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1;
  } catch {
    return false;
  }
}

function list(value: unknown): string[] | undefined {
  if (Array.isArray(value)) {
    const items = value.filter((item): item is string => typeof item === "string" && item !== "");
    return items.length === 0 ? undefined : items;
  }
  if (typeof value !== "string") return undefined;
  const items = value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
  return items.length === 0 ? undefined : items;
}

/** Parse a roster `tools:` declaration. */
export function parseSubagentRosterTools(text: string): ToolsSpec | undefined {
  const value = parseFrontmatter(text).frontmatter["tools"];
  if (typeof value !== "object" || value === null || Array.isArray(value)) return list(value);
  const byProfile: Record<string, string[]> = {};
  for (const [profile, raw] of Object.entries(value)) {
    const tools = list(raw);
    if (tools !== undefined) byProfile[profile] = tools;
  }
  return Object.keys(byProfile).length === 0 ? undefined : byProfile;
}

function sameTools(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && b.every((item) => new Set(a).has(item));
}
const line = (key: string, items: readonly string[]): string =>
  items.length === 0 ? `${key}:` : `${key}: ${items.join(", ")}`;
function serializeTools(value: ToolsSpec): string[] {
  if (Array.isArray(value)) return [line("tools", value)];
  return ["tools:", ...Object.entries(value).map(([key, items]) => `  ${line(key, items)}`)];
}

/** Rewrite only the roster frontmatter's `tools:` declaration. */
export function rewriteSubagentRosterTools(
  text: string,
  profile: string,
  tools: readonly string[],
): string | undefined {
  if (!text.startsWith("---\n")) return undefined;
  const close = text.indexOf("\n---", 4);
  if (close === -1) return undefined;
  let current: ToolsSpec | undefined;
  try {
    current = parseSubagentRosterTools(text);
  } catch {
    return undefined;
  }
  const editingBase = profile === "personal";
  let next: ToolsSpec;
  if (current !== undefined && !Array.isArray(current))
    next = { ...current, [editingBase ? "base" : profile]: [...tools] };
  else if (editingBase) next = [...tools];
  else {
    const base = Array.isArray(current) ? current : [];
    next = sameTools(base, tools) ? [...base] : { base: [...base], [profile]: [...tools] };
  }
  const frontmatter = text.slice(4, close).split("\n");
  const after = text.slice(close + 4);
  const first = frontmatter.findIndex((entry) => /^tools\s*:/.test(entry));
  const serialized = serializeTools(next);
  if (first === -1) return `---\n${[...frontmatter, ...serialized].join("\n")}\n---${after}`;
  let end = first + 1;
  while (end < frontmatter.length && /^\s+/.test(frontmatter[end] ?? "")) end += 1;
  return `---\n${[...frontmatter.slice(0, first), ...serialized, ...frontmatter.slice(end)].join("\n")}\n---${after}`;
}

/** Read one user roster file. */
export function readSubagentRosterFile(
  fileName: string,
  agentDir = getAgentDir(),
): string | undefined {
  if (!FILE_NAME.test(fileName)) return undefined;
  const path = join(agentDir, "subagents", "roster", fileName);
  if (!regularFile(path)) return undefined;
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** Rewrite one user roster file only when its current contents can be read. */
export function rewriteSubagentRosterFile(
  fileName: string,
  rewrite: (current: string) => string | undefined,
  agentDir = getAgentDir(),
): boolean {
  if (!FILE_NAME.test(fileName)) return false;
  const path = join(agentDir, "subagents", "roster", fileName);
  if (!regularFile(path)) return false;
  try {
    const next = rewrite(readFileSync(path, "utf8"));
    if (next === undefined) return false;
    writeFileSync(path, next, { encoding: "utf8" });
    const markerPath = join(agentDir, "subagents", "roster", ".seed-hashes.json");
    if (regularFile(markerPath)) {
      const raw: unknown = JSON.parse(readFileSync(markerPath, "utf8"));
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false;
      writeFileSync(markerPath, `${JSON.stringify({ ...raw, [fileName]: "edited" }, null, 2)}\n`, {
        encoding: "utf8",
      });
    }
    return true;
  } catch {
    return false;
  }
}
