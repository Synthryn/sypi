/**
 * Sizing for every tool_result, so the condensers know when to fire. The count
 * itself is core's, not this domain's — a local chars/4 would disagree with the
 * budget domain about the same bytes.
 */
import { estimateTokens } from "../../core/tokens.ts";

/** Tokens above which a single tool_result is treated as oversized. */
export const OVERSIZED_TOKENS = 1500;

/** Char budget for the char-based middle-out fallback (~OVERSIZED_TOKENS × 4). */
export const OVERSIZED_CHARS = OVERSIZED_TOKENS * 4;

export { estimateTokens };

export interface SizeInfo {
  readonly chars: number;
  readonly tokens: number;
  readonly overBudget: boolean;
}

export function sizeText(text: string, budget: number = OVERSIZED_TOKENS): SizeInfo {
  const tokens = estimateTokens(text);
  return { chars: text.length, tokens, overBudget: tokens > budget };
}
