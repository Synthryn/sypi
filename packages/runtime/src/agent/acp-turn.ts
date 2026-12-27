import {
  appendAdmittedUserMessage,
  closeStoppedConversation,
  completeConversationSubmission,
} from "../context/request-conversation.ts";
import { scopeOf } from "../context/request-records.ts";
import { ACP_PROVIDER_ID, AGENT_REQUEST_ID, type AcpStopReason } from "../acp/frames.ts";
import { ActionMirror } from "../acp/mirror.ts";
import type { AcpTurnSink } from "../acp/connection.ts";
import {
  SignInRequiredError,
  type AgentAccess,
  type AgentSelection,
} from "../providers/antigravity/agent.ts";
import { isReadOnlySubmission, isUnattendedSubmission } from "../sessions/admission-ceiling.ts";
import type { JournalScope, OpenJournal } from "../storage/journal.ts";
import { RequestTransformRefusal, transformToolCall } from "../plugins/request-transforms.ts";
import { createAcpHost } from "./acp-host.ts";
import { CardJournal } from "./acp-cards.ts";
import { runToolsFor } from "./run-tools.ts";
import type { CommandToolExecutor } from "./file-tool-prepare.ts";
import { runSharedFileTurn, sessionKey, type AdmittedSubmission } from "./file-turn-core.ts";

/** Said when the agent only acted and wrote nothing back. */
const NO_REPLY = "Antigravity finished without a written reply.";
/** A thought longer than this is shown by its newest words. */
const THOUGHT_LINE = 200;
const THOUGHT_STEP = 80;

export type AcpTurnResult =
  | { readonly status: "completed"; readonly text: string }
  | { readonly status: "stopped" | "provider-failed" | "reconciliation-required" };

export type AcpFailure = "provider-unreachable" | "provider-unauthorized";

export interface AcpTurnInput {
  readonly admitted: AdmittedSubmission;
  readonly journal: OpenJournal;
  readonly selection: AgentSelection;
  readonly agent: AgentAccess;
  readonly workspaceDirectory: string;
  readonly commandExecutor?: CommandToolExecutor;
  readonly signal?: AbortSignal;
  /** Set when this run may not use the agent at all; said to the person instead of starting it. */
  readonly refusal?: string;
  readonly onProgress?: (text: string) => void;
  /** Says why the turn could not run, in words the person is shown. */
  readonly onFailure?: (failure: AcpFailure, detail: string) => void;
}

function userText(message: unknown): string | undefined {
  const text = (message as { text?: unknown } | null)?.text;
  return typeof text === "string" && text !== "" ? text : undefined;
}

// `glob` is left out: it only lists names that `read` and `search` already reveal, and roles saved
// before it existed would otherwise count as narrowed.
const FULL_CHILD_TOOLS = ["read", "search", "workspace_search", "edit", "write", "command"];

/** Whether the run is a child whose role holds back any core tool: the agent would ignore that. */
function narrowsChildRole(admitted: AdmittedSubmission): boolean {
  const role = admitted.admission.receipt.queue?.enqueue.child?.snapshot.role;
  if (role === undefined) return false;
  const held = new Set(role.tools.flatMap((tool) => (tool.kind === "core" ? [tool.id] : [])));
  return FULL_CHILD_TOOLS.some((id) => !held.has(id));
}

/**
 * What a tool hook said against starting the agent. Its own edits and commands never reach the
 * hooks, so starting it is put to them as the command it is: plan mode holds it like any other.
 */
async function heldByHook(input: AcpTurnInput): Promise<string | undefined> {
  const { label } = input.agent;
  try {
    await transformToolCall(
      input.admitted,
      AGENT_REQUEST_ID,
      {
        kind: "command",
        callId: "acp-start",
        executable: label,
        argv: [],
        cwd: ".",
        why: `Start ${label}, which edits files and runs commands itself`,
      },
      input.signal,
    );
    return undefined;
  } catch (error) {
    if (!(error instanceof RequestTransformRefusal)) throw error;
    return error.by === undefined
      ? `${label} was not started.`
      : `${label} was not started. ${error.by.source}: ${error.by.message}`;
  }
}

/**
 * Runs one admitted message on the provider's own agent. The agent edits and runs commands itself:
 * those actions are mirrored as ordinary tool cards, and everything it asks of SyPi (permission,
 * files, commands) is decided by the run's own grants and approval mode.
 */
export function runAdmittedAcpTurn(input: AcpTurnInput): Promise<AcpTurnResult> {
  const { admitted, journal, selection, agent } = input;
  return runSharedFileTurn<AcpTurnResult>({
    admitted,
    journal,
    provider: "acp",
    prepare: () => appendAdmittedUserMessage(journal, admitted),
    signature: [
      selection.accountId,
      selection.model,
      input.commandExecutor,
      input.workspaceDirectory,
    ],
    execute: async (scope) => {
      const closeFailed = async (failure: AcpFailure, detail: string): Promise<AcpTurnResult> => {
        input.onFailure?.(failure, detail);
        return (await closeStoppedConversation(journal, admitted))
          ? { status: "provider-failed" }
          : { status: "reconciliation-required" };
      };
      const text = userText(admitted.admission.message);
      if (text === undefined) return closeFailed("provider-unreachable", "The message is empty.");
      if (input.refusal !== undefined) return closeFailed("provider-unreachable", input.refusal);
      // The agent acts by itself; a run that may not change anything cannot be given to it.
      if (isReadOnlySubmission(admitted) || isUnattendedSubmission(admitted))
        return closeFailed(
          "provider-unreachable",
          `${agent.label} edits files and runs commands itself, so it cannot take a read-only or unattended run.`,
        );
      if (narrowsChildRole(admitted))
        return closeFailed(
          "provider-unreachable",
          `${agent.label} acts outside SyPi's tools and file grants, so it cannot take a child run whose role narrows them.`,
        );
      const held = await heldByHook(input);
      if (input.signal?.aborted) return stopped(input);
      if (held !== undefined) return closeFailed("provider-unreachable", held);
      const controller = new AbortController();
      const forward = () => controller.abort();
      input.signal?.addEventListener("abort", forward, { once: true });
      if (input.signal?.aborted) controller.abort();
      try {
        return await converse(input, text, scope, controller, closeFailed);
      } finally {
        input.signal?.removeEventListener("abort", forward);
      }
    },
    shouldSuspend: (turn) => turn.status === "reconciliation-required",
    suspendedResult: () => ({ status: "reconciliation-required" }),
    conflictResult: () => ({ status: "reconciliation-required" }),
  });
}

async function converse(
  input: AcpTurnInput,
  prompt: string,
  scope: JournalScope,
  controller: AbortController,
  closeFailed: (failure: AcpFailure, detail: string) => Promise<AcpTurnResult>,
): Promise<AcpTurnResult> {
  const { admitted, journal, selection, agent } = input;
  const signal = controller.signal;
  let session;
  try {
    session = await agent.session({
      key: sessionKey(scope),
      cwd: input.workspaceDirectory,
      model: selection.model,
      signal,
    });
  } catch (error) {
    if (signal.aborted) return stopped(input);
    return closeFailed(
      error instanceof SignInRequiredError ? "provider-unauthorized" : "provider-unreachable",
      error instanceof Error ? error.message : `${agent.label} could not be started.`,
    );
  }

  const cards = new CardJournal({
    journal,
    scope,
    runId: admitted.execution.runId,
    originals: admitted.tools.originals,
    label: agent.label,
  });
  let work: Promise<void> = Promise.resolve();
  const mirror = new ActionMirror(
    input.workspaceDirectory,
    {
      started: (card) => {
        work = work.then(() => cards.begin(card));
      },
      settled: (card) => {
        work = work.then(() => cards.finished(card));
      },
    },
    (id) => session.connection.terminalOutput(id),
  );
  const host = createAcpHost({
    cwd: input.workspaceDirectory,
    executable: session.executable,
    tools: admitted.tools,
    commands: input.commandExecutor,
    mirror,
  });

  let answer = "";
  let thought = "";
  let shown = 0;
  const intent = runToolsFor(journal)?.sinkFor(scope);
  const sink: AcpTurnSink = {
    text: (chunk) => {
      answer += chunk;
      input.onProgress?.(answer);
    },
    // Thinking has no transcript of its own: its newest words are the run's intent line.
    thought: (chunk) => {
      thought += chunk;
      if (intent === undefined || thought.length - shown < THOUGHT_STEP) return;
      shown = thought.length;
      intent({
        kind: "run.intent",
        clientId: scope.clientId,
        submissionId: scope.submissionId,
        callId: "acp-thinking",
        text: thought.replace(/\s+/gu, " ").trim().slice(-THOUGHT_LINE),
        source: "model",
      });
    },
    toolCall: (frame) => mirror.frame(frame),
    toolUpdate: (frame) => mirror.frame(frame),
  };

  let reason: AcpStopReason | undefined;
  let failure: string | undefined;
  try {
    reason = await session.connection.prompt(session.sessionId, prompt, sink, host, signal);
  } catch (error) {
    failure = error instanceof Error ? error.message : "the agent stopped unexpectedly";
    agent.release(sessionKey(scope));
  } finally {
    session.end();
  }

  await work;
  const ended =
    signal.aborted || reason === "cancelled" ? "stopped" : failure ? "failed" : "completed";
  mirror.settleAll(ended);
  await work;
  for (const card of mirror.cards()) await cards.settle(card);
  cards.close();
  if (cards.lost) return { status: "reconciliation-required" };

  if (ended === "stopped") {
    if (answer !== "") await recordAnswer(input, answer);
    return stopped(input);
  }
  if (failure !== undefined) return closeFailed("provider-unreachable", failure);
  const reply = answer === "" ? NO_REPLY : answer;
  await recordAnswer(input, reply);
  await completeConversationSubmission(journal, admitted);
  return { status: "completed", text: reply };
}

async function recordAnswer(input: AcpTurnInput, text: string): Promise<void> {
  await input.journal.conversation.appendRecord({
    ...scopeOf(input.admitted),
    recordId: `assistant:${AGENT_REQUEST_ID}`,
    kind: "assistant-message",
    content: { text },
    provider: {
      providerId: ACP_PROVIDER_ID,
      accountBindingId: input.selection.accountId,
      opaque: { role: "assistant", content: text },
    },
  });
}

async function stopped(input: AcpTurnInput): Promise<AcpTurnResult> {
  return (await closeStoppedConversation(input.journal, input.admitted))
    ? { status: "stopped" }
    : { status: "reconciliation-required" };
}
