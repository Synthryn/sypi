import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getAgentDir } from "../config.ts";
import { parseFrontmatter } from "../utils/frontmatter.ts";
import { rosterKnownTools } from "./subagent-roster-policy.ts";

type ToolsSpec = readonly string[] | Readonly<Record<string, readonly string[]>>;

function isToolList(spec: ToolsSpec): spec is readonly string[] {
  return Array.isArray(spec);
}

export interface RosterInspection {
  readonly agents: number;
  readonly issues: readonly string[];
}

export interface RosterInspectionOptions {
  readonly activeProfile: string;
  readonly profileNames: readonly string[];
  readonly toolNames?: readonly string[];
  readonly agentDir?: string;
  readonly bundledRosterDir?: string;
}

function asList(value: unknown): readonly string[] | undefined {
  if (Array.isArray(value)) {
    const items = value.map((item) => String(item).trim()).filter((item) => item !== "");
    return items.length === 0 ? undefined : items;
  }
  if (typeof value !== "string") return undefined;
  const items = value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
  return items.length === 0 ? undefined : items;
}

function toolsSpec(value: unknown): ToolsSpec | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return asList(value);
  const byProfile: Record<string, readonly string[]> = {};
  for (const [profile, raw] of Object.entries(value)) {
    const tools = asList(raw);
    if (tools !== undefined) byProfile[profile] = tools;
  }
  return Object.keys(byProfile).length === 0 ? undefined : byProfile;
}

function resolvedTools(spec: ToolsSpec, profile: string): readonly string[] {
  return isToolList(spec) ? spec : (spec[profile] ?? spec["base"] ?? []);
}

function loadRoster(directories: readonly string[]): ReadonlyMap<string, ToolsSpec | undefined> {
  const definitions = new Map<string, ToolsSpec | undefined>();
  for (const directory of directories) {
    let entries: string[];
    try {
      entries = readdirSync(directory).toSorted();
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.endsWith(".md")) continue;
      try {
        const { frontmatter } = parseFrontmatter(readFileSync(join(directory, entry), "utf8"));
        const name =
          typeof frontmatter["name"] === "string" && frontmatter["name"] !== ""
            ? frontmatter["name"]
            : entry.slice(0, -".md".length);
        definitions.set(name, toolsSpec(frontmatter["tools"]));
      } catch {
        continue;
      }
    }
  }
  return definitions;
}

/** Inspect roster files without seeding, writing, or changing session routing. */
export function inspectAgentRoster(options: RosterInspectionOptions): RosterInspection {
  const agentDir = options.agentDir ?? getAgentDir();
  const bundledRosterDir = options.bundledRosterDir ?? getBundledRosterDir();
  const definitions = loadRoster([bundledRosterDir, join(agentDir, "subagents", "roster")]);
  const knownTools =
    options.toolNames === undefined ? undefined : rosterKnownTools(options.toolNames);
  const knownProfiles = new Set<string>([...options.profileNames, options.activeProfile]);
  const issues: string[] = [];
  for (const [name, spec] of definitions) {
    if (spec === undefined) continue;
    if (!isToolList(spec)) {
      for (const profile of Object.keys(spec)) {
        if (profile !== "base" && !knownProfiles.has(profile)) {
          issues.push(`roster: ${name}.md — unknown profile "${profile}"`);
        }
      }
    }
    for (const tool of resolvedTools(spec, options.activeProfile)) {
      if (knownTools !== undefined && !knownTools.has(tool)) {
        issues.push(`roster: ${name}.md — unknown tool "${tool}"`);
      }
    }
  }
  return { agents: definitions.size, issues: issues.toSorted() };
}

/** Directory containing the host-owned bundled roster for read-only consumers. */
export function getBundledRosterDir(): string {
  return resolveBundledRosterDir(import.meta.url, process.execPath);
}

/** Resolve package assets first, then the compiled binary's sidecar layout. */
export function resolveBundledRosterDir(moduleUrl: string, executablePath: string): string {
  const packageAssets = fileURLToPath(new URL("./agents/", moduleUrl));
  if (existsSync(packageAssets)) return packageAssets;
  const binaryAssets = join(dirname(executablePath), "agents");
  return existsSync(binaryAssets) ? binaryAssets : packageAssets;
}
