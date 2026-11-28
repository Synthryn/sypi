import type { Progress, Result } from "./engine.ts";

export interface Session {
  question: string | undefined;
  progress: Progress | undefined;
  running: boolean;
  startedAt: number;
  endedAt: number | undefined;
  report: Result | undefined;
  savedPath: string | undefined;
  notice: string;
  stop: (() => void) | undefined;
}

export const newSession = (): Session => ({
  question: undefined,
  progress: undefined,
  running: false,
  startedAt: 0,
  endedAt: undefined,
  report: undefined,
  savedPath: undefined,
  notice: "",
  stop: undefined,
});
