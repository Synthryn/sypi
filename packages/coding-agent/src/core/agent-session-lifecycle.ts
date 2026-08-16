import type { Agent, AgentEvent, AgentMessage, ThinkingLevel } from "@synthryn/sypi-agent-core";
import { contentText } from "@synthryn/sypi-ai";
import type { AssistantMessage } from "@synthryn/sypi-ai/compat";
import type {
  CheckpointLifecycle,
  CheckpointSnapshotFailureDiagnostic,
} from "./checkpoint-lifecycle.ts";
import { lastSessionEntryId } from "./checkpoint-session.ts";
import type { CompactionEvent } from "./compaction-controller.ts";
import type {
  ExtensionRunner,
  MessageEndEvent,
  MessageStartEvent,
  MessageUpdateEvent,
  ToolExecutionEndEvent,
  ToolExecutionStartEvent,
  ToolExecutionUpdateEvent,
  TurnEndEvent,
  TurnStartEvent,
} from "./extensions/index.ts";
import { cleanAssistantContent } from "./output-clean.ts";
import type { PromptCacheAuditSummary } from "./prompt-cache-audit.ts";
import { readOutputCleanerEnabled } from "./profile.ts";
import type { SessionEntry, SessionManager } from "./session-manager.ts";
import type { SettingsManager } from "./settings-manager.ts";

/** Session-specific events that extend the core AgentEvent. */
export type AgentSessionEvent =
  | Exclude<AgentEvent, { type: "agent_end" }>
  | {
      type: "agent_end";
      messages: AgentMessage[];
      willRetry: boolean;
    }
  | { type: "agent_settled" }
  | {
      type: "queue_update";
      steering: readonly string[];
      followUp: readonly string[];
    }
  | { type: "prompt_cache_audit"; summary: PromptCacheAuditSummary; notify: boolean }
  | CompactionEvent
  | { type: "entry_appended"; entry: SessionEntry }
  | { type: "session_info_changed"; name: string | undefined }
  | { type: "thinking_level_changed"; level: ThinkingLevel }
  | {
      type: "auto_retry_start";
      attempt: number;
      maxAttempts: number;
      delayMs: number;
      errorMessage: string;
    }
  | { type: "auto_retry_end"; success: boolean; attempt: number; finalError?: string }
  | {
      type: "summarization_retry_scheduled";
      attempt: number;
      maxAttempts: number;
      delayMs: number;
      errorMessage: string;
    }
  | { type: "summarization_retry_attempt_start"; source: "branchSummary" }
  | {
      type: "summarization_retry_attempt_start";
      source: "compaction";
      reason: "manual" | "threshold" | "overflow";
    }
  | { type: "summarization_retry_finished" }
  | { type: "bash_execution_update"; id?: string; delta: string }
  | { type: "checkpoint_snapshot_failed"; diagnostic: CheckpointSnapshotFailureDiagnostic };

export type AgentSessionEventListener = (event: AgentSessionEvent) => void;

export interface AgentSessionLifecycleOptions {
  readonly agent: Agent;
  readonly sessionManager: SessionManager;
  readonly settingsManager: SettingsManager;
  readonly cwd: string;
  readonly agentDir: string;
  readonly extensionRunner: () => ExtensionRunner;
  readonly emitExtensionEvent: (event: AgentEvent) => Promise<void>;
  readonly checkpointLifecycle: () => CheckpointLifecycle | undefined;
  readonly onQueuedUserMessageStart: (message: AgentMessage) => void;
  readonly resetOverflowRecovery: () => void;
  readonly retryAttempt: () => number;
  readonly resetRetryAttempt: () => void;
  readonly isRetryableError: (message: AssistantMessage) => boolean;
  readonly hasFailoverPath: () => boolean;
  readonly navigateToEntry: (entryId: string) => Promise<void>;
}

/** Owns agent-event persistence, extension translation, and run settlement. */
export class AgentSessionLifecycle {
  private readonly options: AgentSessionLifecycleOptions;
  private unsubscribeAgent: (() => void) | undefined;
  private eventListeners: AgentSessionEventListener[] = [];
  private agentRunActive = false;
  private idleWaitPromise: Promise<void> | undefined;
  private resolveIdleWait: (() => void) | undefined;
  private lastAssistantMessage: AssistantMessage | undefined;
  private pendingConversationRewind: string | undefined;
  private turnIndex = 0;

  constructor(options: AgentSessionLifecycleOptions) {
    this.options = options;
  }

  connect(): void {
    if (this.unsubscribeAgent !== undefined) return;
    this.unsubscribeAgent = this.options.agent.subscribe(this.handleAgentEvent);
  }

  disconnect(): void {
    if (this.unsubscribeAgent === undefined) return;
    this.unsubscribeAgent();
    this.unsubscribeAgent = undefined;
  }

  dispose(): void {
    this.disconnect();
    this.eventListeners = [];
  }

  subscribe(listener: AgentSessionEventListener): () => void {
    this.eventListeners.push(listener);
    return () => {
      const index = this.eventListeners.indexOf(listener);
      if (index !== -1) this.eventListeners.splice(index, 1);
    };
  }

  emit(event: AgentSessionEvent): void {
    for (const listener of this.eventListeners) listener(event);
  }

  get isAgentRunActive(): boolean {
    return this.agentRunActive;
  }

  beginAgentRun(): void {
    this.agentRunActive = true;
  }

  releaseAgentRun(): void {
    this.agentRunActive = false;
    this.resolveIdleWaitIfIdle();
  }

  async settleAgentRun(): Promise<void> {
    this.agentRunActive = false;
    try {
      await this.options.extensionRunner().emit({ type: "agent_settled" });
      this.emit({ type: "agent_settled" });
    } finally {
      this.resolveIdleWaitIfIdle();
    }
  }

  async waitForIdle(): Promise<void> {
    if (!this.agentRunActive) return;
    await this.getIdleWaitPromise();
  }

  consumeLastAssistantMessage(): AssistantMessage | undefined {
    const message = this.lastAssistantMessage;
    this.lastAssistantMessage = undefined;
    return message;
  }

  findLastAssistantMessage(): AssistantMessage | undefined {
    const messages = this.options.agent.state.messages;
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index];
      if (message?.role === "assistant") return message as AssistantMessage;
    }
    return undefined;
  }

  requestConversationRewind(entryId: string): void {
    this.pendingConversationRewind = entryId;
  }

  get hasPendingConversationRewind(): boolean {
    return this.pendingConversationRewind !== undefined;
  }

  async checkpointBeforeFork(entryId: string): Promise<void> {
    await this.options.checkpointLifecycle()?.onBeforeFork(this.options.cwd, entryId);
  }

  private getIdleWaitPromise(): Promise<void> {
    if (!this.idleWaitPromise) {
      this.idleWaitPromise = new Promise((resolve) => {
        this.resolveIdleWait = resolve;
      });
    }
    return this.idleWaitPromise;
  }

  private resolveIdleWaitIfIdle(): void {
    if (this.agentRunActive || !this.resolveIdleWait) return;
    const resolve = this.resolveIdleWait;
    this.idleWaitPromise = undefined;
    this.resolveIdleWait = undefined;
    resolve();
  }

  private readonly handleAgentEvent = async (event: AgentEvent): Promise<void> => {
    // When a user message starts, check if it's from either queue and remove it BEFORE emitting
    // This ensures the UI sees the updated queue state
    if (event.type === "message_start" && event.message.role === "user") {
      this.options.resetOverflowRecovery();
      const messageText = contentText(event.message.content, "");
      if (messageText) this.options.onQueuedUserMessageStart(event.message);
    }

    await this.options.emitExtensionEvent(event);

    this.emit(
      event.type === "agent_end"
        ? { ...event, willRetry: this.willRetryAfterAgentEnd(event) }
        : event,
    );

    if (event.type === "message_end") {
      this.persistMessage(event.message);
    }

    if (event.type === "agent_end") {
      await this.applyPendingConversationRewind();
    }
  };

  private persistMessage(message: AgentMessage): void {
    if (message.role === "custom") {
      this.options.sessionManager.appendCustomMessageEntry(
        message.customType,
        message.content,
        message.display,
        message.details,
      );
    } else if (
      message.role === "user" ||
      message.role === "assistant" ||
      message.role === "toolResult"
    ) {
      // Regular LLM message - persist as SessionMessageEntry
      this.options.sessionManager.appendMessage(message);
    }
    // Other message types (bashExecution, compactionSummary, branchSummary) are persisted elsewhere

    if (message.role !== "assistant") return;
    this.lastAssistantMessage = message;

    const assistantMessage = message as AssistantMessage;
    if (assistantMessage.usage !== undefined) {
      this.options.sessionManager.appendTokenUsage(
        assistantMessage.provider,
        assistantMessage.model,
        assistantMessage.usage,
      );
    }
    if (assistantMessage.stopReason !== "error") {
      this.options.resetOverflowRecovery();
    }

    // Reset retry counter immediately on successful assistant response
    // This prevents accumulation across multiple LLM calls within a turn
    const retryAttempt = this.options.retryAttempt();
    if (assistantMessage.stopReason !== "error" && retryAttempt > 0) {
      this.options.sessionManager.appendRetry(
        assistantMessage.provider,
        assistantMessage.model,
        retryAttempt,
        "succeeded",
      );
      this.emit({
        type: "auto_retry_end",
        success: true,
        attempt: retryAttempt,
      });
      this.options.resetRetryAttempt();
    }
  }

  private async applyPendingConversationRewind(): Promise<void> {
    const targetId = this.pendingConversationRewind;
    this.pendingConversationRewind = undefined;
    if (targetId === undefined) return;
    await this.options.navigateToEntry(targetId);
  }

  private willRetryAfterAgentEnd(event: Extract<AgentEvent, { type: "agent_end" }>): boolean {
    const settings = this.options.settingsManager.getRetrySettings();
    if (
      !settings.enabled ||
      (this.options.retryAttempt() >= settings.maxRetries && !this.options.hasFailoverPath())
    ) {
      return false;
    }

    for (let index = event.messages.length - 1; index >= 0; index--) {
      const message = event.messages[index];
      if (message?.role === "assistant") {
        return this.options.isRetryableError(message as AssistantMessage);
      }
    }
    return false;
  }

  private replaceMessageInPlace(target: AgentMessage, replacement: AgentMessage): void {
    // Agent-core stores the finalized message object in its state before emitting message_end.
    // SessionManager persistence happens later in handleAgentEvent() with event.message.
    // Mutating this object in place keeps agent state, later turn/agent events, listeners,
    // and the eventual SessionManager.appendMessage(event.message) persistence in sync.
    if (target === replacement) return;

    const targetRecord = target as unknown as Record<string, unknown>;
    for (const key of Object.keys(targetRecord)) Reflect.deleteProperty(targetRecord, key);
    Object.assign(targetRecord, replacement);
  }

  private cleanAssistantOutput(message: AgentMessage): void {
    if (message.role !== "assistant") return;
    if (
      !readOutputCleanerEnabled({
        cwd: this.options.cwd,
        agentDir: this.options.agentDir,
        projectTrusted: this.options.settingsManager.isProjectTrusted(),
      })
    ) {
      return;
    }
    const content = cleanAssistantContent(message.content);
    if (content === undefined) return;
    this.replaceMessageInPlace(message, { ...message, content } as AgentMessage);
  }

  async emitExtensionEvent(event: AgentEvent): Promise<void> {
    if (event.type === "agent_start") {
      this.turnIndex = 0;
      await this.options.extensionRunner().emit({ type: "agent_start" });
    } else if (event.type === "agent_end") {
      await this.options.extensionRunner().emit({ type: "agent_end", messages: event.messages });
    } else if (event.type === "turn_start") {
      await this.options
        .checkpointLifecycle()
        ?.onTurnStart(
          this.options.cwd,
          lastSessionEntryId(this.options.sessionManager.getEntries()),
        );
      const extensionEvent: TurnStartEvent = {
        type: "turn_start",
        turnIndex: this.turnIndex,
        timestamp: Date.now(),
      };
      await this.options.extensionRunner().emit(extensionEvent);
    } else if (event.type === "turn_end") {
      const extensionEvent: TurnEndEvent = {
        type: "turn_end",
        turnIndex: this.turnIndex,
        message: event.message,
        toolResults: event.toolResults,
      };
      await this.options.extensionRunner().emit(extensionEvent);
      this.turnIndex++;
    } else if (event.type === "message_start") {
      const extensionEvent: MessageStartEvent = {
        type: "message_start",
        message: event.message,
      };
      await this.options.extensionRunner().emit(extensionEvent);
    } else if (event.type === "message_update") {
      const extensionEvent: MessageUpdateEvent = {
        type: "message_update",
        message: event.message,
        assistantMessageEvent: event.assistantMessageEvent,
      };
      await this.options.extensionRunner().emit(extensionEvent);
    } else if (event.type === "message_end") {
      const extensionEvent: MessageEndEvent = {
        type: "message_end",
        message: event.message,
      };
      const replacement = await this.options.extensionRunner().emitMessageEnd(extensionEvent);
      if (replacement) {
        // Untyped extension handlers can return messages with null/missing content;
        // normalize so it never enters agent state or session history.
        const normalized =
          (replacement.role === "user" ||
            replacement.role === "assistant" ||
            replacement.role === "toolResult" ||
            replacement.role === "custom") &&
          (replacement.content === null || replacement.content === undefined)
            ? ({ ...replacement, content: [] } as AgentMessage)
            : replacement;
        this.replaceMessageInPlace(event.message, normalized);
      }
      this.cleanAssistantOutput(event.message);
    } else if (event.type === "tool_execution_start") {
      const extensionEvent: ToolExecutionStartEvent = {
        type: "tool_execution_start",
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        args: event.args,
      };
      await this.options.extensionRunner().emit(extensionEvent);
    } else if (event.type === "tool_execution_update") {
      const extensionEvent: ToolExecutionUpdateEvent = {
        type: "tool_execution_update",
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        args: event.args,
        partialResult: event.partialResult,
      };
      await this.options.extensionRunner().emit(extensionEvent);
    } else if (event.type === "tool_execution_end") {
      const extensionEvent: ToolExecutionEndEvent = {
        type: "tool_execution_end",
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        result: event.result,
        isError: event.isError,
      };
      await this.options.extensionRunner().emit(extensionEvent);
    }
  }
}
