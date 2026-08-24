import type { SytuiRunSignal } from "./facade-types.ts";

export const PUBLIC_RUN_SIGNAL_VALUES = [
  "SIGABRT",
  "SIGBREAK",
  "SIGHUP",
  "SIGINT",
  "SIGPIPE",
  "SIGQUIT",
  "SIGTERM",
  "interrupt",
  "terminate",
  null,
] as const;

const TERMINATING_RUN_SIGNALS: readonly SytuiRunSignal[] = Object.freeze([
  "SIGABRT",
  "SIGBREAK",
  "SIGHUP",
  "SIGPIPE",
  "SIGQUIT",
  "SIGTERM",
  "terminate",
]);

export function isTerminatingRunSignal(signal: SytuiRunSignal | null): boolean {
  return signal !== null && TERMINATING_RUN_SIGNALS.includes(signal);
}
