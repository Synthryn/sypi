import type { ChildProcess } from "node:child_process";

export const CAFFEINATE_MODES = ["sleep", "display"] as const;

export type CaffeinateMode = (typeof CAFFEINATE_MODES)[number];

export interface InhibitorCommand {
  readonly command: string;
  readonly args: readonly string[];
  readonly description: string;
  readonly releaseOnStdinClose?: boolean;
  readonly custom?: boolean;
}

export interface ProcessHandle {
  readonly stdin: ChildProcess["stdin"];
  readonly killed: boolean;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  once(event: "error", listener: (error: Error) => void): this;
  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  removeAllListeners(event: "error" | "exit"): this;
  kill(signal?: NodeJS.Signals): boolean;
}
