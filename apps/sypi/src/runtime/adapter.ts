import {
  BLOCKED_SESSION_TITLE,
  TURN_LIMIT_TITLE,
} from "../../../../packages/protocol/src/blocked-session.ts";
import type { EventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import type { RunActivityView } from "../../../../packages/client/src/run-activity.ts";
import type { ApprovalDetail } from "../state/entities.ts";
import type { ClientStore } from "../state/client-store.ts";
import type { UiEvent } from "../state/events.ts";
import { spentReply } from "./rounds.ts";

/** A transcript row in the shape both the real client and the fixture produce. */
export interface RuntimeEntry {
  readonly id: string;
  readonly kind: "user" | "assistant" | "reasoning" | "tool" | "system";
  readonly status: "queued" | "running" | "completed" | "failed" | "cancelled" | "unknown";
  readonly title?: string;
  readonly content: string;
  /** Why a failed turn failed, in the provider's words: either field, when the runtime has one. */
  readonly reason?: string;
  readonly error?: string;
  readonly tool?: string;
  /** The tool call's JSON arguments, when the runtime could read them back. */
  readonly input?: string;
  readonly exitCode?: number;
  readonly durationMs?: number;
  /** A compaction marker's count of records its summary replaced. */
  readonly replaced?: number;
  /** Where the runtime stored this tool call's full output, when it kept one. */
  readonly original?: { readonly submissionId: string; readonly effectId: string };
}

/** What one runtime attachment knows; `RuntimeClientSnapshot` and the fixture snapshot both fit. */
export interface RuntimeView {
  readonly profile: { readonly label: string };
  readonly projection: EventProjection;
  readonly transcript: readonly RuntimeEntry[];
  /** Todos (snapshot todos included), the stated intent and tool timing; absent when the source has none. */
  readonly activity?: RunActivityView;
  /** What each waiting approval asks for, by approval ID, for the ones the runtime has described. */
  readonly approvalDetails?: Readonly<Record<string, ApprovalDetail>>;
  /** Approvals that wait outside the session's own projection (the user's `!` commands), by ID. */
  readonly waitingElsewhere?: readonly string[];
}

/**
 * The runtime keeps one pre-admitted `ready-` submission open so the next prompt has an execution
 * to run in. It is the idle composer's slot, not work, so it is neither a run nor stoppable.
 */
export const isPromptSlot = (submissionId: string): boolean => submissionId.startsWith("ready-");

type Draft<E> = E extends UiEvent ? Omit<E, "sessionId" | "seq"> : never;

/**
 * Turns the runtime's state into `UiEvent`s. Every pass compares the view with what the store
 * already holds, so redelivering a snapshot, reattaching or resyncing emits nothing twice: IDs come
 * from the runtime (entry and submission IDs) and `seq` continues from the session's cursor.
 */
/** The words a runtime-supplied system line (a compaction marker) is drawn with; the user's settings own them. */
export type SystemText = (entry: RuntimeEntry) => string;

/** What a running turn has shown so far; either text may be absent. */
export interface LiveTurn {
  readonly sessionId: string;
  readonly submissionId: string;
  readonly user?: string;
  readonly assistant?: string;
}

export function createRuntimeAdapter(
  client: ClientStore,
  options: {
    readonly systemText?: SystemText;
    /** Saved text that changed without growing replaces what is shown (a view of someone else's transcript). */
    readonly replaceChanged?: boolean;
  } = {},
): {
  ingest(view: RuntimeView): void;
  live(turn: LiveTurn): void;
  progress(params: unknown): void;
} {
  /** Blocks drawn from a running turn's progress: the saved entry later replaces them whole. */
  const liveBlocks = new Set<string>();
  /** Round text rows already seen: each one, once saved, takes over from the live reply that streamed it. */
  const rounds = new Set<string>();
  /** Replies a running turn started: saved rows of that turn belong ahead of them. */
  const liveReplies = new Set<string>();
  const live = (turn: LiveTurn): void => {
    const entities = client.pending();
    const { sessionId, submissionId } = turn;
    let seq = entities.sessions[sessionId]?.cursor ?? 0;
    const out: UiEvent[] = [];
    for (const [messageId, role, text] of [
      [`user-${submissionId}`, "user", turn.user],
      [`assistant-${submissionId}`, "assistant", turn.assistant],
    ] as const) {
      const blockId = `${messageId}:text`;
      const shown = entities.blocks[blockId]?.text ?? "";
      const delta = appended(shown, text ?? "");
      if (delta === "") continue;
      if (entities.messages[messageId] === undefined) {
        out.push({ type: "message.started", messageId, role, sessionId, seq: ++seq });
      }
      out.push({
        type: "block.delta",
        messageId,
        blockId,
        kind: "text",
        text: delta,
        sessionId,
        seq: ++seq,
      });
      liveBlocks.add(blockId);
      if (role === "assistant") liveReplies.add(messageId);
    }
    if (out.length > 0) client.push(...out);
  };
  return {
    live,
    /** A `runtime.session.progress` notification: the reply so far of a running turn. */
    progress(params) {
      const { identity, submissionId, text } = (params ?? {}) as Record<string, unknown>;
      const sessionId = (identity as { sessionId?: unknown } | undefined)?.sessionId;
      if (
        typeof sessionId === "string" &&
        typeof submissionId === "string" &&
        typeof text === "string"
      ) {
        live({ sessionId, submissionId, assistant: text });
      }
    },
    ingest(view) {
      // Queued events are not in the entities yet; the diff must see them, without a render per view.
      const entities = client.pending();
      const sessionId = view.projection.identity.sessionId;
      let seq = entities.sessions[sessionId]?.cursor ?? 0;
      const out: UiEvent[] = [];
      const emit = (event: Draft<UiEvent>): void => {
        out.push({ ...event, sessionId, seq: ++seq } as UiEvent);
      };

      const title = view.profile.label;
      if (entities.sessions[sessionId]?.title !== title) emit({ type: "session.opened", title });

      // The nearest already-known message after each row, in one backwards pass (linear in rows).
      const following = Array.from<string | undefined>({ length: view.transcript.length });
      let nearest: string | undefined;
      for (let at = view.transcript.length - 1; at >= 0; at--) {
        following[at] = nearest;
        const id = view.transcript[at]?.id;
        if (id !== undefined && entities.messages[id] !== undefined) nearest = id;
      }
      // A reply still streaming has no saved row yet; once it has one, the saved row stands in for it.
      for (const entry of view.transcript) liveReplies.delete(entry.id);
      const streaming = [...liveReplies].findLast((id) => entities.messages[id] !== undefined);
      for (const [index, entry] of view.transcript.entries()) {
        const messageId = entry.id;
        if (entities.messages[messageId] === undefined) {
          // A live reply may already stand where saved rows (tool cards) now belong ahead of it.
          const before = following[index] ?? streaming;
          emit({
            type: "message.started",
            messageId,
            ...(before === undefined ? {} : { before }),
            role: entry.kind === "user" ? "user" : entry.kind === "system" ? "system" : "assistant",
          });
        }
        if (entry.kind === "tool") {
          const call = entities.toolCalls[messageId];
          if (call === undefined) {
            emit({
              type: "toolcall.started",
              messageId,
              toolCallId: messageId,
              name: entry.tool ?? "tool",
              // Without a tool name the title is the call's id, which is nothing to read.
              input: entry.input ?? (entry.tool === undefined ? "" : (entry.title ?? "")),
              ...(entry.original === undefined ? {} : { original: entry.original }),
            });
          }
          const delta = appended(call?.output ?? "", entry.content);
          if (delta !== "") emit({ type: "toolcall.output", toolCallId: messageId, text: delta });
          const finished = entry.status !== "running" && entry.status !== "queued";
          if (finished && (call === undefined || call.status === "running")) {
            emit({
              type: "toolcall.finished",
              toolCallId: messageId,
              ok: entry.status === "completed",
              ...(entry.status === "unknown" ? { unknown: true } : {}),
              ...(entry.exitCode === undefined ? {} : { exitCode: entry.exitCode }),
              ...(entry.original === undefined ? {} : { original: entry.original }),
            });
            const timing = entities.toolTimings[messageId];
            if (entry.durationMs !== undefined && timing === undefined) {
              // Saved and user-run calls have no activity events; their duration still shows.
              emit({
                type: "tool.started",
                callId: messageId,
                tool: entry.tool ?? "tool",
                startedAt: 0,
              });
              emit({
                type: "tool.finished",
                callId: messageId,
                elapsedMs: entry.durationMs,
                outcome:
                  entry.status === "completed"
                    ? "completed"
                    : entry.status === "cancelled"
                      ? "stopped"
                      : "failed",
              });
            }
          }
          if (entry.tool === "shell") {
            // The user's own command is stoppable work: a run while it runs, so Escape reaches it.
            const run = entities.runs[messageId];
            if (run === undefined && entry.status === "running") {
              emit({ type: "run.started", runId: messageId });
            } else if (run?.status === "running" && entry.status !== "running") {
              emit({ type: "run.finished", runId: messageId, status: "done" });
            }
          }
          continue;
        }
        if (
          entry.kind === "assistant" &&
          entry.status === "failed" &&
          entities.messages[messageId]?.failure === undefined
        ) {
          const reason = [entry.reason, entry.error].find(
            (text) => text !== undefined && text !== "",
          );
          emit({
            type: "message.failed",
            messageId,
            ...(reason === undefined ? {} : { reason }),
            ...(entry.title === BLOCKED_SESSION_TITLE ? { blocked: true } : {}),
            ...(entry.title === TURN_LIMIT_TITLE ? { limit: true } : {}),
          });
        }
        const kind = entry.kind === "reasoning" ? "thinking" : "text";
        const blockId = `${messageId}:${kind}`;
        const content =
          entry.kind === "system" ? (options.systemText?.(entry) ?? entry.content) : entry.content;
        const shown = entities.blocks[blockId]?.text ?? "";
        const delta = appended(shown, content);
        if (delta !== "") emit({ type: "block.delta", messageId, blockId, kind, text: delta });
        else if (
          content !== shown &&
          content !== "" &&
          (liveBlocks.has(blockId) || options.replaceChanged === true)
        ) {
          emit({ type: "block.delta", messageId, blockId, kind, text: content, replace: true });
        }
        liveBlocks.delete(blockId);
        const spent = spentReply(messageId, content, rounds, liveBlocks, entities.blocks);
        if (spent !== undefined) emit(spent);
      }

      const { submissions, waitingApprovals, recent } = view.projection;
      for (const submission of submissions) {
        if (isPromptSlot(submission.submissionId)) continue;
        const runId = submission.submissionId;
        const known = entities.runs[runId];
        if (known === undefined && submission.disposition === "started") {
          emit({ type: "run.started", runId });
        }
        if (submission.terminal !== null && (known === undefined || known.status === "running")) {
          if (known === undefined && submission.disposition !== "started") continue;
          emit({
            type: "run.finished",
            runId,
            status: submission.terminal === "completed" ? "done" : submission.terminal,
          });
        }
      }

      const waiting = new Set([
        ...waitingApprovals.map((approval) => approval.approvalId),
        ...(view.waitingElsewhere ?? []),
      ]);
      const runningTool = view.transcript.findLast(
        (entry) => entry.kind === "tool" && entry.status === "running",
      );
      for (const approvalId of waiting) {
        const known = entities.approvals[approvalId];
        const detail = view.approvalDetails?.[approvalId];
        if (known !== undefined && (known.detail !== undefined || detail === undefined)) continue;
        emit({
          type: "approval.requested",
          approvalId,
          ...(runningTool === undefined ? {} : { toolCallId: runningTool.id }),
          prompt: runningTool?.title ?? approvalId,
          ...(detail === undefined ? {} : { detail }),
        });
      }
      for (const approval of Object.values(entities.approvals)) {
        if (approval.sessionId !== sessionId || approval.status !== "pending") continue;
        if (waiting.has(approval.id)) continue;
        const decided = recent.find(
          (frame) =>
            frame.event.kind === "approval.resolved" && frame.event.approvalId === approval.id,
        )?.event;
        emit({
          type: "approval.resolved",
          approvalId: approval.id,
          approved: decided?.kind === "approval.resolved" && decided.decision === "approved",
        });
      }

      const activity = view.activity;
      if (activity !== undefined) {
        const known = entities.activity[sessionId];
        const todos = activity.todos;
        if (JSON.stringify(todos) !== JSON.stringify(known?.todos ?? [])) {
          emit({ type: "todo.updated", phases: todos });
        }
        if (activity.intent !== null && activity.intent.text !== (known?.intent ?? "")) {
          emit({ type: "run.intent", text: activity.intent.text });
        }
        const waitingAsks = new Set(activity.asks.map((ask) => ask.askId));
        for (const ask of activity.asks) {
          if (entities.asks[ask.askId] !== undefined) continue;
          emit({
            type: "ask.requested",
            askId: ask.askId,
            callId: ask.callId,
            mode: ask.mode,
            question: ask.question,
            options: ask.options,
            recommended: ask.recommended,
            deadline: ask.deadline,
          });
        }
        for (const ask of Object.values(entities.asks)) {
          if (ask.sessionId === sessionId && ask.status === "pending" && !waitingAsks.has(ask.id)) {
            emit({ type: "ask.resolved", askId: ask.id });
          }
        }
        for (const job of activity.jobs) {
          const seen = entities.jobs[job.jobId];
          if (seen !== undefined && seen.status !== "running") continue;
          if (seen?.outputBytes === job.outputBytes && seen.status === job.status) continue;
          emit({
            type: "job.updated",
            job: {
              id: job.jobId,
              callId: job.callId,
              label: job.label,
              status: job.status,
              startedAt: job.startedAt,
              endedAt: job.endedAt,
              exitCode: job.exitCode,
              signal: job.signal,
              outputBytes: job.outputBytes,
              tail: job.tail,
            },
          });
        }
        for (const tool of activity.tools) {
          const timing = entities.toolTimings[tool.callId];
          if (timing === undefined) {
            emit({
              type: "tool.started",
              callId: tool.callId,
              tool: tool.tool,
              startedAt: tool.startedAt,
            });
          }
          if (tool.outcome !== null) {
            if (timing === undefined || timing.status === "running") {
              emit({
                type: "tool.finished",
                callId: tool.callId,
                elapsedMs: tool.elapsedMs,
                outcome: tool.outcome,
              });
            }
          } else if (tool.elapsedMs > (timing?.elapsedMs ?? 0)) {
            emit({ type: "tool.elapsed", callId: tool.callId, elapsedMs: tool.elapsedMs });
          }
        }
      }

      if (out.length === 0) return;
      client.push(...out);
      if (client.get().activeSessionId === undefined) client.switchSession(sessionId);
    },
  };
}

/** The part of `next` after `previous`; empty when `next` is not a continuation of it. */
function appended(previous: string, next: string): string {
  return next.length > previous.length && next.startsWith(previous)
    ? next.slice(previous.length)
    : "";
}
