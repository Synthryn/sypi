import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import type { MessagesResult } from "../providers/_dialects/messages.ts";

/**
 * Anthropic on-demand compaction (beta `compact-2026-09-04`): the same summary request with
 * `compaction: {type: "summarize"}`, answered by a `compaction` content block holding the summary.
 */
export const nativeCompactionBody = (body: ControlObject): ControlObject => ({
  ...body,
  compaction: { type: "summarize" },
});

/** The summary a completed native reply carries; anything else is a native failure the caller falls back from. */
export function nativeSummaryText(response: MessagesResult): string | undefined {
  if (response.status !== "completed") return undefined;
  const content = (response.message as { readonly content?: ControlValue } | null)?.content;
  if (!Array.isArray(content)) return undefined;
  for (const block of content) {
    if (block === null || typeof block !== "object" || Array.isArray(block)) continue;
    const { type, content: summary } = block as Record<string, ControlValue | undefined>;
    if (type === "compaction" && typeof summary === "string" && summary.trim() !== "")
      return summary;
  }
  return undefined;
}
