/** The normalized transcript model: flat tables keyed by stable IDs, parents hold child ID lists. */
export type Table<T> = Readonly<Record<string, T>>;

export interface SessionEntity {
  readonly id: string;
  readonly title: string;
  readonly messageIds: readonly string[];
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
  readonly status: "running" | "done" | "failed";
}

export interface ApprovalEntity {
  readonly id: string;
  readonly sessionId: string;
  readonly toolCallId: string | undefined;
  readonly prompt: string;
  readonly status: "pending" | "approved" | "denied";
}

export interface RunEntity {
  readonly id: string;
  readonly sessionId: string;
  readonly status: "running" | "done" | "failed" | "cancelled";
}

export interface Entities {
  readonly sessions: Table<SessionEntity>;
  readonly messages: Table<MessageEntity>;
  readonly blocks: Table<BlockEntity>;
  readonly toolCalls: Table<ToolCallEntity>;
  readonly approvals: Table<ApprovalEntity>;
  readonly runs: Table<RunEntity>;
}

export const EMPTY_ENTITIES: Entities = {
  sessions: {},
  messages: {},
  blocks: {},
  toolCalls: {},
  approvals: {},
  runs: {},
};
