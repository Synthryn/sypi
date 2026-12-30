import type {
  ApprovalDetail,
  AskEntity,
  Entities,
  JobEntity,
  TodoPhase,
  ToolCallEntity,
  ToolOutcome,
} from "./entities.ts";
import { batchOf, type Mutable } from "./batch.ts";

/**
 * What the runtime projection reports, already addressed by stable IDs. `seq` is per session and
 * strictly increasing; a replay or reconnect may redeliver any suffix and the reducer drops it.
 */
interface Base {
  readonly sessionId: string;
  readonly seq: number;
}

export type UiEvent =
  | (Base & { readonly type: "session.opened"; readonly title: string })
  | (Base & {
      readonly type: "message.started";
      readonly messageId: string;
      readonly role: "user" | "assistant" | "system";
      /** Inserts ahead of this message instead of at the end: a saved row that precedes a live one. */
      readonly before?: string;
    })
  | (Base & {
      readonly type: "block.delta";
      readonly messageId: string;
      readonly blockId: string;
      readonly kind?: "text" | "thinking";
      readonly text: string;
      /** `text` is the whole block now, not an addition: the saved reply replaces what streamed. */
      readonly replace?: true;
    })
  | (Base & {
      readonly type: "toolcall.started";
      readonly messageId: string;
      readonly toolCallId: string;
      readonly name: string;
      readonly input: string;
    } & Pick<ToolCallEntity, "refused" | "original">)
  | (Base & {
      readonly type: "toolcall.output";
      readonly toolCallId: string;
      readonly text: string;
      /** The text is the whole output, replacing what was shown (a placeholder gives way to the result). */
      readonly replace?: true;
      readonly noResult?: true;
    })
  | (Base & {
      readonly type: "toolcall.finished";
      readonly toolCallId: string;
      readonly name?: string; // A call first seen before the runtime could name it.
      readonly ok: boolean;
      /** The runtime could not confirm how the call ended: neither a success nor a confirmed failure. */
      readonly unknown?: boolean;
      /** A command's exit code, when the runtime reported one. */
      readonly exitCode?: number;
      /** The call's arguments as the runtime now reads them back; the ones seen while it ran may have been a stub. */
      readonly input?: string;
    } & Pick<ToolCallEntity, "refused" | "original">)
  | (Base & {
      readonly type: "approval.requested";
      readonly approvalId: string;
      readonly toolCallId?: string;
      /** The run that raised it; absent for an approval that belongs to no run of this session. */
      readonly runId?: string;
      readonly prompt: string;
      /** May arrive in a later event for an approval already pending; the first one sticks. */
      readonly detail?: ApprovalDetail;
    })
  | (Base & {
      readonly type: "approval.resolved";
      readonly approvalId: string;
      readonly approved: boolean;
    })
  | (Base &
      Omit<AskEntity, "id" | "sessionId" | "status"> & {
        readonly type: "ask.requested";
        readonly askId: string;
      })
  | (Base & { readonly type: "ask.resolved"; readonly askId: string })
  | (Base & { readonly type: "job.updated"; readonly job: Omit<JobEntity, "sessionId"> })
  | (Base & {
      readonly type: "message.failed";
      /** The message's text is what had arrived before it failed, not a failure message. */
      readonly partial?: boolean;
      readonly messageId: string;
      readonly reason?: string;
      /** The session cannot continue: retrying the same request cannot work. */
      readonly blocked?: true;
      /** A plugin refused the request: the card says who and why, and the next message can proceed. */
      readonly refused?: true;
      /** The turn stopped at its model-request limit: Continue resumes it. */
      readonly limit?: true;
      /** A tool's effects are unknown: only a fork or a new session goes on. */
      readonly unknown?: true;
      /** A crash cut the turn off with no saved ending: the person may offer to continue it. */
      readonly interrupted?: true;
    })
  | (Base & {
      readonly type: "run.started";
      readonly runId: string;
      /** The runtime execution carrying the run; MCP consent prompts name it. */
      readonly executionId?: string;
    })
  | (Base & {
      readonly type: "run.finished";
      readonly runId: string;
      readonly status: "done" | "failed" | "cancelled";
    })
  | (Base & { readonly type: "run.intent"; readonly text: string })
  | (Base & {
      readonly type: "tool.started";
      readonly callId: string;
      readonly tool: string;
      readonly startedAt: number;
    })
  | (Base & {
      readonly type: "tool.elapsed";
      readonly callId: string;
      readonly elapsedMs: number;
      readonly tail?: string;
    })
  | (Base & {
      readonly type: "tool.finished";
      readonly callId: string;
      readonly elapsedMs: number;
      readonly outcome: ToolOutcome;
    })
  | (Base & { readonly type: "todo.updated"; readonly phases: readonly TodoPhase[] });

/**
 * Applies every event in order as one batch. Tables and entities are copied at most once per batch (a
 * thousand deltas cost one copy; untouched entities keep identity); unchanged returns `entities`.
 */
export function applyEvents(entities: Entities, events: readonly UiEvent[]): Entities {
  const { tables, edit, add, append } = batchOf(entities);
  let changed = false;
  const ensureMessage = (
    event: Base,
    messageId: string,
    role: "user" | "assistant" | "system",
    before?: string,
  ) => {
    if (tables.messages[messageId] !== undefined) return;
    add("messages", {
      id: messageId,
      sessionId: event.sessionId,
      role,
      blockIds: [],
      toolCallIds: [],
    });
    const owner = edit("sessions", event.sessionId) as Mutable<Entities["sessions"][string]>;
    const at = before === undefined ? -1 : owner.messageIds.indexOf(before);
    if (at < 0) append(owner, "messageIds", messageId, false);
    else owner.messageIds = owner.messageIds.toSpliced(at, 0, messageId);
  };
  for (const event of events) {
    let session = tables.sessions[event.sessionId];
    if (session !== undefined && event.seq <= session.cursor) continue;
    if (session === undefined) {
      add("sessions", { id: event.sessionId, title: "", messageIds: [], runIds: [], cursor: 0 });
    }
    session = edit("sessions", event.sessionId);
    if (session === undefined) continue;
    (session as Mutable<typeof session>).cursor = event.seq;
    changed = true;

    switch (event.type) {
      case "session.opened":
        (session as Mutable<typeof session>).title = event.title;
        break;
      case "message.started":
        ensureMessage(event, event.messageId, event.role, event.before);
        break;
      case "message.failed": {
        ensureMessage(event, event.messageId, "assistant");
        const failed = edit("messages", event.messageId);
        if (failed !== undefined) {
          failed.failure = {
            ...(event.reason === undefined ? {} : { reason: event.reason }),
            ...(event.blocked === true ? { blocked: true } : {}),
            ...(event.refused === true ? { refused: true } : {}),
            ...(event.unknown === true ? { unknown: true } : {}),
            ...(event.limit === true ? { limit: true } : {}),
            ...(event.interrupted === true ? { interrupted: true } : {}),
            ...(event.partial === true ? { partial: true } : {}),
          };
        }
        break;
      }
      case "block.delta": {
        ensureMessage(event, event.messageId, "assistant");
        const block = edit("blocks", event.blockId);
        if (block === undefined) {
          add("blocks", {
            id: event.blockId,
            messageId: event.messageId,
            kind: event.kind ?? "text",
            text: event.text,
          });
          const message = edit("messages", event.messageId);
          if (message !== undefined) append(message, "blockIds", event.blockId);
        } else block.text = event.replace === true ? event.text : block.text + event.text;
        break;
      }
      case "toolcall.started":
        ensureMessage(event, event.messageId, "assistant");
        if (tables.toolCalls[event.toolCallId] === undefined) {
          add("toolCalls", {
            id: event.toolCallId,
            messageId: event.messageId,
            name: event.name,
            input: event.input,
            output: "",
            status: "running",
            ...(event.refused === true ? { refused: true } : {}),
            ...(event.original === undefined ? {} : { original: event.original }),
          });
          const message = edit("messages", event.messageId);
          if (message !== undefined) append(message, "toolCallIds", event.toolCallId);
        }
        break;
      case "toolcall.output": {
        const call = edit("toolCalls", event.toolCallId);
        if (call !== undefined) {
          call.output = event.replace === true ? event.text : call.output + event.text;
          if (event.noResult === true) call.noResult = true;
          else delete call.noResult;
        }
        break;
      }
      case "toolcall.finished": {
        const call = edit("toolCalls", event.toolCallId);
        if (call !== undefined) {
          call.status = event.unknown === true ? "unknown" : event.ok ? "done" : "failed";
          if (event.exitCode !== undefined) call.exitCode = event.exitCode;
          if (event.name !== undefined) call.name = event.name;
          if (event.input !== undefined) call.input = event.input;
          if (event.original !== undefined) call.original = event.original;
          if (event.refused === true) call.refused = true;
        }
        break;
      }
      case "approval.requested":
        if (tables.approvals[event.approvalId] === undefined) {
          add("approvals", {
            id: event.approvalId,
            sessionId: event.sessionId,
            toolCallId: event.toolCallId,
            ...(event.runId === undefined ? {} : { runId: event.runId }),
            prompt: event.prompt,
            status: "pending",
            ...(event.detail === undefined ? {} : { detail: event.detail }),
          });
        } else {
          const approval = edit("approvals", event.approvalId);
          if (approval !== undefined && approval.status === "pending") {
            if (event.detail !== undefined) approval.detail = event.detail;
            if (event.toolCallId !== undefined) approval.toolCallId = event.toolCallId;
            if (event.runId !== undefined) approval.runId = event.runId;
          }
        }
        break;
      case "approval.resolved": {
        const approval = edit("approvals", event.approvalId);
        if (approval !== undefined) approval.status = event.approved ? "approved" : "denied";
        break;
      }
      case "ask.requested":
        if (tables.asks[event.askId] === undefined) {
          add("asks", {
            id: event.askId,
            sessionId: event.sessionId,
            callId: event.callId,
            mode: event.mode,
            question: event.question,
            options: event.options,
            recommended: event.recommended,
            deadline: event.deadline,
            ...(event.timeoutAnswersNothing ? { timeoutAnswersNothing: true } : {}),
            ...(event.origin ? { origin: event.origin } : {}),
            ...(event.change ? { change: event.change } : {}),
            status: "pending",
          });
        }
        break;
      case "ask.resolved": {
        const ask = edit("asks", event.askId);
        if (ask !== undefined) ask.status = "resolved";
        break;
      }
      case "job.updated": {
        const known = tables.jobs[event.job.id];
        // A job that ended stays as it ended, whatever a late running report says.
        if (known !== undefined && known.status !== "running") break;
        if (known === undefined) add("jobs", { ...event.job, sessionId: event.sessionId });
        else Object.assign(edit("jobs", event.job.id) ?? {}, event.job);
        break;
      }
      case "run.started":
        if (tables.runs[event.runId] === undefined) {
          add("runs", {
            id: event.runId,
            sessionId: event.sessionId,
            status: "running",
            ...(event.executionId === undefined ? {} : { executionId: event.executionId }),
          });
          append(session, "runIds", event.runId);
        } else {
          const run = edit("runs", event.runId) ?? { status: "", executionId: undefined };
          run.status = "running";
          run.executionId = event.executionId ?? run.executionId;
        }
        if (tables.activity[event.sessionId] !== undefined) {
          (edit("activity", event.sessionId) ?? { intent: "" }).intent = "";
        }
        break;
      case "run.finished": {
        const run = edit("runs", event.runId);
        if (run !== undefined) run.status = event.status;
        // What ended with the run no longer runs: its stated intent and any tool it left open.
        if (tables.activity[event.sessionId] !== undefined) {
          (edit("activity", event.sessionId) ?? { intent: "" }).intent = "";
        }
        for (const timing of Object.values(tables.toolTimings)) {
          if (timing.sessionId === event.sessionId && timing.status === "running") {
            const open = edit("toolTimings", timing.id);
            if (open !== undefined) open.status = "stopped";
          }
        }
        break;
      }
      case "run.intent":
      case "todo.updated": {
        if (tables.activity[event.sessionId] === undefined) {
          add("activity", { id: event.sessionId, intent: "", todos: [] });
        }
        const activity = edit("activity", event.sessionId);
        if (activity === undefined) break;
        if (event.type === "run.intent") activity.intent = event.text;
        else activity.todos = event.phases;
        break;
      }
      case "tool.started":
        if (tables.toolTimings[event.callId] === undefined) {
          add("toolTimings", {
            id: event.callId,
            sessionId: event.sessionId,
            tool: event.tool,
            startedAt: event.startedAt,
            elapsedMs: 0,
            status: "running",
          });
        }
        break;
      case "tool.elapsed": {
        const timing = edit("toolTimings", event.callId);
        if (timing?.status === "running") timing.elapsedMs = event.elapsedMs;
        if (event.tail !== undefined) {
          const call = edit("toolCalls", event.callId);
          if (call?.status === "running") call.output = event.tail;
        }
        break;
      }
      case "tool.finished": {
        const timing = edit("toolTimings", event.callId);
        if (timing !== undefined) {
          timing.elapsedMs = event.elapsedMs;
          timing.status = event.outcome;
        }
        break;
      }
    }
  }
  return changed ? tables : entities;
}
