import type {
  AskOption,
  SettingChange,
  JobStatus,
  TodoPhase,
  TodoStatus,
  ToolOutcome,
} from "../../../../packages/protocol/src/event-contract.ts";

export type { JobStatus, TodoPhase, TodoStatus, ToolOutcome };

/** The normalized transcript model: flat tables keyed by stable IDs, parents hold child ID lists. */
type Table<T> = Readonly<Record<string, T>>;

interface SessionEntity {
  readonly id: string;
  readonly title: string;
  readonly messageIds: readonly string[];
  /** The leading `messageIds` that are saved history (loaded in pages), not live work. */
  readonly historyIds?: readonly string[];
  readonly runIds: readonly string[];
  /** Highest event sequence applied; anything at or below it is a replayed duplicate. */
  readonly cursor: number;
}

export interface MessageEntity {
  readonly id: string;
  readonly sessionId: string;
  readonly role: "user" | "assistant" | "system";
  readonly blockIds: readonly string[];
  readonly toolCallIds: readonly string[];
  /** Set when the provider failed this turn; `reason` is what it said, when it said anything. */
  readonly failure?: {
    readonly reason?: string;
    readonly blocked?: true;
    readonly refused?: true;
    readonly limit?: true;
    /** A tool's effects are unknown: the session takes no further prompts. */
    readonly unknown?: true;
    /** A crash cut the turn off: the card offers to continue it, only when the person chooses. */
    readonly interrupted?: true;
    /** The text is the reply that had arrived before the failure. */
    readonly partial?: true;
  };
}

export interface BlockEntity {
  readonly id: string;
  readonly messageId: string;
  readonly kind: "text" | "thinking";
  readonly text: string;
}

export interface ToolCallEntity {
  readonly id: string;
  readonly messageId: string;
  readonly name: string;
  readonly input: string;
  readonly output: string;
  readonly status: "running" | "done" | "failed" | "unknown";
  /** The call never ran: a package, a permission rule or the person refused it. */
  readonly refused?: true;
  /** `output` is the runtime's own line for a call whose output it has not. */
  readonly noResult?: true;
  /** A command's exit code, when the runtime reported one. */
  readonly exitCode?: number;
  /** Where the runtime stored the call's full output, when it kept one. */
  readonly original?: { readonly submissionId: string; readonly effectId: string };
}

/** What a file write would change, as the runtime worked it out: a unified diff, masked and bounded. */
export interface ApprovalDiff {
  readonly patch: string;
  readonly added: number;
  readonly removed: number;
  /** The runtime cut the patch at its bound; the counts still describe the whole change. */
  readonly truncated: boolean;
  /** Changes (zero-based) that hide a secret: they can be kept or dropped but not rewritten. */
  readonly masked?: readonly number[];
  /** The file's lines before and after, when the change removes most of it. */
  readonly shrinks?: { readonly from: number; readonly to: number };
}

/** What the runtime says it is being asked to allow; absent until the runtime reports it. */
export interface ApprovalDetail {
  readonly tool: string;
  /** The exact arguments, one per line, as the runtime reports them. */
  readonly arguments: string;
  /** What a lasting grant would cover. */
  readonly scope: string;
  /** What "Always allow" would let through later, in words; absent where it is not offered or covers this request only. */
  readonly covers?: string;
  /** The change a file edit or write would make, for the panel to draw; absent when it could not be worked out. */
  readonly diff?: ApprovalDiff;
  /** What of a file change cannot be shown, said wherever a person allows it; absent when all of it can. */
  readonly unshown?: string;
  /** Folders a file write would create first, as the runtime lists them (`.sypi/`). */
  readonly createsFolders?: readonly string[];
  /** A package asks to run one of its tools; any change the tool makes asks again on its own. */
  readonly runsTool?: true;
  /** What the runtime offers to allow for good beyond the exact request; absent for none. */
  readonly patterns?: readonly ApprovalPattern[];
  /** The runtime can allow exactly this request again for the rest of the session. */
  readonly session?: true;
  /** The tool asks on every call: no session or lasting grant is offered. */
  readonly everyCall?: true;
  /** A configured MCP server's tool: a client without the dock answers it from the prompt itself. */
  readonly mcp?: true;
  /** Part of what it asks for is masked or left out: it must be revealed before it can be allowed. */
  readonly hidden?: true;
  /** Why the runtime treats this command as critical: it asks even when every command is approved. */
  readonly critical?: string;
  /** Why the runtime offers nothing beyond allowing once (an isolated agent's commands always ask); shown as a calm note. */
  readonly unavailable?: string;
}

/** One way to allow a command from now on, with the exact words for what it covers. */
export interface ApprovalPattern {
  /** Names the offer to the runtime control; stable for one approval. */
  readonly id: string;
  readonly mode: "exact" | "positions" | "program-in-folder";
  readonly scope: string;
  /** The runtime's warning for it. */
  readonly risk: string;
  readonly highRisk: boolean;
}

/** A question the model asked the person mid-run; it leaves `pending` when answered, skipped, timed out or cancelled. */
export interface AskEntity {
  /** The runtime's question ID, the one an answer names. */
  readonly id: string;
  readonly sessionId: string;
  readonly callId: string;
  readonly mode: "single" | "multiple" | "text";
  readonly question: string;
  readonly options: readonly AskOption[];
  /** Labels of the options the model recommends. */
  readonly recommended: readonly string[];
  /** Epoch milliseconds when the question answers itself (or closes unanswered); null waits for ever. */
  readonly deadline: number | null;
  /** Set when a timeout answers nothing: the asker asks again later, so the card shows no countdown. */
  readonly timeoutAnswersNothing?: true;
  /** Set only when the host asks on a package's behalf (a permission request), never for the model's own questions. */
  readonly origin?: { readonly id: string; readonly origin: string };
  /** Set when the agent proposed a settings change: the card shows this exact key and value. */
  readonly change?: SettingChange;
  readonly status: "pending" | "resolved";
}

/** A command the agent started in the background, as of the runtime's latest report of it. */
export interface JobEntity {
  /** The runtime's job ID, the one cancel and output name. */
  readonly id: string;
  readonly sessionId: string;
  /** The tool call that started it. */
  readonly callId: string;
  /** The command as the approval card showed it, already redacted. */
  readonly label: string;
  readonly status: JobStatus;
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly exitCode: number | null;
  readonly signal: string | null;
  /** Bytes the job wrote in all. */
  readonly outputBytes: number;
  /** The newest output, redacted. */
  readonly tail: string;
  /** The window first heard of this job already over, and no window had been told of its ending. */
  readonly unseen?: boolean;
}

export interface ApprovalEntity {
  readonly id: string;
  readonly sessionId: string;
  readonly toolCallId: string | undefined;
  /** The run (submission) of this session that raised it; absent when it belongs to none. */
  readonly runId?: string;
  readonly prompt: string;
  readonly detail?: ApprovalDetail;
  readonly status: "pending" | "approved" | "denied";
}

export interface RunEntity {
  readonly id: string;
  readonly sessionId: string;
  readonly status: "running" | "done" | "failed" | "cancelled";
  readonly executionId?: string | undefined;
}

/** What the agent is doing now, per session: the latest stated intent and the plan. */
interface ActivityEntity {
  /** The session ID. */
  readonly id: string;
  /** Latest `run.intent` text; empty before any. */
  readonly intent: string;
  readonly todos: readonly TodoPhase[];
}

/** Runtime-measured timing of one tool call, keyed by the runtime's call ID. */
interface ToolTimingEntity {
  readonly id: string;
  readonly sessionId: string;
  readonly tool: string;
  readonly startedAt: number;
  readonly elapsedMs: number;
  readonly status: "running" | ToolOutcome;
}

export interface Entities {
  readonly sessions: Table<SessionEntity>;
  readonly messages: Table<MessageEntity>;
  readonly blocks: Table<BlockEntity>;
  readonly toolCalls: Table<ToolCallEntity>;
  readonly approvals: Table<ApprovalEntity>;
  readonly asks: Table<AskEntity>;
  readonly jobs: Table<JobEntity>;
  readonly runs: Table<RunEntity>;
  readonly activity: Table<ActivityEntity>;
  readonly toolTimings: Table<ToolTimingEntity>;
}

export const EMPTY_ENTITIES: Entities = {
  sessions: {},
  messages: {},
  blocks: {},
  toolCalls: {},
  approvals: {},
  asks: {},
  jobs: {},
  runs: {},
  activity: {},
  toolTimings: {},
};
