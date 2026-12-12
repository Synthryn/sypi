import type { SessionModel } from "../../runtime/src/sessions/session-state.ts";
import type { EventProjection, TodoPhase } from "../../protocol/src/event-contract.ts";
import type { PrivateRuntimeSnapshot } from "../../runtime/src/service/application/types.ts";
import type { AskActivity, JobActivity } from "./run-activity.ts";

/** One streamed transcript entry, independent of any UI toolkit. */
export interface StreamEntry {
  readonly id: string;
  readonly kind: "assistant" | "tool" | "reasoning" | "system";
  readonly status: "queued" | "running" | "completed" | "failed" | "cancelled";
  readonly title?: string;
  readonly content: string;
  readonly tool?: string;
  readonly error?: string;
}

/** The client view of the runtime: connection, active profile, event projection and transcript. */
export type RuntimeTranscriptEntry = (
  | StreamEntry
  | {
      readonly id: string;
      readonly kind: "assistant" | "tool" | "system";
      readonly status: "unknown";
      readonly title?: string;
      readonly content: string;
      readonly error?: string;
    }
  | {
      readonly id: string;
      readonly kind: "user";
      readonly status: "completed";
      readonly title?: string;
      readonly content: string;
    }
) & {
  readonly canonicalMessage?: true;
  /** The tool's name, when the runtime could read the call back. */
  readonly tool?: string;
  /** The tool call's arguments as a JSON object string. */
  readonly input?: string;
  /** The call never ran: a package, a permission rule or the person refused it. */
  readonly refused?: true;
  /** A command's exit code. */
  readonly exitCode?: number;
  readonly durationMs?: number;
  /** A compaction marker's count of records its summary replaced. */
  readonly replaced?: number;
  readonly original?: {
    readonly submissionId: string;
    readonly effectId: string;
  };
};

export interface RuntimeClientSnapshot {
  readonly connection: "connected" | "disconnected";
  readonly profile: { readonly id: string; readonly label: string };
  /** The selected session: its own id, the profile it runs under, and the model it chose over that profile's. */
  readonly session: {
    readonly id: string;
    readonly homeProfileId: string;
    /** The directory the session works in, when the runtime reports one. */
    readonly cwd?: string;
    readonly model?: SessionModel;
  };
  readonly projection: EventProjection;
  readonly transcript: readonly RuntimeTranscriptEntry[];
  readonly selectionRevision?: string;
  /** The todo list at snapshot time; later `todo.updated` events replace it. */
  readonly todos?: readonly TodoPhase[];
  /** Questions waiting for an answer at snapshot time; a late attach shows them. */
  readonly asks?: readonly AskActivity[];
  /** The session's jobs at snapshot time; an ending a snapshot passed is only here. */
  readonly jobs?: readonly JobActivity[];
  readonly queue?: NonNullable<PrivateRuntimeSnapshot["queue"]>;
}
