import type { ThinkingLevel } from "@synthryn/sypi-agent-core";
import { getSupportedThinkingLevels, type Api, type Model } from "@synthryn/sypi-ai/compat";
import { THINKING_LEVELS } from "./effort.ts";

const THINKING_LEVEL_ORDER: readonly ThinkingLevel[] = THINKING_LEVELS;

/**
 * Clamp a defaulted thinking level to model capability. The declared default
 * is authoritative: an unsupported level falls to the nearest supported level
 * below it (or "off") instead of escalating to a stronger one, so a fresh
 * session never silently runs hotter than DEFAULT_THINKING_LEVEL.
 */
export function clampDefaultThinkingLevel<TApi extends Api>(
  model: Model<TApi>,
  level: ThinkingLevel,
): ThinkingLevel {
  const available = getSupportedThinkingLevels(model) as ThinkingLevel[];
  if (available.includes(level)) return level;
  const requestedIndex = THINKING_LEVEL_ORDER.indexOf(level);
  for (let i = requestedIndex - 1; i >= 0; i--) {
    const candidate = THINKING_LEVEL_ORDER[i];
    if (available.includes(candidate)) return candidate;
  }
  return "off";
}
