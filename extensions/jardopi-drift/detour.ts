/**
 * jardopi-drift/detour — the deterministic, zero-LLM detour counter.
 *
 * Count read/search tool calls since the last edit. Past a threshold the agent
 * is spelunking without committing to a plan — the classic "lost in the codebase"
 * drift. We surface a soft nudge to restate the plan or ask, appended in-context
 * to the offending read's own result (no turn injection, no LLM, no spawn).
 *
 * An edit/write resets the counter: real progress clears the "am I lost?" signal.
 */

/** Tools that count as reading/searching the codebase (increment the counter). */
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

/** Tools that commit a change (reset the counter). */
const MUTATION_TOOLS: ReadonlySet<string> = new Set(["edit", "write", "ast_edit", "apply_patch"]);

/** What a tool call did to the detour count. */
export type DetourEffect = "increment" | "reset" | "ignore";

/**
 * Classify a tool call's effect on the detour counter. `ast_edit` only resets on
 * an actual `op:"apply"` — its search/preview ops are navigation, so they count
 * as reads instead of clearing the drift signal.
 */
export function classifyTool(toolName: string, input: Record<string, unknown>): DetourEffect {
  if (toolName === "ast_edit") return input["op"] === "apply" ? "reset" : "increment";
  if (MUTATION_TOOLS.has(toolName)) return "reset";
  if (READ_SEARCH_TOOLS.has(toolName)) return "increment";
  return "ignore";
}

/**
 * The running count of read/search calls since the last edit. Deterministic and
 * in-memory (per session) — no persistence, no LLM. `record` returns the effect
 * so the caller can decide whether the threshold was just crossed.
 */
export class DetourCounter {
  private count = 0;

  /** Apply a tool call; returns how it affected the count. */
  record(toolName: string, input: Record<string, unknown>): DetourEffect {
    const effect = classifyTool(toolName, input);
    if (effect === "increment") this.count += 1;
    else if (effect === "reset") this.count = 0;
    return effect;
  }

  /** Reads/searches accumulated since the last edit. */
  get value(): number {
    return this.count;
  }

  /** Is the counter at or past `threshold`? */
  crossed(threshold: number): boolean {
    return this.count >= threshold;
  }
}

/** The soft nudge appended to a read's result once the detour threshold is crossed. */
export function detourNudge(count: number): string {
  return (
    `drift check: ${count} reads/searches since your last edit and no change committed. ` +
    "Restate the plan (what you're about to change and why), or ask the user a clarifying " +
    "question if the task is ambiguous — don't keep exploring on an unstated assumption."
  );
}
