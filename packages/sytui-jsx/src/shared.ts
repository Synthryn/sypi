import type { MountError, MountResult } from "./types.ts";

export const MAX_CHILDREN = 65_536;
export const MAX_PROPS = 256;
export const MAX_PROP_DEPTH = 32;
export const MAX_MOUNT_REQUESTS = 1_024;
export const MAX_MOUNT_LISTENERS = 4_096;
export class UIInputError extends Error {
  readonly code = "sytui-jsx-invalid-input" as const;

  constructor(message: string) {
    super(message);
    this.name = "UIInputError";
  }
}
export class MountInputError extends Error {
  readonly code = "mount-invalid-input" as const;

  constructor(message: string) {
    super(message);
    this.name = "MountInputError";
  }
}

export function success<Value>(value: Value): MountResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

export function failure<Value>(error: MountError): MountResult<Value> {
  return Object.freeze({ ok: false as const, error });
}

export function mountError(
  code: MountError["code"],
  operation: string,
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
): MountError {
  return Object.freeze({
    code,
    operation,
    expected: Object.freeze([...expected]),
    received: Object.freeze([...received]),
    remedy,
    redacted: true as const,
  });
}

export function describeCause(cause: unknown): string {
  if (cause instanceof Error) return `${cause.name}:${cause.message.length}`;
  return typeof cause;
}

export function isFiniteInteger(value: number): boolean {
  return Number.isFinite(value) && Number.isInteger(value);
}

export function boundedLimit(value: number, maximum: number): number {
  if (!isFiniteInteger(value) || value < 1 || value > maximum) {
    throw new UIInputError(`limit must be between 1 and ${maximum}`);
  }
  return value;
}
