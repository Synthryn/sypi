/** jardopi-drift/detour — the deterministic, zero-LLM detour counter. */

const READ_SEARCH_TOOLS: ReadonlySet<string> = new Set([
  "read",
  "grep",
  "glob",
  "list",
  "list_dir",
  "find",
  "search",
  "codebase_search",
  "code_intel",
  "view",
]);

const MUTATION_TOOLS: ReadonlySet<string> = new Set(["edit", "write", "ast_edit", "apply_patch"]);

export type DetourEffect = "increment" | "reset" | "ignore";

/**
 * `ast_edit` only resets on an actual `op:"apply"` — its search/preview ops are
 * navigation, so they count as reads instead of clearing the drift signal.
 */
export function classifyTool(toolName: string, input: Record<string, unknown>): DetourEffect {
  if (toolName === "ast_edit") return input["op"] === "apply" ? "reset" : "increment";
  if (MUTATION_TOOLS.has(toolName)) return "reset";
  if (READ_SEARCH_TOOLS.has(toolName)) return "increment";
  return "ignore";
}

/** In-memory per session — no persistence, no LLM (L3). */
export class DetourCounter {
  private count = 0;

  record(toolName: string, input: Record<string, unknown>): DetourEffect {
    const effect = classifyTool(toolName, input);
    if (effect === "increment") this.count += 1;
    else if (effect === "reset") this.count = 0;
    return effect;
  }

  get value(): number {
    return this.count;
  }

  crossed(threshold: number): boolean {
    return this.count >= threshold;
  }
}

export function detourNudge(count: number): string {
  return (
    `drift check: ${count} reads/searches since your last edit and no change committed. ` +
    "Restate the plan (what you're about to change and why), or ask the user a clarifying " +
    "question if the task is ambiguous — don't keep exploring on an unstated assumption."
  );
}
