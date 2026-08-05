/**
 * Compaction subsystem for AgentSession: manual compaction, auto-compaction
 * (threshold and overflow recovery), opt-in recovery segments, context-window
 * model promotion, and per-model compaction rules. Extracted from
 * agent-session.ts; talks back through CompactionHost.
 */

import type { Agent, AgentMessage, ThinkingLevel } from "@synthryn/sypi-agent-core";
import type { Api, AssistantMessage, Model, Usage } from "@synthryn/sypi-ai/compat";
import { isContextOverflow, type RetryCallbacks, streamSimple } from "@synthryn/sypi-ai/compat";
import { getAgentDir } from "../config.ts";
import { formatNoModelSelectedMessage } from "./auth-guidance.ts";
import {
  type CompactionResult,
  calculateContextTokens,
  compact,
  estimateContextTokens,
  estimateTokens,
  prepareCompaction,
  readCompactionCut,
  readCompactionRules,
  seedCompactionRules,
  shouldCompact,
} from "./compaction/index.ts";
import {
  COMPACTION_SEGMENTS_TYPE,
  compactionSessionId,
  writeCompactionSegments,
} from "./compaction-segments.ts";
import type { ExtensionRunner, SessionBeforeCompactResult } from "./extensions/index.ts";
import type { ModelRuntime } from "./model-runtime.ts";
import { readProfileBlock } from "./profile.ts";
import type { CompactionEntry, SessionManager } from "./session-manager.ts";
import { getLatestCompactionEntry } from "./session-manager.ts";
import type { SettingsManager } from "./settings-manager.ts";

/** Session events emitted by compaction. Folded into AgentSessionEvent. */
export type CompactionEvent =
  | { type: "compaction_start"; reason: "manual" | "threshold" | "overflow" }
  | {
      type: "compaction_promotion";
      reason: "threshold" | "overflow";
      previousModel: Model<Api>;
      model: Model<Api>;
    }
  | {
      type: "compaction_end";
      reason: "manual" | "threshold" | "overflow";
      result: CompactionResult | undefined;
      aborted: boolean;
      willRetry: boolean;
      errorMessage?: string;
    };

/** Request auth resolved by the session for summarization calls. */
export interface CompactionRequestAuth {
  apiKey?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
}

/** What compaction needs from AgentSession. All accessors are live. */
export interface CompactionHost {
  readonly agent: Agent;
  readonly sessionManager: SessionManager;
  readonly settingsManager: SettingsManager;
  cwd(): string;
  agentDir(): string;
  currentModel(): Model<Api> | undefined;
  thinkingLevel(): ThinkingLevel;
  modelRuntime(): ModelRuntime;
  extensionRunner(): ExtensionRunner;
  emit(event: CompactionEvent): void;
  /** Abort the current agent operation and wait for it to become idle. */
  abort(): Promise<void>;
  /** Pause session event processing while compaction rewrites agent state. */
  disconnectFromAgent(): void;
  reconnectToAgent(): void;
  setModel(model: Model<Api>): Promise<void>;
  getRequiredRequestAuth(model: Model<Api>): Promise<CompactionRequestAuth>;
  getSummarizationRequestAuth(model: Model<Api>): Promise<CompactionRequestAuth>;
  summarizationRetryCallbacks(source: {
    source: "compaction";
    reason: "manual" | "threshold" | "overflow";
  }): RetryCallbacks;
  sendCustomMessage(message: {
    customType: string;
    content: string;
    display: boolean;
    details: undefined;
  }): Promise<void>;
  /** Surface a warning through the bound extension UI, if any. */
  notify(message: string, type: "warning"): void;
}

function estimateMessagesTokens(messages: AgentMessage[]): number {
  let tokens = 0;
  for (const message of messages) {
    tokens += estimateTokens(message);
  }
  return tokens;
}

/** Manual and automatic context compaction for one AgentSession. */
export class CompactionController {
  private readonly host: CompactionHost;
  private compactionAbortController: AbortController | undefined = undefined;
  private autoCompactionAbortController: AbortController | undefined = undefined;
  private overflowRecoveryAttempted = false;

  constructor(host: CompactionHost) {
    this.host = host;
  }

  /** Whether manual or auto compaction is currently running. */
  get isActive(): boolean {
    return (
      this.compactionAbortController !== undefined ||
      this.autoCompactionAbortController !== undefined
    );
  }

  /** Allow a fresh overflow compact-and-retry attempt after non-error progress. */
  resetOverflowRecovery(): void {
    this.overflowRecoveryAttempted = false;
  }

  /**
   * Manually compact the session context.
   * Aborts current agent operation first.
   * @param customInstructions Optional instructions for the compaction summary
   */
  async compact(customInstructions?: string): Promise<CompactionResult> {
    this.host.disconnectFromAgent();
    await this.host.abort();
    this.compactionAbortController = new AbortController();
    this.host.emit({ type: "compaction_start", reason: "manual" });

    try {
      const model = this.host.currentModel();
      if (!model) {
        throw new Error(formatNoModelSelectedMessage());
      }

      const { apiKey, headers, env } = await this.host.getSummarizationRequestAuth(model);

      const pathEntries = this.host.sessionManager.getBranch();
      const settings = this.host.settingsManager.getCompactionSettings();

      const preparation = prepareCompaction(pathEntries, settings);
      if (!preparation) {
        // Check why we can't compact
        const lastEntry = pathEntries[pathEntries.length - 1];
        if (lastEntry?.type === "compaction") {
          throw new Error("Already compacted");
        }
        throw new Error("Nothing to compact (session too small)");
      }

      let extensionCompaction: CompactionResult | undefined;
      let fromExtension = false;

      if (this.host.extensionRunner().hasHandlers("session_before_compact")) {
        const result = (await this.host.extensionRunner().emit({
          type: "session_before_compact",
          preparation,
          branchEntries: pathEntries,
          ...(customInstructions === undefined ? {} : { customInstructions }),
          reason: "manual",
          willRetry: false,
          signal: this.compactionAbortController.signal,
        })) as SessionBeforeCompactResult | undefined;

        if (result?.cancel) {
          throw new Error("Compaction cancelled");
        }

        if (result?.compaction) {
          extensionCompaction = result.compaction;
          fromExtension = true;
        }
      }

      let summary: string;
      let firstKeptEntryId: string;
      let tokensBefore: number;
      let usage: Usage | undefined;
      let details: unknown;

      if (extensionCompaction) {
        // Extension provided compaction content
        summary = extensionCompaction.summary;
        firstKeptEntryId = extensionCompaction.firstKeptEntryId;
        tokensBefore = extensionCompaction.tokensBefore;
        usage = extensionCompaction.usage;
        details = extensionCompaction.details;
      } else {
        // Generate compaction result
        const result = await compact(
          preparation,
          model,
          apiKey,
          headers,
          customInstructions,
          this.compactionAbortController.signal,
          this.host.thinkingLevel(),
          this.host.agent.streamFunction,
          env,
          this.host.settingsManager.getRetrySettings(),
          this.host.summarizationRetryCallbacks({ source: "compaction", reason: "manual" }),
        );
        summary = result.summary;
        firstKeptEntryId = result.firstKeptEntryId;
        tokensBefore = result.tokensBefore;
        usage = result.usage;
        details = result.details;
      }

      if (this.compactionAbortController.signal.aborted) {
        throw new Error("Compaction cancelled");
      }

      this.host.sessionManager.appendCompaction(
        summary,
        firstKeptEntryId,
        tokensBefore,
        details,
        fromExtension,
        usage,
      );
      const newEntries = this.host.sessionManager.getEntries();
      const sessionContext = this.host.sessionManager.buildSessionContext();
      this.host.agent.state.messages = sessionContext.messages;
      const estimatedTokensAfter = estimateMessagesTokens(sessionContext.messages);
      await this.appendCompactionSegments(preparation, this.compactionAbortController.signal);

      // Get the saved compaction entry for the extension event
      const savedCompactionEntry = newEntries.find(
        (e) => e.type === "compaction" && e.summary === summary,
      ) as CompactionEntry | undefined;

      if (this.host.extensionRunner() && savedCompactionEntry) {
        await this.host.extensionRunner().emit({
          type: "session_compact",
          compactionEntry: savedCompactionEntry,
          fromExtension,
          reason: "manual",
          willRetry: false,
        });
      }

      const compactionResult: CompactionResult = {
        summary,
        firstKeptEntryId,
        tokensBefore,
        estimatedTokensAfter,
        ...(usage === undefined ? {} : { usage }),
        details,
      };
      this.host.emit({
        type: "compaction_end",
        reason: "manual",
        result: compactionResult,
        aborted: false,
        willRetry: false,
      });
      return compactionResult;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const aborted =
        message === "Compaction cancelled" ||
        (error instanceof Error && error.name === "AbortError");
      this.host.emit({
        type: "compaction_end",
        reason: "manual",
        result: undefined,
        aborted,
        willRetry: false,
        ...(aborted ? {} : { errorMessage: `Compaction failed: ${message}` }),
      });
      throw error;
    } finally {
      this.compactionAbortController = undefined;
      this.host.reconnectToAgent();
    }
  }

  /**
   * Cancel in-progress compaction (manual or auto).
   */
  abortCompaction(): void {
    this.compactionAbortController?.abort();
    this.autoCompactionAbortController?.abort();
  }

  /**
   * Check if compaction is needed and run it.
   * Called after agent_end and before prompt submission.
   *
   * Two cases:
   * 1. Overflow: LLM returned context overflow error, remove error message from agent state, compact, auto-retry
   * 2. Threshold: Context over threshold, compact, NO auto-retry (user continues manually)
   *
   * @param assistantMessage The assistant message to check
   * @param skipAbortedCheck If false, include aborted messages (for pre-prompt check). Default: true
   */
  async checkCompaction(
    assistantMessage: AssistantMessage,
    skipAbortedCheck = true,
  ): Promise<boolean> {
    const settings = this.host.settingsManager.getCompactionSettings();
    if (!settings.enabled) return false;

    // Skip if message was aborted (user cancelled) - unless skipAbortedCheck is false
    if (skipAbortedCheck && assistantMessage.stopReason === "aborted") return false;

    const model = this.host.currentModel();
    const contextWindow = model?.contextWindow ?? 0;

    // Skip overflow check if the message came from a different model.
    // This handles the case where user switched from a smaller-context model (e.g. opus)
    // to a larger-context model (e.g. codex) - the overflow error from the old model
    // shouldn't trigger compaction for the new model.
    const sameModel =
      model && assistantMessage.provider === model.provider && assistantMessage.model === model.id;

    // Skip compaction checks if this assistant message is older than the latest
    // compaction boundary. This prevents a stale pre-compaction usage/error
    // from retriggering compaction on the first prompt after compaction.
    const compactionEntry = getLatestCompactionEntry(this.host.sessionManager.getBranch());
    const assistantIsFromBeforeCompaction =
      compactionEntry !== null &&
      assistantMessage.timestamp <= new Date(compactionEntry.timestamp).getTime();
    if (assistantIsFromBeforeCompaction) {
      return false;
    }

    // Case 1: Overflow - LLM returned context overflow error, or reported usage exceeded
    // the configured window. A successful response over the configured window should compact
    // but must not retry: the assistant answer already completed and agent.continue() cannot
    // continue from an assistant message.
    if (sameModel && isContextOverflow(assistantMessage, contextWindow)) {
      const willRetry = assistantMessage.stopReason !== "stop";

      if (!willRetry) {
        return await this.runAutoCompaction("overflow", false);
      }

      if (this.overflowRecoveryAttempted) {
        this.host.emit({
          type: "compaction_end",
          reason: "overflow",
          result: undefined,
          aborted: false,
          willRetry: false,
          errorMessage:
            "Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model.",
        });
        return false;
      }

      this.overflowRecoveryAttempted = true;
      // Remove the error message from agent state (it IS saved to session for history,
      // but we don't want it in context for the retry)
      const messages = this.host.agent.state.messages;
      const lastMessage = messages[messages.length - 1];
      if (lastMessage?.role === "assistant") {
        this.host.agent.state.messages = messages.slice(0, -1);
      }
      return await this.runAutoCompaction("overflow", willRetry);
    }

    // Case 2: Threshold - context is getting large
    // For error messages or all-zero usage messages, estimate from the last valid response.
    // This ensures sessions that hit persistent API errors (e.g. 529) or malformed zero-usage
    // responses can still compact and do not reset context accounting.
    let contextTokens: number;
    const directContextTokens = assistantMessage.usage
      ? calculateContextTokens(assistantMessage.usage)
      : 0;
    if (assistantMessage.stopReason === "error" || directContextTokens === 0) {
      const messages = this.host.agent.state.messages;
      const estimate = estimateContextTokens(messages);
      if (estimate.lastUsageIndex === null) return false; // No usage data at all
      // Verify the usage source is post-compaction. Kept pre-compaction messages
      // have stale usage reflecting the old (larger) context and would falsely
      // trigger compaction right after one just finished.
      const usageMsg = messages[estimate.lastUsageIndex];
      if (
        compactionEntry &&
        usageMsg?.role === "assistant" &&
        (usageMsg as AssistantMessage).timestamp <= new Date(compactionEntry.timestamp).getTime()
      ) {
        return false;
      }
      contextTokens = estimate.tokens;
    } else {
      contextTokens = directContextTokens;
    }
    // The cut point comes from the active profile and its per-model rules; the
    // reserve rule below is the fallback for a window we cannot size.
    const cut = readCompactionCut(
      this.host.cwd(),
      getAgentDir(),
      this.host.settingsManager.isProjectTrusted(),
    );
    if (!cut.enabled) return false;
    const cutTokens = cut.cutTokens(contextWindow, model?.id ?? "");
    const reached =
      cutTokens === undefined
        ? shouldCompact(contextTokens, contextWindow, settings)
        : contextTokens >= cutTokens;
    if (reached) {
      return await this.runAutoCompaction("threshold", false);
    }
    return false;
  }

  /**
   * Internal: Run auto-compaction with events.
   */
  private async runAutoCompaction(
    reason: "overflow" | "threshold",
    willRetry: boolean,
  ): Promise<boolean> {
    const profileCut = readCompactionCut(
      this.host.cwd(),
      getAgentDir(),
      this.host.settingsManager.isProjectTrusted(),
    );
    const settings = {
      ...this.host.settingsManager.getCompactionSettings(),
      ...(profileCut.protectedRecentTokens === undefined
        ? {}
        : { protectedRecentTokens: profileCut.protectedRecentTokens }),
    };
    let started = false;

    try {
      const model = this.host.currentModel();
      if (!model) {
        return false;
      }

      const promotion = await this.promoteForCompaction(reason);
      if (promotion) return willRetry;

      let apiKey: string | undefined;
      let headers: Record<string, string> | undefined;
      let env: Record<string, string> | undefined;
      if (this.host.agent.streamFunction === streamSimple) {
        ({ apiKey, headers, env } = await this.host.getRequiredRequestAuth(model));
      } else {
        ({ apiKey, headers, env } = await this.host.getSummarizationRequestAuth(model));
      }

      const pathEntries = this.host.sessionManager.getBranch();

      const preparation = prepareCompaction(pathEntries, settings);
      if (!preparation) {
        return false;
      }

      this.host.emit({ type: "compaction_start", reason });
      this.autoCompactionAbortController = new AbortController();
      started = true;

      let extensionCompaction: CompactionResult | undefined;
      let fromExtension = false;

      if (this.host.extensionRunner().hasHandlers("session_before_compact")) {
        const extensionResult = (await this.host.extensionRunner().emit({
          type: "session_before_compact",
          preparation,
          branchEntries: pathEntries,
          reason,
          willRetry,
          signal: this.autoCompactionAbortController.signal,
        })) as SessionBeforeCompactResult | undefined;

        if (extensionResult?.cancel) {
          this.host.emit({
            type: "compaction_end",
            reason,
            result: undefined,
            aborted: true,
            willRetry: false,
          });
          return false;
        }

        if (extensionResult?.compaction) {
          extensionCompaction = extensionResult.compaction;
          fromExtension = true;
        }
      }

      let summary: string;
      let firstKeptEntryId: string;
      let tokensBefore: number;
      let usage: Usage | undefined;
      let details: unknown;

      if (extensionCompaction) {
        // Extension provided compaction content
        summary = extensionCompaction.summary;
        firstKeptEntryId = extensionCompaction.firstKeptEntryId;
        tokensBefore = extensionCompaction.tokensBefore;
        usage = extensionCompaction.usage;
        details = extensionCompaction.details;
      } else {
        // Generate compaction result
        const compactResult = await compact(
          preparation,
          model,
          apiKey,
          headers,
          undefined,
          this.autoCompactionAbortController.signal,
          this.host.thinkingLevel(),
          this.host.agent.streamFunction,
          env,
          this.host.settingsManager.getRetrySettings(),
          this.host.summarizationRetryCallbacks({ source: "compaction", reason }),
        );
        summary = compactResult.summary;
        firstKeptEntryId = compactResult.firstKeptEntryId;
        tokensBefore = compactResult.tokensBefore;
        usage = compactResult.usage;
        details = compactResult.details;
      }

      if (this.autoCompactionAbortController.signal.aborted) {
        this.host.emit({
          type: "compaction_end",
          reason,
          result: undefined,
          aborted: true,
          willRetry: false,
        });
        return false;
      }

      this.host.sessionManager.appendCompaction(
        summary,
        firstKeptEntryId,
        tokensBefore,
        details,
        fromExtension,
        usage,
      );
      const newEntries = this.host.sessionManager.getEntries();
      const sessionContext = this.host.sessionManager.buildSessionContext();
      this.host.agent.state.messages = sessionContext.messages;
      const estimatedTokensAfter = estimateMessagesTokens(sessionContext.messages);
      await this.appendCompactionSegments(preparation, this.autoCompactionAbortController.signal);

      // Get the saved compaction entry for the extension event
      const savedCompactionEntry = newEntries.find(
        (e) => e.type === "compaction" && e.summary === summary,
      ) as CompactionEntry | undefined;

      if (this.host.extensionRunner() && savedCompactionEntry) {
        await this.host.extensionRunner().emit({
          type: "session_compact",
          compactionEntry: savedCompactionEntry,
          fromExtension,
          reason,
          willRetry,
        });
      }

      const result: CompactionResult = {
        summary,
        firstKeptEntryId,
        tokensBefore,
        estimatedTokensAfter,
        ...(usage === undefined ? {} : { usage }),
        details,
      };
      this.host.emit({ type: "compaction_end", reason, result, aborted: false, willRetry });

      if (willRetry) {
        const messages = this.host.agent.state.messages;
        const lastMsg = messages[messages.length - 1];
        if (lastMsg?.role === "assistant" && (lastMsg as AssistantMessage).stopReason === "error") {
          this.host.agent.state.messages = messages.slice(0, -1);
        }
        return true;
      }

      // Auto-compaction can complete while follow-up/steering/custom messages are waiting.
      // Continue once so queued messages are delivered.
      return this.host.agent.hasQueuedMessages();
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : "compaction failed";
      if (started) {
        this.host.emit({
          type: "compaction_end",
          reason,
          result: undefined,
          aborted: false,
          willRetry: false,
          errorMessage:
            reason === "overflow"
              ? `Context overflow recovery failed: ${errorMessage}`
              : `Auto-compaction failed: ${errorMessage}`,
        });
      }
      return false;
    } finally {
      this.autoCompactionAbortController = undefined;
    }
  }

  /** Persist opt-in recovery segments only after compaction crosses its boundary. */
  private async appendCompactionSegments(
    preparation: {
      readonly messagesToSummarize: readonly {
        readonly role?: unknown;
        readonly content?: unknown;
      }[];
    },
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted) return;
    const profile = readProfileBlock(
      {
        cwd: this.host.cwd(),
        agentDir: this.host.agentDir(),
        projectTrusted: this.host.settingsManager.isProjectTrusted(),
      },
      "compaction",
    );
    if (profile?.["segments"] !== true) return;
    const result = writeCompactionSegments(
      this.host.agentDir(),
      compactionSessionId(this.host.sessionManager.getSessionFile()),
      preparation.messagesToSummarize.map((message) => ({
        role: typeof message.role === "string" ? message.role : "message",
        content: message.content,
      })),
    );
    if (signal.aborted || result.pointerText === "") return;
    await this.host.sendCustomMessage({
      customType: COMPACTION_SEGMENTS_TYPE,
      content: result.pointerText,
      display: false,
      details: undefined,
    });
  }

  /** Switch to the smallest authenticated model with a strictly larger context window. */
  private async promoteForCompaction(reason: "overflow" | "threshold"): Promise<boolean> {
    const current = this.host.currentModel();
    if (!current) return false;
    const cut = readCompactionCut(
      this.host.cwd(),
      getAgentDir(),
      this.host.settingsManager.isProjectTrusted(),
    );
    if (!cut.promote) return false;
    const candidates = (await this.host.modelRuntime().getAvailable()).filter(
      (model) => (model.contextWindow ?? 0) > (current.contextWindow ?? 0),
    );
    candidates.sort(
      (left, right) =>
        (left.contextWindow ?? 0) - (right.contextWindow ?? 0) ||
        left.provider.localeCompare(right.provider) ||
        left.id.localeCompare(right.id),
    );
    for (const model of candidates) {
      if (!(await this.host.modelRuntime().checkAuth(model.provider))) continue;
      await this.host.setModel(model);
      this.host.emit({ type: "compaction_promotion", reason, previousModel: current, model });
      return true;
    }
    return false;
  }

  initializeCompactionRules(): void {
    seedCompactionRules(this.host.agentDir());
    if (readCompactionRules(this.host.agentDir()).invalid) {
      this.host.notify(
        "sypi-compaction: compaction.json is malformed — using no per-model rules",
        "warning",
      );
    }
  }
}
