import type { AgentSessionEvent } from "./agent-session-lifecycle.ts";

export type DebugTraceStatus = "active" | "error" | "info" | "ok" | "warn";

export interface DebugTraceEntry {
  readonly timestamp: number;
  readonly label: string;
  readonly status: DebugTraceStatus;
  readonly detail?: string;
  readonly durationMs?: number;
}

interface ActiveSpan {
  readonly label: string;
  readonly startedAt: number;
}

export interface DebugTraceRecorderOptions {
  readonly now?: () => number;
  readonly limit?: number;
}

/** Bounded, content-free lifecycle timings for the interactive debug surface. */
export class DebugTraceRecorder {
  private readonly now: () => number;
  private readonly limit: number;
  private readonly historyLimit: number;
  private entries: DebugTraceEntry[] = [];
  private historyEntries: DebugTraceEntry[] = [];
  private readonly activeSpans = new Map<string, ActiveSpan>();
  private runStartedAt: number | undefined;
  private turnStartedAt: number | undefined;

  constructor(options: DebugTraceRecorderOptions = {}) {
    this.now = options.now ?? Date.now;
    this.limit = Math.max(1, Math.floor(options.limit ?? 100));
    this.historyLimit = Math.max(this.limit, Math.min(500, this.limit * 4));
  }

  record(event: AgentSessionEvent): void {
    const timestamp = this.now();
    switch (event.type) {
      case "agent_start":
        this.entries = [];
        this.activeSpans.clear();
        this.runStartedAt = timestamp;
        this.turnStartedAt = undefined;
        this.push({
          timestamp,
          label: "agent run started",
          status: "active",
        });
        return;
      case "agent_end":
        this.push({
          timestamp,
          label: "agent run ended",
          status: event.willRetry ? "warn" : "ok",
          detail: event.willRetry
            ? "automatic retry is scheduled"
            : `${event.messages.length} messages`,
          ...(this.runStartedAt === undefined
            ? {}
            : { durationMs: Math.max(0, timestamp - this.runStartedAt) }),
        });
        return;
      case "agent_settled":
        this.push({
          timestamp,
          label: "agent settled",
          status: "ok",
          detail: "no automatic continuation is pending",
        });
        return;
      case "turn_start":
        this.entries = this.entries.filter((entry) => entry.label === "agent run started");
        this.activeSpans.clear();
        this.turnStartedAt = timestamp;
        this.push({
          timestamp,
          label: "turn started",
          status: "active",
        });
        return;
      case "turn_end":
        this.push({
          timestamp,
          label: "turn ended",
          status: "ok",
          detail: `${event.toolResults.length} tool results`,
          ...(this.turnStartedAt === undefined
            ? {}
            : { durationMs: Math.max(0, timestamp - this.turnStartedAt) }),
        });
        this.turnStartedAt = undefined;
        return;
      case "message_start":
        this.push({
          timestamp,
          label: `message started · ${event.message.role}`,
          status: "active",
        });
        return;
      case "message_end":
        if (event.message.role === "assistant") {
          const status: DebugTraceStatus =
            event.message.stopReason === "error"
              ? "error"
              : event.message.stopReason === "aborted"
                ? "warn"
                : "ok";
          this.push({
            timestamp,
            label: "message ended · assistant",
            status,
            detail: `stop reason · ${event.message.stopReason}`,
          });
        } else {
          this.push({
            timestamp,
            label: `message ended · ${event.message.role}`,
            status: "ok",
          });
        }
        return;
      case "tool_execution_start":
        this.activeSpans.set(`tool:${event.toolCallId}`, {
          label: event.toolName,
          startedAt: timestamp,
        });
        this.push({
          timestamp,
          label: "tool started",
          status: "active",
          detail: event.toolName,
        });
        return;
      case "tool_execution_end": {
        const span = this.activeSpans.get(`tool:${event.toolCallId}`);
        this.activeSpans.delete(`tool:${event.toolCallId}`);
        this.push({
          timestamp,
          label: "tool ended",
          status: event.isError ? "error" : "ok",
          detail: span?.label ?? event.toolName,
          ...(span === undefined ? {} : { durationMs: Math.max(0, timestamp - span.startedAt) }),
        });
        return;
      }
      case "message_update":
      case "tool_execution_update":
      case "bash_execution_update":
        return;
      case "queue_update":
        if (event.steering.length > 0 || event.followUp.length > 0) {
          this.push({
            timestamp,
            label: "message queue updated",
            status: "info",
            detail: `steering ${event.steering.length} · follow-up ${event.followUp.length}`,
          });
        }
        return;
      case "prompt_cache_audit":
        this.push({
          timestamp,
          label: "prompt cache audited",
          status: event.summary.findings === 0 ? "ok" : "warn",
          detail: `${event.summary.high} high · ${event.summary.medium} medium · ${event.summary.advisory} advisory`,
        });
        return;
      case "compaction_start":
        this.activeSpans.set("compaction", { label: event.reason, startedAt: timestamp });
        this.push({
          timestamp,
          label: "compaction started",
          status: "active",
          detail: event.reason,
        });
        return;
      case "compaction_promotion":
        this.push({
          timestamp,
          label: "compaction model promoted",
          status: "info",
          detail: event.reason,
        });
        return;
      case "compaction_end": {
        const span = this.activeSpans.get("compaction");
        this.activeSpans.delete("compaction");
        const status: DebugTraceStatus = event.errorMessage
          ? "error"
          : event.aborted || event.willRetry
            ? "warn"
            : "ok";
        this.push({
          timestamp,
          label: "compaction ended",
          status,
          detail: event.errorMessage
            ? "compaction reported an error"
            : `${event.reason} · ${event.result === undefined ? "no summary" : "summary created"}`,
          ...(span === undefined ? {} : { durationMs: Math.max(0, timestamp - span.startedAt) }),
        });
        return;
      }
      case "auto_retry_start":
        this.activeSpans.set("retry", { label: "automatic retry", startedAt: timestamp });
        this.push({
          timestamp,
          label: "automatic retry started",
          status: "warn",
          detail: `attempt ${event.attempt} of ${event.maxAttempts}`,
        });
        return;
      case "auto_retry_end": {
        const span = this.activeSpans.get("retry");
        this.activeSpans.delete("retry");
        this.push({
          timestamp,
          label: "automatic retry ended",
          status: event.success ? "ok" : "error",
          detail: `attempt ${event.attempt}`,
          ...(span === undefined ? {} : { durationMs: Math.max(0, timestamp - span.startedAt) }),
        });
        return;
      }
      case "summarization_retry_scheduled":
        this.push({
          timestamp,
          label: "summarization retry scheduled",
          status: "warn",
          detail: `attempt ${event.attempt} of ${event.maxAttempts}`,
        });
        return;
      case "summarization_retry_attempt_start":
        this.push({
          timestamp,
          label: "summarization retry started",
          status: "active",
          detail: event.source,
        });
        return;
      case "summarization_retry_finished":
        this.push({
          timestamp,
          label: "summarization retry finished",
          status: "ok",
        });
        return;
      case "session_info_changed":
        this.push({
          timestamp,
          label: "session metadata changed",
          status: "info",
        });
        return;
      case "thinking_level_changed":
        this.push({
          timestamp,
          label: "thinking level changed",
          status: "info",
          detail: event.level,
        });
        return;
      case "entry_appended":
        this.push({
          timestamp,
          label: "session entry appended",
          status: "info",
          detail: event.entry.type,
        });
        return;
      case "checkpoint_snapshot_failed":
        this.push({
          timestamp,
          label: "checkpoint snapshot failed",
          status: "error",
          detail: "session checkpoint could not be written",
        });
        return;
    }
  }

  snapshot(): readonly DebugTraceEntry[] {
    return [...this.entries].toReversed();
  }

  /** Return bounded lifecycle history across turns without exposing event content. */
  snapshotHistory(): readonly DebugTraceEntry[] {
    return [...this.historyEntries].toReversed();
  }

  private push(entry: DebugTraceEntry): void {
    this.entries.push(entry);
    if (this.entries.length > this.limit) {
      this.entries.splice(0, this.entries.length - this.limit);
    }
    this.historyEntries.push(entry);
    if (this.historyEntries.length > this.historyLimit) {
      this.historyEntries.splice(0, this.historyEntries.length - this.historyLimit);
    }
  }
}
