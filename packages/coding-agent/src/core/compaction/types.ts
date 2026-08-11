import type { AgentMessage } from "@synthryn/sypi-agent-core";
import type { Usage } from "@synthryn/sypi-ai/compat";
import type { FileOperations } from "./utils.ts";

/** Details stored in CompactionEntry.details for file tracking */
export interface CompactionDetails {
  readFiles: string[];
  modifiedFiles: string[];
}

/** Result from compact() - SessionManager adds uuid/parentUuid when saving */
export interface CompactionResult<T = unknown> {
  summary: string;
  firstKeptEntryId: string;
  tokensBefore: number;
  estimatedTokensAfter?: number;
  /** Usage from the LLM call(s) that generated this summary, if available */
  usage?: Usage;
  /** Extension-specific data (e.g., ArtifactIndex, version markers for structured compaction) */
  details?: T;
}

export interface CompactionSettings {
  enabled: boolean;
  reserveTokens: number;
  keepRecentTokens: number;
  protectedRecentTokens?: number;
}

/** Fresh context never enters a compaction summary, regardless of user setting. */
export const PROTECTED_RECENT_TOKENS = 40_000;

export const DEFAULT_COMPACTION_SETTINGS: CompactionSettings = {
  enabled: true,
  reserveTokens: 16384,
  keepRecentTokens: 20000,
};

export interface ContextUsageEstimate {
  tokens: number;
  usageTokens: number;
  trailingTokens: number;
  lastUsageIndex: number | null;
}

export interface CutPointResult {
  /** Index of first entry to keep */
  firstKeptEntryIndex: number;
  /** Index of user message that starts the turn being split, or -1 if not splitting */
  turnStartIndex: number;
  /** Whether this cut splits a turn (cut point is not a user message) */
  isSplitTurn: boolean;
}

export interface CompactionPreparation {
  /** UUID of first entry to keep */
  firstKeptEntryId: string;
  /** Messages that will be summarized and discarded */
  messagesToSummarize: AgentMessage[];
  /** Messages that will be turned into turn prefix summary (if splitting) */
  turnPrefixMessages: AgentMessage[];
  /** Whether this is a split turn (cut point in middle of turn) */
  isSplitTurn: boolean;
  tokensBefore: number;
  /** Summary from previous compaction, for iterative update */
  previousSummary?: string;
  /** File operations extracted from messagesToSummarize */
  fileOps: FileOperations;
  /** Compaction settings, read from <agentDir>/compaction.json and the active profile. */
  settings: CompactionSettings;
}
