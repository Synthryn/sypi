import type { ModelsConfig } from "../../config/domains/models.ts";
import { fill } from "../../text/template.ts";
import type { ModelEntry } from "../../runtime/models.ts";

/** Reasoning levels from least to most; a level the list does not know counts as above them. */
const LEVEL_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

/** The most intelligent level a model takes: its top reasoning effort, or thinking when that is all it has. */
function intelligenceLevel(entry: ModelEntry, config: ModelsConfig): string | undefined {
  const rank = (effort: string): number => {
    const at = LEVEL_ORDER.indexOf(effort);
    return at < 0 ? LEVEL_ORDER.length : at;
  };
  const top = entry.efforts.reduce<string | undefined>(
    (best, effort) => (best === undefined || rank(effort) > rank(best) ? effort : best),
    undefined,
  );
  if (top !== undefined) return top;
  return entry.thinking.includes("on") ? config.intelligenceThinking : undefined;
}

/** The intelligence badge of a model, or nothing when its data names no level. */
export function intelligenceBadge(entry: ModelEntry, config: ModelsConfig): string {
  const level = intelligenceLevel(entry, config);
  return level === undefined ? "" : fill(config.intelligenceBadge, { level });
}
