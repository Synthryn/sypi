import type { RuntimeSession } from "../runtime/connect-shared.ts";
import type { SessionUsage } from "../runtime/control.ts";
import type { ClientStore } from "../state/client-store.ts";
import type { SubagentView } from "../runtime/subagents.ts";
import { allows, type HeadlessOptions } from "./args.ts";
import { codeOfError, exitStatusOf, headlessReason, type FailureCode } from "./failure-code.ts";
import { prepareSession } from "./session.ts";
import { createGuard, spendOf } from "./limits.ts";
import { checkAnswer } from "./output-schema.ts";
import { decideMcp, mcpPrompts, mcpRefusal, type McpPrompt } from "./mcp-consent.ts";
import { quiesce, watchRun, type HeadlessEvent } from "./watch.ts";

export interface Output {
  readonly stdout: (text: string) => void;
  /** `red`: paint the line, after it is cleaned for a terminal. */
  readonly stderr: (text: string, red?: boolean) => void;
}

type Approval = Extract<HeadlessEvent, { type: "approval_request" }>;

/** A plugin tool's approval name has a space, so the hint quotes it for the shell. */
const quoted = (tool: string): string => (tool.includes(" ") ? JSON.stringify(tool) : tool);

type Outcome = { ok: boolean; error?: string; code?: FailureCode };

/** The one-line reason a run stops at an approval it may not answer. */
export function approvalRefusal(approval: Approval): string {
  const first = approval.arguments.split("\n", 1)[0] ?? "";
  // A command is never cut short: what is left out could be the part that matters.
  const command = approval.tool === "command" || approval.tool.endsWith(".command");
  const clipped = first.length > 80 && !command ? `${first.slice(0, 77)}...` : first;
  const detail = first === "" ? "" : ` (${clipped})`;
  const allow = `--allow ${quoted(approval.tool)}`;
  if (approval.critical !== undefined)
    return (
      `critical command refused${detail}: it ${approval.critical}; a critical command always goes ` +
      `to a person, so a headless run refuses it, ${allow} included`
    );
  return (
    `approval needed for tool "${approval.tool}"${detail}; headless runs never approve for you: ` +
    `give it permission in the profile, or allow it once with ${allow}`
  );
}

/** What a client that cannot answer SyPi's question for a plugin says instead of answering. */
export const unanswered = (question: string) =>
  `${question.split("\n", 1)[0]} Not answered here; open SyPi in this folder to answer.`;

export const usageOf = (usage: SessionUsage | undefined) =>
  usage === undefined
    ? null
    : {
        requests: usage.requests,
        inputTokens: usage.input.value,
        outputTokens: usage.output.value,
        costUsd: usage.cost.value,
      };

/**
 * `sypi --print`: one prompt in a new session, the assistant's text streamed to stdout. Returns the exit
 * code: 0 on success, 1 with a one-line reason on stderr otherwise.
 */
export async function runPrint(
  session: RuntimeSession,
  client: ClientStore,
  options: HeadlessOptions,
  prompt: string,
  out: Output,
): Promise<number> {
  const { control } = session;
  let prepared;
  try {
    prepared = await prepareSession(session, client, options);
  } catch (error) {
    return finish(out, options, {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  for (const warning of prepared.warnings) out.stderr(`sypi: warning: ${warning}\n`);
  let text = "";
  let separate = false;
  const tools = new Map<string, { id: string; name: string; status: string; refused?: true }>();
  /** The first call that never ran: a run that was refused something did not do what was asked. */
  let refusal: string | undefined;
  let settle!: (outcome: Outcome) => void;
  const settled = new Promise<Outcome>((done) => {
    settle = done;
  });
  let stopped = false;
  const guard = createGuard(options, {
    cost: async () => spendOf(await control.usage?.(), session.subagents.agents.get()),
    stop: () => control.stop(),
    breached: (limit, message) => {
      stopped = true;
      settle({ ok: false, error: message, code: limit === "max-time" ? "max_time" : "max_cost" });
    },
    warn: (message) => out.stderr(`sypi: warning: ${message}\n`),
  });
  let thinking = false; // the last thing written to stderr was reasoning without its newline
  let waiting = false; // --wait-async: the first end of a run started the wait for background work
  let result: Outcome = { ok: true };
  /** An approval the runtime would not take: deny it so the run is not left waiting on it, then stop. */
  const abort = async (approvalId: string, error: string): Promise<void> => {
    stopped = true;
    try {
      await control.approve(approvalId, "deny");
      await control.stop();
    } finally {
      settle({ ok: false, error });
    }
  };
  const bound = options.maxTime === undefined ? {} : { timeoutMs: options.maxTime * 1000 };
  const watch = watchRun(
    client,
    (event, isNew) => {
      if (options.stream && event.type !== "done") {
        if (event.type !== "thinking" || options.printThoughts)
          out.stdout(`${JSON.stringify(event)}\n`);
      }
      if (event.type === "thinking") {
        if (options.printThoughts) {
          out.stderr(event.text);
          thinking = !event.text.endsWith("\n");
        }
      } else if (event.type === "text") {
        // Blocks are separated by a blank-free newline so tool-interleaved text does not run together.
        // A round whose call was refused leaves no tool event, so the next one's text says it is new.
        const lead = (separate || (isNew && text !== "")) && !text.endsWith("\n") ? "\n" : "";
        separate = false;
        text += lead + event.text;
        if (!options.json) out.stdout(lead + event.text);
      } else if (event.type === "tool_started") {
        tools.set(event.id, { id: event.id, name: event.name, status: "running" });
        separate = true;
      } else if (event.type === "tool_update") {
        separate = true; // streamed output is for hosts; print shows the final text only
      } else if (event.type === "tool_finished") {
        tools.set(event.id, {
          id: event.id,
          name: event.name,
          status: event.status,
          ...(event.refused === true ? { refused: true } : {}),
        });
        if (event.refused === true)
          refusal ??= `tool call refused: ${event.name}: ${event.output.split("\n", 1)[0] ?? ""}`;
      } else if (event.type === "approval_request") {
        if (allows(options.allow, event.tool) && event.critical === undefined) {
          void control
            .approve(event.approvalId, "once")
            .then((approved) =>
              approved.ok || stopped
                ? undefined
                : void abort(
                    event.approvalId,
                    `approval for tool "${event.tool}" failed: ${approved.reason}`,
                  ),
            );
        } else if (!stopped) {
          stopped = true;
          const reason = approvalRefusal(event);
          // Denying lets the model carry on; the run is stopped so nothing else is attempted.
          void control
            .approve(event.approvalId, "deny")
            .then(() => control.stop())
            .finally(() => settle({ ok: false, error: reason, code: "approval" }));
        }
      } else if (event.type === "ask_request") {
        if (event.origin !== undefined) {
          // SyPi asked for a plugin (e.g. permission in this folder): the run goes on without it.
          out.stderr(`sypi: warning: ${unanswered(event.question)}\n`);
          void control.answerAsk?.(event.askId, null);
        } else if (!stopped) {
          stopped = true;
          void control
            .answerAsk?.(event.askId, null)
            .then(() => control.stop())
            .finally(() =>
              settle({
                ok: false,
                error: "the model asked a question, which a headless run cannot answer",
                code: "approval",
              }),
            );
        }
      } else if (!options.waitAsync) {
        settle(
          event.error === undefined
            ? { ok: true }
            : { ok: false, error: guard.breach() ?? event.error },
        );
      } else {
        // A finished job's result may start more runs: stay until the session is quiet.
        if (event.error !== undefined && result.ok)
          result = { ok: false, error: guard.breach() ?? event.error };
        if (!waiting) {
          waiting = true;
          void quiesce(client, bound).then((quiet) =>
            settle(
              quiet
                ? result
                : {
                    ok: false,
                    error: `background work was still going after --max-time ${options.maxTime}s`,
                    code: "max_time",
                  },
            ),
          );
        }
      }
    },
    session.readback,
    options.waitAsync,
    options.continue !== undefined,
  );
  const refuseMcp = async (consent: McpPrompt, error: string): Promise<void> => {
    stopped = true;
    await decideMcp(control, consent, false);
    await control.stop();
    settle({ ok: false, error, code: "approval" });
  };
  const approveMcp = async (consent: McpPrompt): Promise<void> => {
    const decided = await decideMcp(control, consent, true);
    if (decided.ok || stopped) return;
    await refuseMcp(consent, `approval for MCP tool "${consent.tool}" failed: ${decided.reason}`);
  };
  const stopMcp = mcpPrompts(
    control,
    (runId) => watch.owns(runId),
    (consent) => {
      if (allows(options.allow, consent.tool)) void approveMcp(consent);
      else if (!stopped) void refuseMcp(consent, mcpRefusal(consent));
    },
  );
  /** A held message never starts by itself: withdraw it, so that sending it again cannot run it twice. */
  const stopHeld = session.queue.view.subscribe(() => {
    const held = session.queue.view
      .get()
      .rows.find((row) => row.held === true && row.sessionId === prepared.sessionId);
    if (held === undefined || stopped) return;
    stopped = true;
    const paused = "the session's queue is paused, so the message was not run";
    void session.queue.remove(held.id).then((removed) =>
      settle({
        ok: false,
        error: removed.ok
          ? `${paused}; open the session in SyPi and use /continue-queue`
          : `${paused} and is still queued: ${removed.reason}`,
      }),
    );
  });
  // --print has nobody to ask, and the run waits until the question is answered: compact once, say so.
  let answering = false;
  const stopCompaction = control.onContextChanged?.(() => {
    if (answering || stopped) return;
    answering = true;
    void (async () => {
      const view = await control.context?.();
      if (view?.phase !== "awaiting-consent") return;
      const decided = await control.decideCompaction?.("once");
      if (decided?.ok === true) {
        out.stderr(
          `sypi: warning: compacted the conversation without asking (${view.trigger?.replaceAll("-", " ") ?? "context limit"})\n`,
        );
        return;
      }
      stopped = true;
      await control.stop();
      settle({
        ok: false,
        error: `the runtime asked to compact the conversation and could not be answered${decided === undefined ? "" : `: ${decided.reason}`}; set the profile's Context compaction to auto`,
      });
    })().finally(() => {
      answering = false;
    });
  });
  const earlier = new Set(session.subagents.agents.get().map((agent) => agent.id));
  await guard.begin();
  const sent = await control.send(prompt).catch((error: unknown) => {
    // A run stopped by a limit can end its own request with a failure.
    if (guard.breach() === undefined) throw error;
    return { ok: false as const, reason: guard.breach() ?? "" };
  });
  if (sent.ok) watch.claim(sent.submissionId);
  if (!sent.ok) settle({ ok: false, error: guard.breach() ?? headlessReason(sent) });
  const settledOutcome = await settled;
  const children = session.subagents.agents.get().filter((agent) => !earlier.has(agent.id));
  const failed = children.find((agent) => agent.state === "failed");
  let outcome: Outcome =
    settledOutcome.ok && refusal !== undefined
      ? { ok: false, error: refusal, code: "refused" }
      : settledOutcome.ok && failed !== undefined
        ? { ok: false, error: `a subagent failed: ${failed.name}` }
        : settledOutcome;
  const mismatch =
    outcome.ok && options.outputSchema !== undefined ? checkAnswer(options.outputSchema, text) : [];
  if (mismatch.length > 0) {
    const reason = `the final answer does not match the output schema: ${mismatch.join("; ")}`;
    if (options.outputSchema?.strict === true)
      outcome = { ok: false, error: reason, code: "schema" };
    else out.stderr(`sypi: warning: ${reason}\n`);
  }
  await guard.end();
  watch.stop();
  stopMcp();
  stopHeld();
  stopCompaction?.();
  if (thinking) out.stderr("\n");
  if (!options.json && text !== "" && !text.endsWith("\n")) out.stdout("\n");
  return finish(out, options, {
    ...outcome,
    text,
    usage: {
      ...usageOf(await control.usage?.().catch(() => undefined)),
      ...childUsageOf(children),
    },
    model: prepared.model ?? null,
    sessionId: prepared.sessionId,
    toolCalls: [...tools.values()],
  });
}

/** What the run's subagents used, beside the session's own totals; absent when it started none. */
function childUsageOf(children: readonly SubagentView[]) {
  const spent = children.flatMap((agent) => (agent.usage === undefined ? [] : [agent.usage]));
  if (spent.length === 0) return {};
  const total = (read: (usage: (typeof spent)[number]) => number): number =>
    spent.reduce((sum, usage) => sum + read(usage), 0);
  return {
    subagents: {
      inputTokens: total((usage) => usage.inputTokens),
      outputTokens: total((usage) => usage.outputTokens),
      costUsd: total((usage) => usage.costMicroUsd ?? 0) / 1_000_000,
    },
  };
}

function finish(
  out: Output,
  options: HeadlessOptions,
  result: Outcome & Record<string, unknown>,
): number {
  const code =
    result.ok || result.error === undefined
      ? undefined
      : (result.code ?? codeOfError(result.error));
  if (options.json) {
    const json = {
      ...(options.stream ? { type: "result" } : {}),
      ...result,
      error: result.error ?? null,
      code: code ?? null,
    };
    out.stdout(`${JSON.stringify(json)}\n`);
  }
  if (result.error !== undefined) out.stderr(`sypi: ${result.error}\n`, options.color);
  return result.ok ? 0 : exitStatusOf(code);
}
