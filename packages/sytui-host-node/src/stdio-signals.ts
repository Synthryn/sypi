export type StdioProcessSignal =
  | "SIGABRT"
  | "SIGBREAK"
  | "SIGHUP"
  | "SIGINT"
  | "SIGPIPE"
  | "SIGQUIT"
  | "SIGTERM";

const POSIX_PROCESS_SIGNALS: readonly StdioProcessSignal[] = Object.freeze([
  "SIGINT",
  "SIGTERM",
  "SIGHUP",
  "SIGQUIT",
  "SIGABRT",
  "SIGPIPE",
]);
const WINDOWS_PROCESS_SIGNALS: readonly StdioProcessSignal[] = Object.freeze([
  "SIGINT",
  "SIGTERM",
  "SIGBREAK",
]);

export function resolveStdioProcessSignals(
  declared: readonly StdioProcessSignal[] | undefined,
): readonly StdioProcessSignal[] {
  const candidates = process.platform === "win32" ? WINDOWS_PROCESS_SIGNALS : POSIX_PROCESS_SIGNALS;
  if (declared === undefined) return candidates;
  const allowed = new Set<StdioProcessSignal>(declared);
  return Object.freeze(candidates.filter((signal) => allowed.has(signal)));
}
