import type { RuntimeSession } from "../runtime/connect-shared.ts";
import type { ApprovalChoice } from "../runtime/control.ts";
import type { ClientStore } from "../state/client-store.ts";
import { allows, type HeadlessOptions } from "./args.ts";
import { createHostTools, type HostToolsGate } from "./host-tools.ts";
import { headlessReason } from "./failure-code.ts";
import { createGuard, spendOf } from "./limits.ts";
import { createMcpConsent } from "./mcp-consent.ts";
import { createRpc, PROTOCOL_VERSIONS } from "./rpc.ts";
import { pushEvents } from "./push.ts";
import { prepareSession } from "./session.ts";
import { quiesce, watchRun, type HeadlessEvent } from "./watch.ts";

const CHOICES: readonly string[] = ["once", "session", "always", "deny"];
/** The commands that put a message in the session or answer the run in flight. */
const RUN_COMMANDS = [
  "prompt",
  "steer",
  "follow_up",
  "abort",
  "abort_and_prompt",
  "stop",
  "approval_answer",
  "ask_answer",
] as const;
const TEXT_COMMANDS: readonly string[] = ["prompt", "steer", "follow_up", "abort_and_prompt"];

const object = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/**
 * `sypi --mode ndjson`: one JSON object per line each way (protocol version 1, see docs/headless.md).
 * The caller sends commands, each with an optional `id` that every reply echoes; it receives `ready`,
 * the run's events, a `response` per answered command, `error` for a line or command that was
 * refused, and `done`. Returns the exit code once `lines` ends and the run in flight is over.
 */
export async function runNdjson(
  session: RuntimeSession & HostToolsGate,
  client: ClientStore,
  options: HeadlessOptions,
  lines: AsyncIterable<string>,
  write: (line: string) => void,
): Promise<number> {
  const { control } = session;
  const send = (event: Record<string, unknown>): void => write(`${JSON.stringify(event)}\n`);
  let prepared;
  try {
    prepared = await prepareSession(session, client, options);
  } catch (error) {
    send({ type: "error", message: error instanceof Error ? error.message : String(error) });
    return 1;
  }
  for (const warning of prepared.warnings) send({ type: "warning", message: warning });
  let sessionId = prepared.sessionId;
  let active = false; // a message the caller sent is running
  let outstanding = 0; // runs the caller's messages still owe: the one going and those queued
  let keepQueue = false; // an abort_and_prompt: the queue goes on after the run it stops
  const idleWaiters: (() => void)[] = [];
  const offered = new Set<string>(); // approvals this run raised: the only ones it may answer
  let closed = false; // input ended: nobody is left to answer
  let approvalFailed = false;
  let lastFailed = false;
  let watch: ReturnType<typeof watchRun> | undefined;

  const runsGoing = (): boolean => {
    client.flush();
    return Object.values(client.get().entities.runs).some(
      (run) => run.sessionId === sessionId && run.status === "running",
    );
  };
  const busy = (): boolean => active || runsGoing();
  const settleIdle = (): void => {
    if (!active) for (const wake of idleWaiters.splice(0)) wake();
  };
  const whenIdle = (): Promise<void> =>
    active ? new Promise((wake) => idleWaiters.push(wake)) : Promise.resolve();

  const guard = createGuard(options, {
    cost: async () => spendOf(await control.usage?.(), session.subagents.agents.get()),
    stop: () => control.stop(),
    breached: (limit, message) => send({ type: "limit_reached", limit, message }),
    warn: (message) => send({ type: "warning", message }),
  });

  const approveUpFront = (approvalId: string): void => {
    void control.approve(approvalId, "once").then((result) => {
      if (!result.ok) {
        // An approval the runtime refused leaves the run waiting on it for ever.
        approvalFailed = true;
        send({ type: "error", message: `approval ${approvalId}: ${result.reason}` });
        refuseUnanswerable(approvalId);
      }
      return result.ok;
    });
  };
  const refuseUnanswerable = (approvalId: string): void => {
    void control.approve(approvalId, "deny").then(() => control.stop());
  };

  const onDone = (event: Extract<HeadlessEvent, { type: "done" }>): void => {
    void guard.end();
    const { runs, ...frame } = event;
    send({ ...frame, sessionId });
    if (!active) return; // a run a finished job started, not one of the caller's
    lastFailed = !event.ok;
    // Messages queued behind the run follow it, unless it failed (the runtime holds them then)
    // or the caller aborted it to go on with them.
    outstanding -= runs;
    if (outstanding > 0 && (event.ok || keepQueue)) {
      keepQueue = false;
      void guard.begin();
      return;
    }
    outstanding = 0;
    keepQueue = false;
    active = false;
    settleIdle();
  };

  const arm = (): void => {
    watch?.stop();
    watch = watchRun(
      client,
      (event) => {
        // A critical command always goes to a person: the caller answers it, --allow or not.
        if (
          event.type === "approval_request" &&
          allows(options.allow, event.tool) &&
          event.critical === undefined
        ) {
          approveUpFront(event.approvalId);
          return; // allowed up front: the caller is not asked
        }
        if (event.type === "thinking" && !options.printThoughts) return;
        if (event.type === "done") return onDone(event);
        if (event.type === "approval_request") offered.add(event.approvalId);
        send({ ...event });
        if (event.type === "approval_request" && closed) refuseUnanswerable(event.approvalId);
      },
      session.readback,
      true,
      options.continue !== undefined,
    );
  };

  const hostTools = createHostTools(control, session.hostToolsEnabled === true, send);
  const mcp = createMcpConsent(control, (runId) => watch?.owns(runId) === true, {
    allowed: (tool) => allows(options.allow, tool),
    send,
    closed: () => closed,
    failed: (message) => {
      approvalFailed = true;
      send({ type: "error", message });
    },
  });
  const rpc = {
    ...hostTools.handlers,
    ...createRpc(
      session,
      client,
      {
        busy,
        emit: send,
        switched: (id) => {
          sessionId = id;
          guard.rebase();
          arm();
        },
      },
      session.handoff,
    ),
  };
  const commands = [...RUN_COMMANDS, ...Object.keys(rpc)];
  send({
    type: "ready",
    protocol: PROTOCOL_VERSIONS.at(-1),
    protocols: PROTOCOL_VERSIONS,
    commands,
    sessionId,
    model: prepared.model ?? null,
  });
  arm();
  const stopPush = pushEvents(session, send);

  /** What a command's reply carries back: the caller's `id` when it sent one. */
  type Reply = { readonly id?: string | number };
  const answer = (reply: Reply, command: string, data?: Record<string, unknown>): void =>
    send({ type: "response", ...reply, command, ...data });
  const refuse = (reply: Reply, message: string): void =>
    send({ type: "error", ...reply, message });
  const answered = (reply: Reply, what: string, result: { ok: boolean; reason?: string }): void => {
    if (result.ok) {
      if (reply.id !== undefined) answer(reply, what);
    } else refuse(reply, `${what}: ${result.reason ?? "refused"}`);
  };

  /** `prompt` (idle only), `follow_up` (any time), `steer` (during a run) and `abort_and_prompt`. */
  const submit = async (reply: Reply, command: string, text: string): Promise<void> => {
    const limit = guard.refusal();
    if (limit !== undefined) return refuse(reply, `${command}: ${limit}`);
    const going = busy();
    if (command === "prompt" && going)
      return refuse(reply, "a run is active; wait for done or send stop");
    if (command === "steer" && !going)
      return refuse(reply, "steer: no run is active; send prompt or follow_up");
    // The runtime queues a message sent during a run, as the composer does.
    if (!active) {
      // Nothing of the caller's is going; a run a finished job started counts as the first.
      active = true;
      outstanding = going ? 1 : 0;
      await guard.begin();
    }
    outstanding += 1;
    const sent = await control.send(text);
    if (sent.ok) watch?.claim(sent.submissionId);
    else {
      outstanding -= 1;
      if (outstanding <= 0) {
        outstanding = 0;
        active = false;
        void guard.end();
      }
      settleIdle();
      return refuse(reply, headlessReason(sent));
    }
    if (command === "abort_and_prompt" && going) {
      keepQueue = true;
      const stopped = await session.queue.stopAndContinue();
      if (!stopped.ok) {
        keepQueue = false;
        return refuse(reply, `abort_and_prompt: ${stopped.reason}`);
      }
    }
    if (reply.id !== undefined || command !== "prompt") answer(reply, command);
  };

  for await (const line of lines) {
    if (line.trim() === "") continue;
    let message: Record<string, unknown> | undefined;
    try {
      message = object(JSON.parse(line));
    } catch {
      message = undefined;
    }
    const type = message?.["type"];
    if (message === undefined || typeof type !== "string") {
      send({ type: "error", message: "each line must be a JSON object with a type" });
      continue;
    }
    const id = message["id"];
    if (id !== undefined && typeof id !== "string" && typeof id !== "number") {
      send({ type: "error", message: "id must be a string or a number" });
      continue;
    }
    const reply: Reply = id === undefined ? {} : { id };
    const text = message["text"];
    const handler = Object.hasOwn(rpc, type) ? rpc[type] : undefined;
    if (TEXT_COMMANDS.includes(type) && typeof text === "string") {
      await submit(reply, type, text);
    } else if (
      type === "approval_answer" &&
      typeof message["approvalId"] === "string" &&
      typeof message["choice"] === "string" &&
      CHOICES.includes(message["choice"])
    ) {
      const hostAnswer =
        hostTools.answer(message["approvalId"], message["choice"] !== "deny") ??
        mcp.answer(message["approvalId"], message["choice"]);
      answered(
        reply,
        "approval_answer",
        hostAnswer !== undefined
          ? await hostAnswer
          : offered.has(message["approvalId"])
            ? await control.approve(
                message["approvalId"],
                message["choice"] as ApprovalChoice,
                undefined,
                undefined,
                typeof message["note"] === "string" ? message["note"] : undefined,
              )
            : { ok: false, reason: "that approval is not waiting on this run" },
      );
    } else if (type === "ask_answer" && typeof message["askId"] === "string") {
      const selected = message["selected"];
      const asked = message["text"];
      const skip = message["skip"] === true;
      answered(
        reply,
        "ask_answer",
        (await control.answerAsk?.(
          message["askId"],
          skip
            ? null
            : {
                selected: Array.isArray(selected)
                  ? selected.filter((s) => typeof s === "string")
                  : [],
                text: typeof asked === "string" ? asked : "",
              },
        )) ?? { ok: false, reason: "this runtime cannot take answers" },
      );
    } else if (type === "stop" || type === "abort") {
      answered(reply, type, await control.stop());
    } else if (handler !== undefined) {
      const result = await handler(message);
      if (result.ok) answer(reply, type, result.data);
      else refuse(reply, `${type}: ${result.error}`);
    } else {
      refuse(reply, `unknown or malformed message "${type}"`);
    }
  }
  closed = true;
  await hostTools.close();
  await mcp.close();
  if (busy()) {
    client.flush();
    for (const approval of Object.values(client.get().entities.approvals)) {
      if (approval.status === "pending" && offered.has(approval.id))
        refuseUnanswerable(approval.id);
    }
  }
  await whenIdle();
  if (options.waitAsync) {
    const quiet = await quiesce(
      client,
      options.maxTime === undefined ? {} : { timeoutMs: options.maxTime * 1000 },
    );
    if (!quiet)
      send({
        type: "limit_reached",
        limit: "max-time",
        message: `background work was still going after --max-time ${options.maxTime}s`,
      });
  }
  watch?.stop();
  mcp.stop();
  stopPush();
  return approvalFailed || (options.failOnError && lastFailed) ? 1 : 0;
}
