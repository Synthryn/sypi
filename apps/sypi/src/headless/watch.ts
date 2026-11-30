import type { ClientStore } from "../state/client-store.ts";

/** What a headless run reports, as a thin mapping of the client's entities. */
export type HeadlessEvent =
  | { readonly type: "text"; readonly blockId: string; readonly text: string }
  | {
      readonly type: "tool_started";
      readonly id: string;
      readonly name: string;
      readonly input: string;
    }
  | {
      readonly type: "tool_finished";
      readonly id: string;
      readonly name: string;
      readonly status: "done" | "failed" | "unknown";
      readonly exitCode?: number;
      readonly output: string;
    }
  | {
      readonly type: "approval_request";
      readonly approvalId: string;
      readonly tool: string;
      readonly arguments: string;
      readonly scope: string;
      readonly prompt: string;
    }
  | {
      readonly type: "ask_request";
      readonly askId: string;
      readonly question: string;
      readonly mode: "single" | "multiple" | "text";
      readonly options: readonly string[];
    }
  | { readonly type: "done"; readonly ok: boolean; readonly error?: string };

/**
 * Reports what happens in the active session from now on: assistant text as it streams, tool
 * calls, approvals and questions waiting for an answer, and the end of the run the next prompt
 * starts. Everything already in the session is ignored.
 */
export function watchRun(
  client: ClientStore,
  emit: (event: HeadlessEvent) => void,
): { readonly stop: () => void } {
  client.flush();
  const before = client.get().entities;
  const sessionId = client.get().activeSessionId;
  const written = new Map(
    Object.values(before.blocks).map((block) => [block.id, block.text.length]),
  );
  const toolState = new Map(Object.values(before.toolCalls).map((call) => [call.id, call.status]));
  const announced = new Set([...Object.keys(before.approvals), ...Object.keys(before.asks)]);
  const knownRuns = new Set(Object.keys(before.runs));
  let finished = false;

  const look = (): void => {
    if (finished || sessionId === undefined) return;
    const { entities } = client.get();
    const session = entities.sessions[sessionId];
    if (session === undefined) return;
    for (const messageId of session.messageIds) {
      const message = entities.messages[messageId];
      if (message === undefined || message.role !== "assistant") continue;
      for (const blockId of message.blockIds) {
        const block = entities.blocks[blockId];
        if (block === undefined || block.kind !== "text") continue;
        const done = written.get(blockId) ?? 0;
        if (block.text.length > done) {
          written.set(blockId, block.text.length);
          emit({ type: "text", blockId, text: block.text.slice(done) });
        }
      }
      for (const callId of message.toolCallIds) {
        const call = entities.toolCalls[callId];
        if (call === undefined) continue;
        const was = toolState.get(call.id);
        if (was === undefined) {
          emit({ type: "tool_started", id: call.id, name: call.name, input: call.input });
        }
        if (call.status !== "running" && (was === undefined || was === "running")) {
          emit({
            type: "tool_finished",
            id: call.id,
            name: call.name,
            status: call.status,
            ...(call.exitCode === undefined ? {} : { exitCode: call.exitCode }),
            output: call.output,
          });
        }
        toolState.set(call.id, call.status);
      }
    }
    for (const approval of Object.values(entities.approvals)) {
      // The tool is named once the runtime has described the request.
      if (approval.status !== "pending" || approval.detail === undefined) continue;
      if (announced.has(approval.id)) continue;
      announced.add(approval.id);
      emit({
        type: "approval_request",
        approvalId: approval.id,
        tool: approval.detail.tool,
        arguments: approval.detail.arguments,
        scope: approval.detail.scope,
        prompt: approval.prompt,
      });
    }
    for (const ask of Object.values(entities.asks)) {
      if (ask.status !== "pending" || announced.has(ask.id)) continue;
      announced.add(ask.id);
      emit({
        type: "ask_request",
        askId: ask.id,
        question: ask.question,
        mode: ask.mode,
        options: ask.options.map((option) => option.label),
      });
    }
    const runs = Object.values(entities.runs).filter((run) => !knownRuns.has(run.id));
    if (runs.length === 0 || runs.some((run) => run.status === "running")) return;
    finished = true;
    const failed = session.messageIds
      .map((id) => entities.messages[id])
      .find((message) => message?.failure !== undefined && !(message.id in before.messages));
    const bad = runs.find((run) => run.status !== "done");
    const error =
      failed?.failure !== undefined
        ? `the model's turn failed${failed.failure.reason === undefined ? "" : `: ${failed.failure.reason}`}`
        : bad === undefined
          ? undefined
          : `the run ${bad.status === "cancelled" ? "was cancelled" : "failed"}`;
    emit(error === undefined ? { type: "done", ok: true } : { type: "done", ok: false, error });
  };
  const stop = client.subscribe(look);
  return { stop };
}
