import type { ExecutionIdentity } from "./handshake-contract.ts";

export const PROTOCOL_MAJOR = 1;

export const MAX_PROJECTION_ENTRIES = 128;

export const MAX_ACTIVITY_TEXT = 1024;

export interface EventHistoryIdentity {
  readonly runtimeId: string;
  readonly historyId: string;
  readonly sessionId: string;
}

export interface EventProtocolVersion {
  readonly major: number;
  readonly minor: number;
}

type SubmissionDisposition = "started" | "queued" | "handled" | "suspended";
export type SubmissionTerminal = "completed" | "failed" | "cancelled";

export type TodoStatus = "pending" | "in_progress" | "done" | "dropped";
export interface TodoItem {
  readonly content: string;
  readonly status: TodoStatus;
}
export interface TodoPhase {
  readonly name: string;
  readonly items: readonly TodoItem[];
}
export type ToolOutcome = "completed" | "failed" | "denied" | "stopped";

export const JOB_STATUSES = ["running", "exited", "failed", "cancelled", "timed_out"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const ASK_MODES = ["single", "multiple", "text"] as const;
export type AskMode = (typeof ASK_MODES)[number];
export const ASK_OUTCOMES = ["answered", "skipped", "timed-out", "cancelled"] as const;
export type AskOutcome = (typeof ASK_OUTCOMES)[number];
export interface AskOption {
  readonly label: string;
  readonly description: string | null;
}

/** The three answers the host offers to a setting change the agent proposed; the first is the safe one. */
export const SETTING_CHANGE_CHOICES = {
  decline: "Decline",
  session: "Until SyPi restarts",
  save: "Save to my settings",
} as const;
/** A settings change the agent proposed: the setting's key and the new value as text. */
export interface SettingChange {
  readonly key: string;
  readonly value: string;
}

/** Observational run activity: it never changes the replay projection, only the cursor. */
export type ActivityEvent =
  | { readonly kind: "todo.updated"; readonly phases: readonly TodoPhase[] }
  | {
      readonly kind: "ask.requested";
      readonly clientId: string;
      readonly submissionId: string;
      readonly callId: string;
      /** Names this question in `client.ask.answer`; unique per question. */
      readonly askId: string;
      readonly mode: AskMode;
      readonly question: string;
      readonly options: readonly AskOption[];
      /**
       * Labels of the options the model recommends; also what a timeout answers, unless
       * `timeoutAnswersNothing` is set.
       */
      readonly recommended: readonly string[];
      /**
       * Epoch milliseconds when the question answers itself (or, with `timeoutAnswersNothing`, closes
       * unanswered), or null when it waits for ever.
       */
      readonly deadline: number | null;
      /** Set only when a timeout answers nothing: the asker takes no answer and asks again later. */
      readonly timeoutAnswersNothing?: true;
      /** Set only when the host itself asks on a package's behalf (never by the model): who asks. */
      readonly origin?: { readonly id: string; readonly origin: string };
      /** Set only when the agent proposed a settings change: the card shows exactly this change. */
      readonly change?: SettingChange;
    }
  | {
      readonly kind: "ask.resolved";
      readonly clientId: string;
      readonly submissionId: string;
      readonly callId: string;
      readonly askId: string;
      readonly outcome: AskOutcome;
    }
  | {
      /** A background command started, wrote output or ended; each event is the job's whole state. */
      readonly kind: "job.updated";
      readonly clientId: string;
      readonly submissionId: string;
      /** The `command` call that started the job. */
      readonly callId: string;
      readonly jobId: string;
      readonly label: string;
      readonly status: JobStatus;
      readonly startedAt: number;
      readonly endedAt: number | null;
      readonly exitCode: number | null;
      readonly signal: string | null;
      /** Bytes the job wrote in all. */
      readonly outputBytes: number;
      /** The newest output, possibly empty. */
      readonly tail: string;
    }
  | {
      readonly kind: "run.intent";
      readonly clientId: string;
      readonly submissionId: string;
      readonly callId: string;
      readonly text: string;
      readonly source: "model" | "derived";
    }
  | {
      readonly kind: "tool.started";
      readonly clientId: string;
      readonly submissionId: string;
      readonly callId: string;
      readonly tool: string;
      readonly startedAt: number;
      readonly timeoutMs: number | null;
    }
  | {
      readonly kind: "tool.elapsed";
      readonly clientId: string;
      readonly submissionId: string;
      readonly callId: string;
      readonly elapsedMs: number;
      /** The last lines a running command has printed, control characters escaped. */
      readonly tail?: string;
    }
  | {
      readonly kind: "tool.finished";
      readonly clientId: string;
      readonly submissionId: string;
      readonly callId: string;
      readonly elapsedMs: number;
      readonly outcome: ToolOutcome;
    };

export type LifecycleEvent =
  | ActivityEvent
  | {
      readonly kind: "submission.accepted";
      readonly submissionId: string;
      readonly clientId: string;
      readonly disposition: SubmissionDisposition;
      readonly execution: ExecutionIdentity | null;
    }
  | {
      readonly kind: "submission.started";
      readonly submissionId: string;
      readonly clientId: string;
      readonly execution: ExecutionIdentity;
    }
  | {
      readonly kind: "submission.removed";
      readonly submissionId: string;
      readonly clientId: string;
    }
  | {
      readonly kind: "submission.suspended";
      readonly submissionId: string;
      readonly clientId: string;
    }
  | {
      readonly kind: "submission.resumed";
      readonly submissionId: string;
      readonly clientId: string;
    }
  | {
      readonly kind: "approval.resolved";
      readonly approvalId: string;
      readonly submissionId: string;
      readonly clientId: string;
      readonly execution: ExecutionIdentity;
      readonly decision: "approved" | "denied" | "cancelled";
    }
  | {
      readonly kind: "submission.terminal";
      readonly submissionId: string;
      readonly clientId: string;
      readonly outcome: SubmissionTerminal;
    }
  | { readonly kind: "stream.completed"; readonly execution: ExecutionIdentity }
  | {
      readonly kind: "approval.waiting";
      readonly approvalId: string;
      readonly submissionId: string;
      readonly clientId: string;
      readonly execution: ExecutionIdentity;
    }
  | { readonly kind: "runtime.quiescence"; readonly state: "active" | "quiescent" };

export interface EventEnvelope {
  readonly kind: "event";
  readonly version: EventProtocolVersion;
  readonly identity: EventHistoryIdentity;
  readonly cursor: string;
  readonly event: LifecycleEvent;
}

export interface ProjectedSubmission {
  readonly submissionId: string;
  readonly clientId: string;
  readonly disposition: SubmissionDisposition;
  readonly execution: ExecutionIdentity | null;
  /** Null means no terminal event is present; the field itself is required. */
  readonly terminal: SubmissionTerminal | null;
}

export interface ProjectedApproval {
  readonly approvalId: string;
  readonly submissionId: string;
  readonly clientId: string;
  readonly execution: ExecutionIdentity;
}

export interface EventProjectionState {
  readonly submissions: readonly ProjectedSubmission[];
  readonly completedStreams: readonly ExecutionIdentity[];
  readonly waitingApprovals: readonly ProjectedApproval[];
  readonly runtime: "unknown" | "active" | "quiescent";
}

export interface EventProjectionSnapshot {
  readonly kind: "snapshot";
  readonly version: EventProtocolVersion;
  readonly identity: EventHistoryIdentity;
  readonly cursor: string;
  readonly state: EventProjectionState;
  /** Bounded cursor receipts let reconnects recognize recent identical frames. */
  readonly recent: readonly EventEnvelope[];
}

export interface EventProjection extends EventProjectionState {
  readonly version: EventProtocolVersion;
  readonly identity: EventHistoryIdentity;
  readonly cursor: string;
  readonly recent: readonly EventEnvelope[];
}

export type ReplayResult =
  | {
      readonly status: "applied";
      readonly projection: EventProjection;
      readonly duplicates: number;
    }
  | {
      readonly status: "repair-required";
      readonly reason:
        | "cursor-gap"
        | "stale-cursor"
        | "runtime-mismatch"
        | "history-mismatch"
        | "session-mismatch"
        | "unsupported-major";
    }
  | {
      readonly status: "conflict";
      readonly reason: "cursor-payload-mismatch" | "lifecycle-conflict";
    }
  | {
      readonly status: "rejected";
      readonly reason: "invalid-frame" | "invalid-snapshot" | "invalid-event" | "limit-exceeded";
    };

export interface Receipt {
  readonly frame: EventEnvelope;
  readonly logicalIdentity: string;
}

export interface ParsedSnapshot extends EventProjectionSnapshot {
  readonly receipts: readonly Receipt[];
}

export interface MutableState {
  readonly submissions: Map<string, ProjectedSubmission>;
  readonly completedStreams: Map<string, ExecutionIdentity>;
  readonly approvals: Map<string, ProjectedApproval>;
  runtime: EventProjectionState["runtime"];
}
