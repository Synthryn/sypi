import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { failure, type ControlResult, type RuntimeControl } from "./control.ts";

/** A window of a background job's output, redacted by the runtime. */
export interface JobOutputRange {
  /** Offset of the first byte returned; later than asked when older output has left the window. */
  readonly offset: number;
  readonly nextOffset: number;
  /** Bytes the job has written in all. */
  readonly end: number;
  readonly text: string;
  /** The job ended and this window reaches its last byte. */
  readonly done: boolean;
}

export type JobOutputResult =
  | { readonly ok: true; readonly range: JobOutputRange }
  | { readonly ok: false; readonly reason: string };

function rangeOf(value: unknown): JobOutputRange | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const { offset, nextOffset, end, text, done } = value as Record<string, unknown>;
  return typeof offset === "number" &&
    typeof nextOffset === "number" &&
    typeof end === "number" &&
    typeof text === "string" &&
    typeof done === "boolean"
    ? { offset, nextOffset, end, text, done }
    : undefined;
}

/** The controls that stop a background job and read its output, over the runtime's `client.job.*` calls. */
export function jobControl(
  call: (method: string, params: ControlObject) => Promise<ControlResult>,
  request: (method: string, params: ControlObject) => Promise<unknown>,
): Pick<RuntimeControl, "cancelJob" | "jobOutput"> {
  return {
    cancelJob: (jobId) => call("client.job.cancel", { jobId }),
    async jobOutput(jobId, offset, limit) {
      try {
        const range = rangeOf(await request("client.job.output", { jobId, offset, limit }));
        return range === undefined
          ? { ok: false, reason: "the runtime sent an unreadable output range" }
          : { ok: true, range };
      } catch (error) {
        return failure(error);
      }
    },
  };
}
