import { type ControlObject } from "./session-contract.ts";

export const errorKinds = [
  "unsupported-version",
  "unsupported-required-feature",
  "unsupported-required-interaction",
  "not-authenticated",
  "not-authorized",
  "stale-identity",
  "revision-conflict",
  "submission-conflict",
  "stale-target",
  "nonce-mismatch",
  "already-decided",
  "unsupported-contribution",
  "limit-exceeded",
  "item-too-large",
  "snapshot-unavailable",
  "repair-required",
  "unavailable",
] as const;
export type PublicErrorKind = (typeof errorKinds)[number];
export class PublicContractError extends Error {
  readonly kind: PublicErrorKind;
  constructor(kind: PublicErrorKind) {
    super(kind);
    this.kind = kind;
  }
}
export class PublicWireError extends SyntaxError {
  readonly code: -32700 | -32600 | -32601 | -32602;
  readonly id: string | null;
  constructor(code: PublicWireError["code"], requestId: string | null) {
    super("invalid public wire request");
    this.code = code;
    this.id = requestId;
  }
}
export function refuse(kind: PublicErrorKind): never {
  throw new PublicContractError(kind);
}
export function same(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object")
    return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) => Object.hasOwn(right, key) && same(Reflect.get(left, key), Reflect.get(right, key)),
    )
  );
}

/**
 * Outbound only. Codec output is JSON by construction and the bounded RPC encoder re-validates
 * every value; interface types merely lack the index signature `ControlObject` requires.
 */
export function toWire(value: unknown): ControlObject {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- compile-time only, see above
  return value as ControlObject;
}
