/** Model-facing subagent messages and lifecycle presentation. */
import type { SubagentAgentDef } from "./subagent-facade.ts";
import { renderHandoff } from "./subagent-handoff.ts";
import { DEFAULT_SUBAGENT_SETTINGS } from "./subagent-settings.ts";
import type { SubagentAgentSnapshot } from "./subagent-snapshots.ts";

export function subagentPersonaBlock(definition: SubagentAgentDef): string {
  return `<sypi-active-agent name="${definition.name}">\nYou are now acting as the "${definition.name}" agent for this session.\n${definition.prompt}\n</sypi-active-agent>`;
}

export const SUBAGENT_ASK_NO_PARENT =
  "UNRESOLVED — you have no parent to ask (you are the top-level agent). Do NOT guess: you are talking to the user directly, so put the clarifying question to them in your reply before proceeding (use whatever ask-the-user tool your host offers if one exists).";
export const SUBAGENT_ASK_TIMED_OUT =
  "UNRESOLVED — your parent did not answer in time. Do NOT guess or assume a default. Stop this ambiguous path and end your run with a `blocked` handoff naming the open question.";
export function subagentParentNotesText(notes: readonly string[]): string {
  return `MESSAGE FROM YOUR PARENT (mid-task update — adjust course accordingly):\n${notes.map((note) => `- ${note}`).join("\n")}`;
}
export function renderSubagentRecord(record: SubagentAgentSnapshot): string {
  return `${record.id}  ${record.name}  [${record.status}]  ${record.summary}`;
}
export function subagentSettledNotice(
  record: SubagentAgentSnapshot,
  outcome: { readonly ok: boolean; readonly result?: string },
): string {
  const first = outcome.result?.split("\n", 1)[0]?.trim() ?? "";
  const brief = first.length > 120 ? `${first.slice(0, 119)}…` : first;
  const status = record.status === "canceled" ? "canceled" : outcome.ok ? "done" : "failed";
  return `${record.id} (${record.name}) ${status}${brief === "" ? "" : ` — ${brief}`}`;
}
export function subagentSettledNoticesBlock(notices: readonly string[]): string {
  return `<sypi-subagents-settled>\nBackground subagents settled since your last turn:\n${notices.join("\n")}\nFetch a full result with the agent tool (op:status <id>); op:merge <id> lands an isolated worktree.\n</sypi-subagents-settled>`;
}
export function subagentStatusText(record: SubagentAgentSnapshot): string {
  if (
    (record.status === "done" || record.status === "failed" || record.status === "canceled") &&
    record.handoff !== undefined
  )
    return `${renderSubagentRecord(record)}\n--- handoff ---\n${renderHandoff(record.handoff, record.isolated === true ? record.worktree : undefined)}`;
  if (
    (record.status === "done" || record.status === "failed" || record.status === "canceled") &&
    record.result !== undefined
  )
    return `${renderSubagentRecord(record)}\n--- result ---\n${record.result}`;
  const tail = (record.tail ?? []).slice(-8);
  return tail.length === 0
    ? renderSubagentRecord(record)
    : `${renderSubagentRecord(record)}\n${tail.join("\n")}`;
}

export const SUBAGENT_WAIT_TIMEOUT_MS = DEFAULT_SUBAGENT_SETTINGS.waitTimeoutMs;
export async function waitForSubagentSettle(
  manager: {
    readonly waitFor: (
      id: string,
      signal?: AbortSignal,
    ) => Promise<SubagentAgentSnapshot | undefined>;
    readonly status: (id: string) => SubagentAgentSnapshot | undefined;
  },
  id: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<SubagentAgentSnapshot | undefined> {
  return await new Promise<SubagentAgentSnapshot | undefined>((resolve, reject) => {
    const waitSignal = new AbortController();
    // Every settling path clears the timer and drops the abort listener; the
    // manager waiter is also cancelled so a long-lived child cannot retain it.
    const timer = setTimeout(() => {
      waitSignal.abort();
      signal?.removeEventListener("abort", abort);
      resolve(manager.status(id));
    }, timeoutMs);
    timer.unref?.();
    const abort = (): void => {
      clearTimeout(timer);
      waitSignal.abort();
      reject(new Error("Operation aborted"));
    };
    if (signal?.aborted === true) {
      abort();
      return;
    }
    signal?.addEventListener("abort", abort, { once: true });
    void manager.waitFor(id, waitSignal.signal).then(
      (record) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        resolve(record);
        return undefined;
      },
      (error: unknown) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}
