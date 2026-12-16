import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type { ClientStore } from "../state/client-store.ts";
import type { JobEntity } from "../state/entities.ts";

const STATUSES: readonly string[] = ["running", "exited", "failed", "cancelled", "timed_out"];

function jobOf(value: unknown): JobEntity | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const { jobId, sessionId, callId, label, status, startedAt, endedAt, exitCode, signal } = raw;
  const { outputBytes, tail, unseen } = raw;
  return typeof jobId === "string" &&
    typeof sessionId === "string" &&
    typeof callId === "string" &&
    typeof label === "string" &&
    typeof status === "string" &&
    STATUSES.includes(status) &&
    typeof startedAt === "number" &&
    (endedAt === null || typeof endedAt === "number") &&
    (exitCode === null || typeof exitCode === "number") &&
    (signal === null || typeof signal === "string") &&
    typeof outputBytes === "number" &&
    typeof tail === "string"
    ? {
        id: jobId,
        sessionId,
        callId,
        label,
        status: status as JobEntity["status"],
        startedAt,
        endedAt,
        exitCode,
        signal,
        outputBytes,
        tail,
        ...(unseen === true ? { unseen } : {}),
      }
    : undefined;
}

/**
 * Reads the runtime's background jobs in every session: a window on a new session still shows the
 * jobs the workspace runs. A runtime that does not know the call has nothing to add.
 */
export async function loadJobs(
  request: (method: string, params: ControlObject) => Promise<unknown>,
  client: ClientStore,
): Promise<void> {
  try {
    const state = (await request("client.jobs.state", {})) as { jobs?: unknown } | null;
    const list = Array.isArray(state?.jobs) ? (state.jobs as unknown[]) : [];
    client.setJobs(list.flatMap((item) => jobOf(item) ?? []));
  } catch {
    // The next change of a job asks again.
  }
}
