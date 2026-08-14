export const DEFAULT_MAX_PARALLEL_TOOL_CALLS = 4;

const MAX_TOOL_TIMEOUT_MS = 2_147_483_647;

export function resolveMaxParallelToolCalls(value: number | undefined): number {
  const resolved = value ?? DEFAULT_MAX_PARALLEL_TOOL_CALLS;
  if (!Number.isSafeInteger(resolved) || resolved < 1) {
    throw new TypeError("agent: maxParallelToolCalls must be a positive safe integer");
  }
  return resolved;
}

export function resolveToolTimeoutMs(
  toolName: string,
  value: number | undefined,
): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_TOOL_TIMEOUT_MS) {
    throw new TypeError(
      `agent: tool "${toolName}" timeoutMs must be an integer from 1 to ${MAX_TOOL_TIMEOUT_MS}`,
    );
  }
  return value;
}
