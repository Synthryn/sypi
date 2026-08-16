export const DECISION_TIMEOUT_MS = 5 * 60_000;
export const ENTRY_WINDOW_SIZE = 240;
export const MAX_INTERACTIVE_STREAMS = 32;
export function record(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
}
export function clampedInteger(value, fallback, minimum, maximum) {
  if (value === null) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.trunc(parsed)));
}
export function matchesRule(rule, request) {
  const agent = rule.agent.trim().toLocaleLowerCase();
  return (
    request.kind === "permission" &&
    (agent === "*" || agent === request.agentName.toLocaleLowerCase()) &&
    request.prompt.toLocaleLowerCase().includes(rule.contains.toLocaleLowerCase())
  );
}
