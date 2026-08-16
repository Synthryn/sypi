/**
 * Context compaction for long sessions.
 *
 * This module keeps the historical public compaction exports together while
 * delegating context accounting, preparation, and summarization to focused siblings.
 */

import type { StreamFn, ThinkingLevel } from "@synthryn/sypi-agent-core";
import type { Api, RetryCallbacks, RetryPolicy } from "@synthryn/sypi-ai";
import type { Model, Usage } from "@synthryn/sypi-ai/compat";
import type { LiveSideRequestPrefix } from "../side-request.ts";
import { buildPromotedRequests } from "./promote.ts";
import { combineUsage, computeFileLists, formatFileOperations } from "./utils.ts";
import { generateSummaryWithUsage, generateTurnPrefixSummary } from "./summarization.ts";
import type { CompactionDetails, CompactionPreparation, CompactionResult } from "./types.ts";

export {
  calculateContextTokens,
  estimateContextTokens,
  estimateTokens,
  findCutPoint,
  findTurnStartIndex,
  getLastAssistantUsage,
  shouldCompact,
} from "./context.ts";
export { prepareCompaction } from "./preparation.ts";
export {
  completeSummarization,
  generateSummary,
  generateSummaryWithUsage,
} from "./summarization.ts";
export { DEFAULT_COMPACTION_SETTINGS, PROTECTED_RECENT_TOKENS } from "./types.ts";
export type {
  CompactionDetails,
  CompactionPreparation,
  CompactionResult,
  CompactionSettings,
  ContextUsageEstimate,
  CutPointResult,
} from "./types.ts";

/**
 * Generate summaries for compaction using prepared data.
 * Returns CompactionResult - SessionManager adds uuid/parentUuid when saving.
 *
 * @param preparation - Pre-calculated preparation from prepareCompaction()
 * @param customInstructions - Optional custom focus for the summary
 */
export async function compact(
  preparation: CompactionPreparation,
  model: Model<Api>,
  apiKey: string | undefined,
  headers?: Record<string, string>,
  customInstructions?: string,
  signal?: AbortSignal,
  thinkingLevel?: ThinkingLevel,
  streamFn?: StreamFn,
  env?: Record<string, string>,
  retry?: RetryPolicy,
  callbacks?: RetryCallbacks,
  prefix?: LiveSideRequestPrefix,
): Promise<CompactionResult> {
  const {
    firstKeptEntryId,
    messagesToSummarize,
    turnPrefixMessages,
    isSplitTurn,
    tokensBefore,
    previousSummary,
    fileOps,
    settings,
  } = preparation;

  // Generate summaries and merge into one
  let summary: string;
  let summaryUsage: Usage;

  if (isSplitTurn && turnPrefixMessages.length > 0) {
    let historyText = "No prior history.";
    let historyUsage: Usage | undefined;
    if (messagesToSummarize.length > 0) {
      const historyResult = await generateSummaryWithUsage(
        messagesToSummarize,
        model,
        settings.reserveTokens,
        apiKey,
        headers,
        signal,
        customInstructions,
        previousSummary,
        thinkingLevel,
        streamFn,
        env,
        retry,
        callbacks,
        prefix,
      );
      historyText = historyResult.text;
      historyUsage = historyResult.usage;
    }
    const turnPrefixResult = await generateTurnPrefixSummary(
      turnPrefixMessages,
      model,
      settings.reserveTokens,
      apiKey,
      headers,
      env,
      signal,
      thinkingLevel,
      streamFn,
      retry,
      callbacks,
      prefix,
    );
    // Merge into single summary
    summary = `${historyText}\n\n---\n\n**Turn Context (split turn):**\n\n${turnPrefixResult.text}`;
    summaryUsage = historyUsage
      ? combineUsage(historyUsage, turnPrefixResult.usage)
      : turnPrefixResult.usage;
  } else {
    // Just generate history summary
    const result = await generateSummaryWithUsage(
      messagesToSummarize,
      model,
      settings.reserveTokens,
      apiKey,
      headers,
      signal,
      customInstructions,
      previousSummary,
      thinkingLevel,
      streamFn,
      env,
      retry,
      callbacks,
      prefix,
    );
    summary = result.text;
    summaryUsage = result.usage;
  }

  // Compute file lists and append to summary
  const { readFiles, modifiedFiles } = computeFileLists(fileOps);
  summary += formatFileOperations(readFiles, modifiedFiles);

  // Verbatim asks survive regardless of summarizer fidelity; capped to a
  // quarter of the reserve budget so promotion cannot defeat compaction.
  const promoted = buildPromotedRequests(
    [...messagesToSummarize, ...turnPrefixMessages],
    Math.max(1, Math.floor(settings.reserveTokens / 4)),
  );
  if (promoted) summary += promoted;

  if (!firstKeptEntryId) {
    throw new Error("First kept entry has no UUID - session may need migration");
  }

  return {
    summary,
    firstKeptEntryId,
    tokensBefore,
    usage: summaryUsage,
    details: { readFiles, modifiedFiles } as CompactionDetails,
  };
}
