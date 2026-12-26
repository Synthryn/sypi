import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  openPrivateSubdirectory,
  readPrivateJson,
  writePrivateJsonAtomic,
} from "./private-files.ts";
import type { JournalScope } from "./journal/types.ts";

const TIMING_BYTES = 256;
const REFUSAL_BYTES = 32 * 1024;
const REFUSAL_TEXT = 4000;

/** A tool call that did not run, a plugin hook's refusal or a denial: the transcript shows it as a card with the words. */
export interface RefusedCall {
  readonly callId: string;
  /** The package that refused it; absent when the person or a permission rule did. */
  readonly packageId: string | undefined;
  /** The tool the model called, so the card and headless output name what was refused. */
  readonly tool: string;
  /** What the card is headed with when no package refused it. */
  readonly headline?: "Denied" | "Stopped" | "Refused";
  /** What the call was, in words ("Edit README.md"). */
  readonly what: string;
  readonly message: string;
}

/** How long each tool call ran and why one did not, kept so a reloaded transcript still shows it. */
export interface ToolTimingStore {
  record(scope: JournalScope, callId: string, durationMs: number): void;
  /** The saved duration, or undefined when none was kept (a call from before timings were saved). */
  read(scope: JournalScope, callId: string): number | undefined;
  recordRefusal(scope: JournalScope, call: RefusedCall): void;
  readRefusal(scope: JournalScope, callId: string): RefusedCall | undefined;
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
  const pathFor = (scope: JournalScope, callId: string, suffix = "") =>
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
        .digest("hex")}${suffix}.json`,
    );
  return Object.freeze({
    recordRefusal(scope: JournalScope, call: RefusedCall): void {
      try {
        writePrivateJsonAtomic(
          pathFor(scope, call.callId, "-refused"),
          {
            // Names the owner, so erasing the session finds this file.
            scope: { identity: scope.identity },
            ...call,
            what: call.what.slice(0, REFUSAL_TEXT),
            message: call.message.slice(0, REFUSAL_TEXT),
          },
          REFUSAL_BYTES,
        );
      } catch {
        // The words are display only; losing them leaves the bare card.
      }
    },
    readRefusal(scope: JournalScope, callId: string): RefusedCall | undefined {
      try {
        const value = readPrivateJson(pathFor(scope, callId, "-refused"), REFUSAL_BYTES) as
          | Partial<RefusedCall>
          | undefined;
        return value?.callId === callId &&
          typeof value.tool === "string" &&
          typeof value.what === "string" &&
          typeof value.message === "string"
          ? (value as RefusedCall)
          : undefined;
      } catch {
        return undefined;
      }
    },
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
