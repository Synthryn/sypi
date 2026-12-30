import { grown, replyOfRound, unshown } from "../runtime/rounds.ts";
import type { ClientStore } from "../state/client-store.ts";
import type { ApprovalDiff } from "../state/entities.ts";

/** What a headless run reports, as a thin mapping of the client's entities. */
export type HeadlessEvent =
  | { readonly type: "text"; readonly blockId: string; readonly text: string }
  | { readonly type: "thinking"; readonly blockId: string; readonly text: string }
  | {
      readonly type: "tool_started";
      readonly id: string;
      readonly name: string;
      readonly input: string;
    }
  | {
      /** The output a running tool has produced since the last update. */
      readonly type: "tool_update";
      readonly id: string;
      readonly name: string;
      readonly output: string;
    }
  | {
      readonly type: "tool_finished";
      readonly id: string;
      readonly name: string;
      readonly status: "done" | "failed" | "unknown";
      readonly exitCode?: number;
      /** The call never ran: a package, a permission rule or the person refused it. */
      readonly refused?: true;
      readonly output: string;
    }
  | {
      readonly type: "approval_request";
      readonly approvalId: string;
      /** The model's id for the call, as `tool_started` names it; absent for a prompt that is not a tool call. */
      readonly toolCallId?: string;
      readonly tool: string;
      readonly arguments: string;
      readonly scope: string;
      readonly prompt: string;
      /** Why the command is critical: it always goes to a person, so --allow never answers it. */
      readonly critical?: string;
      /** What a file change would add and remove, secrets masked. */
      readonly diff?: ApprovalDiff;
      /** What of a file change cannot be shown. */
      readonly unshown?: string;
    }
  | {
      readonly type: "ask_request";
      readonly askId: string;
      readonly question: string;
      readonly mode: "single" | "multiple" | "text";
      readonly options: readonly string[];
      /** Set when SyPi itself asks on a plugin's behalf, never the model: which plugin. */
      readonly origin?: { readonly id: string; readonly origin: string };
    }
  | {
      readonly type: "done";
      readonly ok: boolean;
      readonly error?: string;
      /** Background jobs of the session are still running: more work may start by itself. */
      readonly awaitingAsyncWork: boolean;
      /** How many runs this report closes (more than one when queued messages ran back to back). */
      readonly runs: number;
    };

/**
 * Reports what happens in the active session from now on: assistant text as it streams, tool
 * calls, approvals and questions waiting for an answer, and the end of the run the next prompt
 * starts. Everything already in the session is ignored. With `continuous` the watch carries on after
 * each `done` and reports the runs that follow (queued messages, a run a finished job starts)
 * until `stop`; without it the first `done` ends it.
 */
export function watchRun(
  client: ClientStore,
  /** `isNew`: a text that starts a block or a round, not more of the one before. */
  emit: (event: HeadlessEvent, isNew?: boolean) => void,
  /** Re-reads the runtime: a run's end can reach the client before its last rows, so `done` waits for it. */
  readback?: () => Promise<void>,
  continuous = false,
  /** Another client can run in this session: only what `claim` named is ours to answer for. */
  shared = false,
): {
  readonly stop: () => void;
  readonly owns: (runId: string) => boolean;
  /** Names a run this client submitted. */
  readonly claim: (runId: string | undefined) => void;
} {
  client.flush();
  const before = client.get().entities;
  const sessionId = client.get().activeSessionId;
  // The text of each block already reported, to tell growth from a block that was emptied or replaced.
  const written = new Map(Object.values(before.blocks).map((block) => [block.id, block.text]));
  // Reported text that a live reply no longer holds, by the reply's block: the saved row of its round
  // repeats it, so only what that row adds is reported.
  const spent = new Map<string, string[]>();
  /** The part of a round's saved text, seen for the first time, that was not reported while it streamed. */
  const unreported = (reply: string, text: string): string => {
    const given = spent.get(reply) ?? [];
    for (const [at, said] of given.entries()) {
      const rest = unshown(said, text);
      if (rest === undefined) continue;
      given.splice(0, at + 1);
      return rest;
    }
    // The reply can hold the next round already, and that one can begin with the same words.
    const rest = unshown(written.get(reply) ?? "", text);
    if (rest !== undefined) written.set(reply, "");
    return rest ?? text;
  };
  const shown = new Map(
    Object.values(before.toolCalls).map((call) => [call.id, call.output.length]),
  );
  const toolState = new Map(Object.values(before.toolCalls).map((call) => [call.id, call.status]));
  const knownMessages = new Set(Object.keys(before.messages));
  const announced = new Set([...Object.keys(before.approvals), ...Object.keys(before.asks)]);
  const knownRuns = new Set(Object.keys(before.runs));
  const ownRuns = new Set<string>();
  const claimed = new Set<string>();
  let finished = false;
  let reading = false;
  let readBack = 0; // how many ended runs the last read covers

  const look = (): void => {
    if (finished || sessionId === undefined) return;
    const { entities } = client.get();
    const session = entities.sessions[sessionId];
    if (session === undefined) return;
    // Only this session's new runs: another client may start one on the same runtime meanwhile.
    const runs = Object.values(entities.runs).filter(
      (run) => !knownRuns.has(run.id) && run.sessionId === sessionId,
    );
    // A failed run of ours may be retried on a fallback model under a new submission.
    const retrying = runs.some((run) => run.status === "failed" && claimed.has(run.id));
    for (const run of runs) {
      if (!shared || retrying || claimed.has(run.id)) ownRuns.add(run.id);
    }
    const isRunning = runs.length === 0 || runs.some((run) => run.status === "running");
    const isSettled = !isRunning && (readback === undefined || readBack === runs.length);
    const replies = session.messageIds.flatMap((messageId) => {
      const message = entities.messages[messageId];
      return message === undefined || message.role !== "assistant" ? [] : [message];
    });
    // Emptied live replies first, so a round row arriving in the same update finds its text spent.
    for (const blockId of replies.flatMap((message) => message.blockIds)) {
      const done = written.get(blockId);
      const text = entities.blocks[blockId]?.text;
      if (done === undefined || text === undefined || grown(done, text) !== undefined) continue;
      spent.set(blockId, [...(spent.get(blockId) ?? []), done]);
      written.set(blockId, "");
    }
    for (const message of replies) {
      const reply = replyOfRound(message.id);
      // A failed reply's text is SyPi's explanation, which `done` carries as the error.
      if (message.failure !== undefined) continue;
      for (const blockId of message.blockIds) {
        const block = entities.blocks[blockId];
        if (block === undefined) continue;
        const done = written.get(blockId);
        const text =
          done !== undefined
            ? grown(done, block.text)
            : reply === undefined
              ? block.text
              : unreported(`${reply}:text`, block.text);
        written.set(blockId, block.text);
        if (text) emit({ type: block.kind, blockId, text }, text === block.text);
      }
      for (const callId of message.toolCallIds) {
        const call = entities.toolCalls[callId];
        if (call === undefined) continue;
        const was = toolState.get(call.id);
        // Until the run has ended and been read back, an unknown outcome may still get its result.
        const isPending = call.status === "unknown" && was !== "unknown" && !isSettled;
        const status = isPending ? "running" : call.status;
        if (was === undefined) {
          emit({ type: "tool_started", id: call.id, name: call.name, input: call.input });
        }
        const seen = shown.get(call.id) ?? 0;
        if (call.status === "running" && call.output.length > seen) {
          emit({
            type: "tool_update",
            id: call.id,
            name: call.name,
            output: call.output.slice(seen),
          });
        }
        shown.set(call.id, call.output.length);
        if (status !== "running" && status !== was) {
          emit({
            type: "tool_finished",
            id: call.id,
            name: call.name,
            status,
            ...(call.refused === true ? { refused: true } : {}),
            ...(call.exitCode === undefined ? {} : { exitCode: call.exitCode }),
            output: call.output,
          });
        }
        toolState.set(call.id, status);
      }
    }
    for (const approval of Object.values(entities.approvals)) {
      // Only what this run raised: the runtime tells every connection about everyone's approvals.
      // One that no run owns is a server launch of this session, which a lasting watch must show.
      const isOurs =
        approval.runId === undefined
          ? continuous && approval.sessionId === sessionId
          : ownRuns.has(approval.runId);
      if (!isOurs) continue;
      // The tool is named once the runtime has described the request. An MCP tool's prompt is
      // answered where it arrives (mcp-consent.ts).
      if (approval.status !== "pending" || approval.detail === undefined || approval.detail.mcp)
        continue;
      if (announced.has(approval.id)) continue;
      announced.add(approval.id);
      emit({
        type: "approval_request",
        approvalId: approval.id,
        ...(approval.toolCallId === undefined ? {} : { toolCallId: approval.toolCallId }),
        tool: approval.detail.tool,
        arguments: approval.detail.arguments,
        scope: approval.detail.scope,
        prompt: approval.prompt,
        ...(approval.detail.critical === undefined ? {} : { critical: approval.detail.critical }),
        ...(approval.detail.diff === undefined ? {} : { diff: approval.detail.diff }),
        ...(approval.detail.unshown === undefined ? {} : { unshown: approval.detail.unshown }),
      });
    }
    for (const ask of Object.values(entities.asks)) {
      if (ask.sessionId !== sessionId || ask.status !== "pending" || announced.has(ask.id))
        continue;
      announced.add(ask.id);
      emit({
        type: "ask_request",
        askId: ask.id,
        question: ask.question,
        mode: ask.mode,
        options: ask.options.map((option) => option.label),
        ...(ask.origin === undefined ? {} : { origin: ask.origin }),
      });
    }
    if (isRunning) {
      readBack = 0;
      return;
    }
    if (!isSettled) {
      if (reading) return;
      reading = true;
      void readback?.()
        .catch(() => undefined)
        .finally(() => {
          reading = false;
          readBack = runs.length;
          client.flush();
          look();
        });
      return;
    }
    const failure = session.messageIds
      .map((id) => entities.messages[id])
      .find((message) => message?.failure !== undefined && !knownMessages.has(message.id));
    finished = !continuous;
    const bad = runs.find((run) => run.status !== "done");
    // Without the provider's own words, the runtime's explanation in the failed reply names the cause.
    const why =
      failure?.failure?.reason ??
      failure?.blockIds
        .map((id) => entities.blocks[id])
        .find((block) => block?.kind === "text")
        ?.text.replace(/\s+/gu, " ")
        .trim();
    const error =
      bad !== undefined && client.get().lost === true
        ? "the runtime stopped"
        : failure?.failure !== undefined
          ? `the model's turn failed${why === undefined || why === "" ? "" : `: ${why}`}`
          : bad === undefined
            ? undefined
            : `the run ${bad.status === "cancelled" ? "was cancelled" : "failed"}`;
    const closed = runs.length;
    if (continuous) {
      // What this report covered is old news for the next one.
      for (const run of runs) knownRuns.add(run.id);
      ownRuns.clear();
      for (const id of Object.keys(entities.messages)) knownMessages.add(id);
      readBack = 0;
    }
    const awaitingAsyncWork = Object.values(entities.jobs).some(
      (job) => job.sessionId === sessionId && job.status === "running",
    );
    emit(
      error === undefined
        ? { type: "done", ok: true, awaitingAsyncWork, runs: closed }
        : { type: "done", ok: false, error, awaitingAsyncWork, runs: closed },
    );
  };
  const unsubscribe = client.subscribe(look);
  return {
    stop: () => {
      finished = true;
      unsubscribe();
    },
    claim: (runId) => {
      if (runId === undefined) return;
      claimed.add(runId);
      look();
    },
    /**
     * Whether the run is one this session started since the watch began (read fresh, not from the
     * last look). Takes the run's id or the id of the runtime execution carrying it.
     */
    owns: (id) => {
      client.flush();
      const { runs } = client.get().entities;
      const run = runs[id] ?? Object.values(runs).find((entry) => entry.executionId === id);
      if (run === undefined || run.sessionId !== sessionId || knownRuns.has(run.id)) return false;
      return !shared || claimed.has(run.id) || ownRuns.has(run.id);
    },
  };
}

/**
 * Resolves `true` once no run and no background job of the active session is going and none has
 * been for `graceMs` (a finished job's result may still start a run), or `false` when `timeoutMs`
 * passes first.
 */
export async function quiesce(
  client: ClientStore,
  options: { readonly graceMs?: number; readonly timeoutMs?: number } = {},
): Promise<boolean> {
  const grace = options.graceMs ?? 1500;
  const started = Date.now();
  let calmSince: number | undefined;
  for (;;) {
    const { entities, activeSessionId } = client.get();
    const busy =
      Object.values(entities.runs).some(
        (run) => run.sessionId === activeSessionId && run.status === "running",
      ) ||
      Object.values(entities.jobs).some(
        (job) => job.sessionId === activeSessionId && job.status === "running",
      );
    const now = Date.now();
    calmSince = busy ? undefined : (calmSince ?? now);
    if (calmSince !== undefined && now - calmSince >= grace) return true;
    if (options.timeoutMs !== undefined && now - started >= options.timeoutMs) return false;
    await new Promise((tick) => setTimeout(tick, 50));
  }
}
