import { execFile } from "node:child_process";
import type { CheckpointLifecycleHost } from "./checkpoint-lifecycle.ts";

function checkpointExitCode(error: unknown): number {
  if (typeof error !== "object" || error === null || !("code" in error)) return 1;
  const code = error.code;
  return typeof code === "number" ? code : 1;
}

/** Build the default process-backed checkpoint host for an interactive session. */
export function createCheckpointHost(): CheckpointLifecycleHost {
  return {
    run: async (command, args) =>
      await new Promise((resolve) => {
        execFile(command, args, { encoding: "utf8" }, (error, stdout, stderr) => {
          resolve({ stdout, stderr, code: error === null ? 0 : checkpointExitCode(error) });
        });
      }),
    config: () => ({ listLimit: 20, execOutputClamp: 500 }),
  };
}
