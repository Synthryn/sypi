import { StringDecoder } from "node:string_decoder";
import type { JobStream } from "../commands/job-output.ts";
import { endOf } from "../commands/job-types.ts";
import type { JobManager } from "../commands/jobs.ts";
import type { OwnedCommandResult } from "../commands/process-runner.ts";

export interface Handover {
  readonly signal: AbortSignal;
  stop(): void;
  observe(stream: JobStream): (chunk: Buffer) => void;
  /** Resolves with the command's result, or `"slow"` when it was still going after `ms`. */
  race(running: Promise<OwnedCommandResult>, ms: number): Promise<OwnedCommandResult | "slow">;
  /** Feeds job `jobId` from the process: what it printed so far, what follows, how it ended. */
  attach(
    owner: JobManager,
    jobId: string,
    running: Promise<OwnedCommandResult>,
    finish: () => void,
  ): void;
}

/**
 * A foreground command that may turn into a background job while it runs. Its output is held until
 * the job exists, then goes to the job; its process is stopped through `signal`, which a revoked
 * grant or a stopped call aborts, the call's abort only until the handover.
 */
export function createHandover(
  manager: JobManager | undefined,
  revoked: AbortSignal,
  call: AbortSignal | undefined,
): Handover {
  const link = new AbortController();
  let handedOver = false;
  const seen: { stream: JobStream; chunk: Buffer }[] = [];
  let seenBytes = 0;
  let forward: ((stream: JobStream, chunk: Buffer) => void) | undefined;
  revoked.addEventListener("abort", () => link.abort(), { once: true });
  call?.addEventListener(
    "abort",
    () => {
      if (!handedOver) link.abort();
    },
    { once: true },
  );
  return {
    signal: link.signal,
    stop: (): void => link.abort(),
    observe: (stream: JobStream) => (chunk: Buffer) => {
      if (forward !== undefined) return forward(stream, chunk);
      seen.push({ stream, chunk });
      seenBytes += chunk.length;
      const keep = manager?.limits.maxOutputBytes ?? 0;
      while (seenBytes > keep && seen.length > 1) seenBytes -= seen.shift()?.chunk.length ?? 0;
    },
    async race(running: Promise<OwnedCommandResult>, ms: number) {
      let timer: NodeJS.Timeout | undefined;
      return await Promise.race([
        running,
        new Promise<"slow">((accept) => {
          timer = setTimeout(() => accept("slow"), ms);
        }),
      ]).finally(() => clearTimeout(timer));
    },
    attach(
      owner: JobManager,
      jobId: string,
      running: Promise<OwnedCommandResult>,
      finish: () => void,
    ): void {
      const decoders = { stdout: new StringDecoder("utf8"), stderr: new StringDecoder("utf8") };
      forward = (stream, chunk) =>
        void owner.report(jobId, { append: decoders[stream].write(chunk), stream });
      for (const entry of seen.splice(0)) forward(entry.stream, entry.chunk);
      handedOver = true;
      void running
        .then(
          (result) => owner.report(jobId, { status: endOf(result), exitCode: result.exitCode }),
          () => owner.report(jobId, { status: "failed", exitCode: null }),
        )
        .finally(finish);
    },
  };
}
