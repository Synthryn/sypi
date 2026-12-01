import { parseControlValue, type ControlObject } from "../../../protocol/src/session-contract.ts";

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

export function wireParams(value: unknown): ControlObject {
  const json = JSON.stringify(value);
  if (json === undefined) throw new Error("private runtime request is not JSON-compatible");
  const parsed = parseControlValue(new TextEncoder().encode(`${json}\n`));
  if (!record(parsed) || Array.isArray(parsed))
    throw new Error("private runtime request must be an object");
  return parsed;
}
