import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  openPrivateSubdirectory,
  readPrivateJson,
  writePrivateJsonAtomic,
} from "./private-files.ts";
import type { JournalScope } from "./journal/types.ts";

const TIMING_BYTES = 256;

/** How long each tool call ran, kept so a reloaded transcript still shows it. */
export interface ToolTimingStore {
  record(scope: JournalScope, callId: string, durationMs: number): void;
  /** The saved duration, or undefined when none was kept (a call from before timings were saved). */
  read(scope: JournalScope, callId: string): number | undefined;
}

export function openToolTimingStore(options: {
  readonly stateDirectory: string;
  readonly workspaceDirectory: string;
}): ToolTimingStore {
  const directory = openPrivateSubdirectory(
    options.stateDirectory,
    options.workspaceDirectory,
    "tool-timings",
  );
  const pathFor = (scope: JournalScope, callId: string) =>
    join(
      directory,
      `${createHash("sha256")
        .update(
          JSON.stringify([
            scope.identity.runtimeId,
            scope.identity.historyId,
            scope.identity.sessionId,
            scope.clientId,
            scope.submissionId,
            callId,
          ]),
        )
        .digest("hex")}.json`,
    );
  return Object.freeze({
    record(scope: JournalScope, callId: string, durationMs: number): void {
      try {
        writePrivateJsonAtomic(
          pathFor(scope, callId),
          {
            kind: "tool-timing",
            schemaVersion: 1,
            durationMs: Math.max(0, Math.round(durationMs)),
          },
          TIMING_BYTES,
        );
      } catch {
        // The duration is display only; losing it never changes the call.
      }
    },
    read(scope: JournalScope, callId: string): number | undefined {
      try {
        const value = readPrivateJson(pathFor(scope, callId), TIMING_BYTES);
        const duration = (value as { durationMs?: unknown } | undefined)?.durationMs;
        return typeof duration === "number" && Number.isSafeInteger(duration) && duration >= 0
          ? duration
          : undefined;
      } catch {
        return undefined;
      }
    },
  });
}
