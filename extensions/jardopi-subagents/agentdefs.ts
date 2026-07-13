/**
 * jardopi-subagents/agentdefs — markdown + frontmatter agent definitions (F2).
 *
 * An agent def is a `.md` file: YAML-ish frontmatter (`name, description, tools,
 * permissions, model`) then a body that is the agent's system prompt. User defs
 * live in `jardopi/agents/`, project defs in `.pi/jardopi/agents/` and win on
 * name collision. Parsing is pure and dependency-free (a tiny frontmatter
 * subset — no YAML dep, per L7): scalars, inline `[a, b]` lists, and `- item`
 * block lists.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface AgentDef {
  name: string;
  description: string;
  tools?: string[];
  /** Named permission ruleset this agent runs under. */
  permissions?: string;
  model?: string;
  /** The body of the file — the agent's system prompt. */
  prompt: string;
}

function parseScalarOrList(value: string): string | string[] {
  const trimmed = value.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return trimmed
      .slice(1, -1)
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  return trimmed.replace(/^["']|["']$/g, "");
}

interface Frontmatter {
  fields: Map<string, string | string[]>;
  body: string;
}

function splitFrontmatter(text: string): Frontmatter {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return { fields: new Map(), body: normalized };
  const end = normalized.indexOf("\n---", 4);
  if (end === -1) return { fields: new Map(), body: normalized };
  const header = normalized.slice(4, end);
  const body = normalized.slice(end + 4).replace(/^\n/, "");
  const fields = new Map<string, string | string[]>();
  const lines = header.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const match = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (match?.[1] === undefined) continue;
    const key = match[1];
    const rawValue = match[2] ?? "";
    if (rawValue.trim() === "") {
      // Possible block list on the following `- item` lines.
      const items: string[] = [];
      while (i + 1 < lines.length && /^\s*-\s+/.test(lines[i + 1] ?? "")) {
        items.push((lines[i + 1] ?? "").replace(/^\s*-\s+/, "").trim());
        i += 1;
      }
      fields.set(key, items.length > 0 ? items : "");
    } else {
      fields.set(key, parseScalarOrList(rawValue));
    }
  }
  return { fields, body };
}

function asString(value: string | string[] | undefined): string | undefined {
  if (typeof value === "string") return value === "" ? undefined : value;
  return undefined;
}

function asList(value: string | string[] | undefined): string[] | undefined {
  if (Array.isArray(value)) return value;
  if (typeof value === "string" && value !== "") return [value];
  return undefined;
}

/** Parse one agent def; falls back to `fallbackName` when frontmatter omits it. */
export function parseAgentDef(text: string, fallbackName: string): AgentDef {
  const { fields, body } = splitFrontmatter(text);
  const tools = asList(fields.get("tools"));
  const permissions = asString(fields.get("permissions"));
  const model = asString(fields.get("model"));
  const def: AgentDef = {
    name: asString(fields.get("name")) ?? fallbackName,
    description: asString(fields.get("description")) ?? "",
    prompt: body.trim(),
  };
  if (tools !== undefined) def.tools = tools;
  if (permissions !== undefined) def.permissions = permissions;
  if (model !== undefined) def.model = model;
  return def;
}

function readDefsFrom(dir: string): Map<string, AgentDef> {
  const defs = new Map<string, AgentDef>();
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return defs;
  }
  for (const entry of entries) {
    if (!entry.endsWith(".md")) continue;
    try {
      const def = parseAgentDef(readFileSync(join(dir, entry), "utf8"), entry.replace(/\.md$/, ""));
      defs.set(def.name, def);
    } catch {
      continue;
    }
  }
  return defs;
}

/** Load user defs then project defs; project defs override on name collision. */
export function loadAgentDefs(
  userDir: string,
  projectDir: string | undefined,
): Map<string, AgentDef> {
  const merged = readDefsFrom(userDir);
  if (projectDir !== undefined) {
    for (const [name, def] of readDefsFrom(projectDir)) merged.set(name, def);
  }
  return merged;
}
