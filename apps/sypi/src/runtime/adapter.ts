import type { EventProjection } from "../../../../packages/protocol/src/event-contract.ts";
import type { RunActivityView } from "../../../../packages/client/src/run-activity.ts";
import type { ApprovalDetail, ToolCallEntity } from "../state/entities.ts";
import type { ClientStore } from "../state/client-store.ts";
import type { UiEvent } from "../state/events.ts";
import { activityEvents } from "./adapter-activity.ts";
import { spentReply, trackReply } from "./rounds.ts";
import { failureOf } from "./adapter-failure.ts";

/** A transcript row as the real client and the fixture produce it; `refused` and `original` are its tool call's. */
export interface RuntimeEntry extends Pick<ToolCallEntity, "refused" | "original"> {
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
  /** The runtime run (execution) each approval waiting elsewhere belongs to, by approval ID. */
  readonly approvalRuns?: Readonly<Record<string, string>>;
}

/**
 * The runtime keeps one pre-admitted `ready-` submission open so the next prompt has an execution
 * to run in. It is the idle composer's slot, not work, so it is neither a run nor stoppable.
 */
export const isPromptSlot = (submissionId: string): boolean => submissionId.startsWith("ready-");

type Draft<E> = E extends UiEvent ? Omit<E, "sessionId" | "seq"> : never;

/** The words a runtime-supplied system line (a compaction marker) is drawn with; the user's settings own them. */
export type SystemText = (entry: RuntimeEntry) => string;

/** What a running turn has shown so far; either text may be absent. */
export interface LiveTurn {
  readonly sessionId: string;
  readonly submissionId: string;
  readonly user?: string;
  readonly assistant?: string;
}

/**
 * Turns the runtime's state into `UiEvent`s. Every pass compares the view with what the store
 * already holds, so redelivering a snapshot, reattaching or resyncing emits nothing twice: IDs come
 * from the runtime (entry and submission IDs) and `seq` continues from the session's cursor.
 */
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
        out.push({ ...event, sessionId, seq: ++seq });
      };

      // The title is the session's own; the library supplies it, never the profile's label.
      if (entities.sessions[sessionId] === undefined) emit({ type: "session.opened", title: "" });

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
              ...(entry.refused === true ? { refused: true } : {}),
              ...(entry.original === undefined ? {} : { original: entry.original }),
            });
          }
          // A call shown as unknown (its outcome was not yet written when a snapshot was cut) may still get its result.
          const open =
            call?.status === "running" ||
            (call?.status === "unknown" && entry.status !== "unknown") ||
            (call !== undefined && entry.tool !== undefined && entry.tool !== call.name);
          const shownOutput = call?.output ?? "";
          const delta = appended(shownOutput, entry.content);
          if (delta !== "") emit({ type: "toolcall.output", toolCallId: messageId, text: delta });
          else if (
            entry.content !== shownOutput &&
            entry.content !== "" &&
            entry.status !== "running" &&
            open
          ) {
            // The placeholder a call showed while it ran gives way to its result.
            emit({
              type: "toolcall.output",
              toolCallId: messageId,
              text: entry.content,
              replace: true,
            });
          }
          const finished = entry.status !== "running" && entry.status !== "queued";
          if (finished && (call === undefined || open)) {
            emit({
              type: "toolcall.finished",
              toolCallId: messageId,
              ok: entry.status === "completed",
              // A snapshot cut after the call left flight but before its outcome was journaled had no name for it.
              ...(entry.tool === undefined || entry.tool === call?.name
                ? {}
                : { name: entry.tool }),
              ...(entry.status === "unknown" ? { unknown: true } : {}),
              ...(entry.exitCode === undefined ? {} : { exitCode: entry.exitCode }),
              // A call seen in flight carries a stub; its saved arguments (an edit's diff) arrive with the result.
              ...(entry.input === undefined || entry.input === call?.input
                ? {}
                : { input: entry.input }),
              ...(entry.original === undefined ? {} : { original: entry.original }),
              ...(entry.refused === true ? { refused: true } : {}),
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
          emit({ type: "message.failed", messageId, ...failureOf(entry) });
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
        trackReply(entry.status === "running", messageId, blockId, liveBlocks, liveReplies);
        const spent = spentReply(messageId, content, rounds, liveBlocks, entities.blocks);
        if (spent !== undefined) emit(spent);
      }

      const { submissions, waitingApprovals, recent } = view.projection;
      for (const submission of submissions) {
        if (isPromptSlot(submission.submissionId)) continue;
        const runId = submission.submissionId;
        const known = entities.runs[runId];
        // A lost connection marks a run cancelled; one the runtime still runs shows again.
        const resumed = known?.status === "cancelled" && submission.terminal === null;
        // The execution can be named after the run is first seen.
        const executionId = submission.execution?.runId;
        const named =
          executionId !== undefined &&
          known?.status === "running" &&
          submission.terminal === null &&
          known.executionId !== executionId;
        if ((known === undefined || resumed || named) && submission.disposition === "started") {
          emit({ type: "run.started", runId, ...(executionId ? { executionId } : {}) });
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
      // A call of a turn that has ended cannot still be running, whatever the readback of its row
      // says (or no longer says): a delegated plugin call must not stay open with no result.
      const open = Object.values(entities.toolCalls).filter(
        (call) =>
          call.status === "running" &&
          !out.some((event) => event.type === "toolcall.finished" && event.toolCallId === call.id),
      );
      for (const call of open) {
        const ended = submissions.some(
          (submission) =>
            submission.terminal !== null && call.id.startsWith(`tool-${submission.submissionId}-`),
        );
        if (ended) {
          emit({ type: "toolcall.finished", toolCallId: call.id, ok: false, unknown: true });
        }
      }

      const waiting = new Set([
        ...waitingApprovals.map((approval) => approval.approvalId),
        ...(view.waitingElsewhere ?? []),
      ]);
      // The call that waits is the latest one with no outcome: running, or unknown from a snapshot cut before its result.
      const runningTool = view.transcript.findLast(
        (entry) =>
          entry.kind === "tool" && (entry.status === "running" || entry.status === "unknown"),
      );
      // The run an approval belongs to: its submission, or the one whose execution it names.
      const submissionOf = new Map(
        submissions.flatMap((submission) =>
          submission.execution === null
            ? []
            : [[submission.execution.runId, submission.submissionId]],
        ),
      );
      const ownerOf = (approvalId: string): string | undefined => {
        const own = waitingApprovals.find((approval) => approval.approvalId === approvalId);
        if (own !== undefined) return own.submissionId;
        const run = view.approvalRuns?.[approvalId];
        return run === undefined ? undefined : submissionOf.get(run);
      };
      for (const approvalId of waiting) {
        const known = entities.approvals[approvalId];
        const runId = ownerOf(approvalId);
        const detail = view.approvalDetails?.[approvalId];
        // Its call's row can reach the transcript after the approval does: link it once it shows.
        const linked = runningTool === undefined || known?.toolCallId === runningTool.id;
        if (
          known !== undefined &&
          linked &&
          known.runId === runId &&
          (known.detail !== undefined || detail === undefined)
        ) {
          continue;
        }
        emit({
          type: "approval.requested",
          approvalId,
          ...(runningTool === undefined ? {} : { toolCallId: runningTool.id }),
          prompt: runningTool?.title ?? approvalId,
          ...(runId === undefined ? {} : { runId }),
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

      if (view.activity !== undefined) {
        activityEvents(view.activity, entities, sessionId, emit);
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
