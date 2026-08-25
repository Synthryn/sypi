/**
 * Source priority table. SyPi-native configuration always wins on name
 * collisions; within external sources project scope beats user scope per
 * harness, and the cross-harness order is fixed by the values below.
 */
import type { CapabilityBase, CapabilityScope, HarnessSourceId } from "./types.ts";

/** Reserved for SyPi-native configuration. The module never scans SyPi roots. */
export const SYPI_NATIVE_PRIORITY = 100;

/** Root-level cwd/mcp.json entries. */
export const MCP_JSON_ROOT_PRIORITY = 85;

/** Project-scope priority per harness; user scope is project minus 5. */
const PROJECT_PRIORITY: Readonly<Record<HarnessSourceId, number>> = {
  claude: 80,
  codex: 70,
  gemini: 60,
  opencode: 55,
  cursor: 50,
  windsurf: 50,
  cline: 40,
  github: 30,
  vscode: 20,
  "mcp-json": MCP_JSON_ROOT_PRIORITY,
};

/**
 * Fixed cross-harness order used as a deterministic tie-break when two items
 * carry the same priority (e.g. cursor and windsurf both 50 at project scope).
 */
export const SOURCE_ORDER: readonly HarnessSourceId[] = [
  "claude",
  "codex",
  "gemini",
  "opencode",
  "cursor",
  "windsurf",
  "cline",
  "github",
  "vscode",
  "mcp-json",
];

export function priorityFor(source: HarnessSourceId, scope: CapabilityScope): number {
  const project = PROJECT_PRIORITY[source];
  if (scope === "project" || source === "mcp-json") return project;
  // project - 5 keeps user scope under the same harness's project scope while
  // staying above the next-lower harness's project scope (user claude 75 > project codex 70).
  return project - 5;
}

export function sourceIndex(source: HarnessSourceId): number {
  const index = SOURCE_ORDER.indexOf(source);
  // SOURCE_ORDER covers every HarnessSourceId; the fallback keeps the sort
  // stable if a future harness is added before its order entry.
  return index === -1 ? SOURCE_ORDER.length : index;
}

/** Deterministic capability ordering: priority desc, source, scope, name. */
export function compareCapabilities(a: CapabilityBase, b: CapabilityBase): number {
  if (a.priority !== b.priority) return b.priority - a.priority;
  const bySource = sourceIndex(a.source) - sourceIndex(b.source);
  if (bySource !== 0) return bySource;
  if (a.scope !== b.scope) return a.scope === "project" ? -1 : 1;
  return a.name.localeCompare(b.name);
}
