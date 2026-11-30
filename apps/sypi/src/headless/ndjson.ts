import type { RuntimeSession } from "../runtime/connect-shared.ts";
import type { ApprovalChoice } from "../runtime/control.ts";
import type { ClientStore } from "../state/client-store.ts";
import type { HeadlessOptions } from "./args.ts";
import { prepareSession } from "./session.ts";
import { watchRun } from "./watch.ts";

const CHOICES: readonly string[] = ["once", "session", "always", "deny"];

const object = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/**
 * `sypi --mode ndjson`: one JSON object per line each way. The caller sends `prompt`,
 * `approval_answer`, `ask_answer` and `stop`; it receives `ready`, the run's events, `error` for a
 * line or request that was refused, and `done`. Returns the exit code once `lines` ends and the
 * run in flight is over.
 */
export async function runNdjson(
  session: RuntimeSession,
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
  send({ type: "ready", sessionId: prepared.sessionId, model: prepared.model ?? null });
  let running: Promise<void> | undefined;
  const offered = new Set<string>(); // approvals this run raised: the only ones it may answer
  let closed = false; // input ended: nobody is left to answer
  let approvalFailed = false;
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

  const prompt = (text: string): void => {
    if (running !== undefined) {
      send({ type: "error", message: "a run is active; wait for done or send stop" });
      return;
    }
    let resolve!: () => void;
    running = new Promise<void>((done) => {
      resolve = done;
    });
    const watch = watchRun(
      client,
      (event) => {
        if (event.type === "approval_request" && options.allow.includes(event.tool)) {
          approveUpFront(event.approvalId);
          return; // allowed up front: the caller is not asked
        }
        if (event.type === "approval_request") offered.add(event.approvalId);
        send({ ...event, ...(event.type === "done" ? { sessionId: prepared.sessionId } : {}) });
        if (event.type === "approval_request" && closed) refuseUnanswerable(event.approvalId);
        if (event.type !== "done") return;
        watch.stop();
        running = undefined;
        resolve();
      },
      session.readback,
    );
    void control.send(text).then((sent) => {
      if (sent.ok) return true;
      watch.stop();
      running = undefined;
      send({ type: "error", message: sent.reason });
      resolve();
      return false;
    });
  };

  const answered = (what: string, result: { ok: boolean; reason?: string }): void => {
    if (!result.ok) send({ type: "error", message: `${what}: ${result.reason ?? "refused"}` });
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
    } else if (type === "prompt" && typeof message["text"] === "string") {
      prompt(message["text"]);
    } else if (
      type === "approval_answer" &&
      typeof message["approvalId"] === "string" &&
      typeof message["choice"] === "string" &&
      CHOICES.includes(message["choice"])
    ) {
      answered(
        "approval_answer",
        offered.has(message["approvalId"])
          ? await control.approve(message["approvalId"], message["choice"] as ApprovalChoice)
          : { ok: false, reason: "that approval is not waiting on this run" },
      );
    } else if (type === "ask_answer" && typeof message["askId"] === "string") {
      const selected = message["selected"];
      const text = message["text"];
      const skip = message["skip"] === true;
      answered(
        "ask_answer",
        (await control.answerAsk?.(
          message["askId"],
          skip
            ? null
            : {
                selected: Array.isArray(selected)
                  ? selected.filter((s) => typeof s === "string")
                  : [],
                text: typeof text === "string" ? text : "",
              },
        )) ?? { ok: false, reason: "this runtime cannot take answers" },
      );
    } else if (type === "stop") {
      answered("stop", await control.stop());
    } else {
      send({ type: "error", message: `unknown or malformed message "${type}"` });
    }
  }
  closed = true;
  if (running !== undefined) {
    client.flush();
    for (const approval of Object.values(client.get().entities.approvals)) {
      if (approval.status === "pending" && offered.has(approval.id))
        refuseUnanswerable(approval.id);
    }
  }
  await running;
  return approvalFailed ? 1 : 0;
}
