/** What the editor is asked while a run waits: approvals, MCP tool consent, questions and compaction. */
import type { RpcPeer } from "../../../../packages/runtime/src/acp/rpc.ts";
import { compactedUnasked, onCompactionQuestion } from "../headless/compaction.ts";
import { decideMcp, mcpPrompts, type McpPrompt } from "../headless/mcp-consent.ts";
import type { HeadlessEvent } from "../headless/watch.ts";
import type { ApprovalChoice, ControlResult, RuntimeControl } from "../runtime/control.ts";
import type { ClientStore } from "../state/client-store.ts";
import { askCompaction, askQuestion, pluginNotice, type AskEvent } from "./ask.ts";
import { permissionRequest, picked } from "./permission.ts";
import type { toolReporter } from "./tools.ts";

type Approval = Extract<HeadlessEvent, { type: "approval_request" }>;
type Answer = (choice: ApprovalChoice) => Promise<{ readonly ok: boolean } | ControlResult>;

export function editorConsent(io: {
  readonly client: ClientStore;
  readonly control: RuntimeControl;
  readonly peer: RpcPeer;
  readonly tools: ReturnType<typeof toolReporter>;
  readonly askQuestions: boolean;
  readonly update: (sessionId: string, body: Record<string, unknown>) => void;
  readonly sessionId: () => string | undefined;
  /** Whether the run (or its runtime execution) is one the watched session started. */
  readonly owns: (runId: string) => boolean;
  readonly cancelled: () => boolean;
  /** A call is about to be approved: its file is read before it runs. */
  readonly before: (callId: string, scope: string) => void;
}) {
  const { client, control, peer, tools } = io;
  const awaiting = new Map<string, Answer>(); // approval id -> how it is answered
  const asking = new Set<string>(); // questions the editor has been asked about
  let keepLong: (() => void) | undefined; // declines the compaction the editor is being asked about

  /** Asks the editor; anything but a clear yes, including no answer, is a no. */
  async function permit(
    approvalId: string,
    request: ReturnType<typeof permissionRequest>,
    answer: Answer,
  ): Promise<void> {
    awaiting.set(approvalId, answer);
    let choice: ApprovalChoice = "deny";
    try {
      const reply: unknown = await peer.request("session/request_permission", request);
      const chosen = picked(reply, request.options);
      if (chosen !== undefined && !io.cancelled()) choice = chosen;
    } catch {
      // The editor went away or refused to answer: nothing is allowed.
    }
    // A cancel, close or disconnect has already denied it.
    if (!awaiting.delete(approvalId)) return;
    const result = await answer(choice);
    // An approval the runtime would not take leaves the run waiting for ever: end the run.
    if (!result.ok && choice !== "deny") {
      // Another client may have answered first: the run is then fine.
      client.flush();
      const status = client.get().entities.approvals[approvalId]?.status;
      if (status === undefined || status === "pending") void control.stop();
    }
  }

  // An MCP tool's prompt carries no approval detail, so the watcher never reports it.
  const stopMcp = mcpPrompts(control, io.owns, (prompt: McpPrompt) => {
    const id = io.sessionId();
    if (id === undefined) return;
    client.flush();
    const callId = prompt.toolCallId ?? prompt.approvalId;
    const event: Approval = {
      type: "approval_request",
      approvalId: prompt.approvalId,
      tool: prompt.tool,
      arguments: prompt.arguments,
      scope: "once",
      prompt: "",
    };
    const title = `MCP tool "${prompt.tool}" on server "${prompt.server}"`;
    const request = permissionRequest(id, callId, event, undefined, false, title);
    void permit(prompt.approvalId, request, (choice) =>
      decideMcp(control, prompt, choice === "once"),
    );
  });

  // The run waits until this is decided, whatever the editor does with the question.
  const stopCompaction = onCompactionQuestion(control, async (view) => {
    const id = io.sessionId();
    if (id === undefined || view.planId === undefined) return;
    let choice: "once" | "decline" = io.cancelled() ? "decline" : "once";
    if (io.askQuestions && choice === "once") {
      const withdrawn = new Promise<"decline">((resolve) => {
        keepLong = () => resolve("decline");
      });
      const send = (params: object) => peer.request("session/request_permission", params);
      choice = await Promise.race([askCompaction(id, view.planId, send), withdrawn]);
      keepLong = undefined;
    }
    const decided = await control.decideCompaction?.(choice);
    if (decided?.ok === true) {
      if (choice === "once" && !io.askQuestions)
        io.update(id, {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: `[sypi] ${compactedUnasked(view)}\n` },
        });
      return;
    }
    // Another client may have answered first; a question still open would hold the run for ever.
    const now = await control.context?.().catch(() => undefined);
    if (now?.planId === view.planId) await control.stop();
  });

  return {
    async approval(id: string, event: Approval): Promise<void> {
      client.flush();
      const approval = client.get().entities.approvals[event.approvalId];
      const callId = event.toolCallId ?? approval?.toolCallId ?? event.approvalId;
      io.before(callId, event.scope);
      tools.describe(id, callId, true);
      const request = permissionRequest(
        id,
        callId,
        event,
        approval?.detail,
        tools.diffed.has(callId),
        client.get().entities.toolCalls[callId]?.name,
      );
      await permit(event.approvalId, request, (choice) =>
        control.approve(event.approvalId, choice),
      );
    },
    async question(id: string, event: AskEvent): Promise<void> {
      asking.add(event.askId);
      const send = (params: object) => peer.request("session/request_permission", params);
      const answer = io.askQuestions
        ? await askQuestion(id, event, send, () => !asking.has(event.askId))
        : null;
      const notice = answer === null ? pluginNotice(event) : undefined;
      if (notice) io.update(id, notice);
      // A cancel or close has already skipped it.
      if (asking.delete(event.askId))
        await control.answerAsk?.(event.askId, io.cancelled() ? null : answer);
    },
    /** Denies every approval, skips every question and declines a compaction still waiting on the editor. */
    async refuseAll(): Promise<void> {
      const waiting = [...awaiting.values()];
      const questions = [...asking];
      awaiting.clear();
      asking.clear();
      keepLong?.();
      await Promise.all([
        ...waiting.map((answer) => answer("deny")),
        ...questions.map((askId) => control.answerAsk?.(askId, null)),
      ]);
    },
    stop: () => {
      stopMcp();
      stopCompaction();
    },
  };
}
