import type { StdioJobControlSignalSource } from "@sytui/host-node";
import type { SytuiJobControlHooks } from "./facade-types.ts";

type JobControlSignal = "SIGCONT" | "SIGTSTP";

export function createJobControlSignalSource(
  jobControlHooks: SytuiJobControlHooks | undefined,
  useDefaultProcess: boolean,
): StdioJobControlSignalSource | undefined {
  if (jobControlHooks !== undefined) {
    return Object.freeze({
      on: (event: JobControlSignal, listener: () => void): unknown =>
        jobControlHooks.on(event, listener),
      removeListener: (event: JobControlSignal, listener: () => void): unknown =>
        jobControlHooks.removeListener(event, listener),
    });
  }
  if (!useDefaultProcess) return undefined;
  return Object.freeze({
    on: (event: JobControlSignal, listener: () => void): unknown => process.on(event, listener),
    removeListener: (event: JobControlSignal, listener: () => void): unknown =>
      process.removeListener(event, listener),
  });
}

export function defaultJobControlStop(): void {
  if (process.platform === "win32") return;
  process.kill(process.pid, "SIGSTOP");
}
