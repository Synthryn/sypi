/** Package-owned roster tool declarations. */
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import { Check } from "typebox/value";
import { getAgentDir } from "../config.ts";
import { parseFrontmatter } from "../utils/frontmatter.ts";
import {
  isSubagentEffortLevel,
  SUBAGENT_EFFORTS,
  type SubagentAgentDef,
  type SubagentEffortLevel,
  type SubagentFallbackStep,
} from "./subagent-facade.ts";
import { lintRosterTools, type ToolsSpec } from "./subagent-roster-policy.ts";
import { SEED_EDITED } from "./subagent-roster-seed.ts";
import { bindDirectory, withRosterLock } from "./subagent-roster-seed-io.ts";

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

/** Anchor a hand edit in the seed sidecar. The roster file is already saved by
 *  the time this runs, so an unusable sidecar must not turn a completed write
 *  into a reported failure — the next seed run re-detects the edit from the
 *  file's hash. */
function anchorEdit(markerPath: string, fileName: string): void {
  if (!regularFile(markerPath)) return;
  try {
    const raw: unknown = JSON.parse(readFileSync(markerPath, "utf8"));
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return;
    writeFileSync(markerPath, `${JSON.stringify({ ...raw, [fileName]: SEED_EDITED }, null, 2)}\n`, {
      encoding: "utf8",
    });
  } catch {
    // Sidecar left as-is; the roster write stands.
  }
}

/** Rewrite one user roster file only when its current contents can be read.
 *  Runs under the roster seed lock that every other writer of this directory
 *  holds, so a concurrent edit or seed run cannot lose either write. */
export function rewriteSubagentRosterFile(
  fileName: string,
  rewrite: (current: string) => string | undefined,
  agentDir = getAgentDir(),
): boolean {
  if (!FILE_NAME.test(fileName)) return false;
  const parent = bindDirectory(join(agentDir, "subagents"));
  if (parent === undefined) return false;
  const rosterDir = join(parent.path, "roster");
  const result = withRosterLock(parent, () => {
    const path = join(rosterDir, fileName);
    if (!regularFile(path)) return false;
    try {
      const next = rewrite(readFileSync(path, "utf8"));
      if (next === undefined) return false;
      writeFileSync(path, next, { encoding: "utf8" });
    } catch {
      return false;
    }
    anchorEdit(join(rosterDir, ".seed-hashes.json"), fileName);
    return true;
  });
  return result.held && result.value;
}

/** Retired user-agent location, kept only so callers/tests can assert it's no
 *  longer part of the load path. */
export function subagentUserAgentsDir(): string {
  return join(getAgentDir(), "agents");
}

/** Typebox gate for one fallback step from outside. */
export const SubagentFallbackStepSchema = Type.Object({
  model: Type.String({ minLength: 1 }),
  provider: Type.Optional(Type.String({ minLength: 1 })),
  effort: Type.Optional(Type.Union(SUBAGENT_EFFORTS.map((level) => Type.Literal(level)))),
});

export function validateSubagentFallbackStep(value: unknown): SubagentFallbackStep | undefined {
  return Check(SubagentFallbackStepSchema, value) ? value : undefined;
}

/** Parse one fallback reference: `provider/model[@effort]`, or a bare alias
 *  like `Terra@medium`. OpenRouter models keep their inner slash. */
export function parseSubagentFallbackRef(raw: string): SubagentFallbackStep | undefined {
  let rest = raw.trim();
  if (rest === "") return undefined;
  let effort: SubagentEffortLevel | undefined;
  const at = rest.lastIndexOf("@");
  if (at > 0) {
    const suffix = rest.slice(at + 1).trim();
    if (isSubagentEffortLevel(suffix)) {
      effort = suffix;
      rest = rest.slice(0, at).trim();
    }
  }
  if (rest === "") return undefined;
  const slash = rest.indexOf("/");
  const step: SubagentFallbackStep =
    slash === -1
      ? { model: rest }
      : { provider: rest.slice(0, slash), model: rest.slice(slash + 1) };
  if (step.model === "" || step.provider === "") return undefined;
  if (effort !== undefined) step.effort = effort;
  return step;
}

const ToolsSpecSchema = Type.Union([
  Type.Array(Type.String()),
  Type.Record(Type.String(), Type.Array(Type.String())),
]);

/** Typebox gate for anything def-shaped from outside (files, stores). */
export const SubagentAgentDefSchema = Type.Object({
  name: Type.String({ minLength: 1 }),
  description: Type.String(),
  tools: Type.Optional(ToolsSpecSchema),
  spawns: Type.Optional(Type.Array(Type.String())),
  delegate: Type.Optional(Type.Boolean()),
  handoffRequired: Type.Optional(Type.Boolean()),
  model: Type.Optional(Type.String()),
  effort: Type.Optional(Type.Union(SUBAGENT_EFFORTS.map((level) => Type.Literal(level)))),
  fallback: Type.Optional(Type.Array(SubagentFallbackStepSchema)),
  prompt: Type.String(),
});

export function validateSubagentAgentDef(value: unknown): SubagentAgentDef | undefined {
  return Check(SubagentAgentDefSchema, value) ? value : undefined;
}

/** Semantic lint of one agent def against the live tool + profile sets (the
 *  "roster doctor"). Never mutates the def — only warns loudly on a typo. */
export function lintSubagentDefinition(
  file: string,
  def: SubagentAgentDef,
  knownTools: ReadonlySet<string> | undefined,
  knownProfiles: ReadonlySet<string>,
  activeProfile?: string,
): string[] {
  return lintRosterTools(file, def.tools, knownTools, knownProfiles, activeProfile);
}
