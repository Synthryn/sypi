import {
  parseControlValue,
  type ControlObject,
  type ControlValue,
} from "../../../protocol/src/session-contract.ts";

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The runtime answered with a JSON-RPC error, so the request's outcome is not a lost reply. */
export class PrivateRuntimeRpcError extends Error {
  readonly code: number;
  constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
}

export function text(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 1_048_576;
}

export function resultObject(value: unknown): Record<string, unknown> {
  if (!record(value)) throw new Error("private runtime returned an invalid response");
  return value;
}

/** The value as validated JSON; anything JSON cannot carry is refused. */
export function controlValue(value: unknown): ControlValue {
  const json = JSON.stringify(value);
  if (json === undefined) throw new Error("private runtime request is not JSON-compatible");
  return parseControlValue(new TextEncoder().encode(`${json}\n`));
}

export function wireParams(value: unknown): ControlObject {
  const parsed = controlValue(value);
  if (!record(parsed) || Array.isArray(parsed))
    throw new Error("private runtime request must be an object");
  return parsed;
}

/**
 * The typed exit of a wire guard whose checks TypeScript cannot follow (key-list loops, callbacks,
 * helpers that return a status). A guard that can be an assertion function or type predicate must
 * be one instead; every call site here states why it cannot.
 */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the caller names the type its own guard checked
export function checkedAs<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see above
  return value as T;
}
