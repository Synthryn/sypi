export const MAX_NODES = 4096;
export const MAX_DEPTH = 64;
export const MAX_VIEWPORT = 32768;
export const MAX_RATIONAL_COMPONENT = 1n << 256n;
export const INT32_MIN = -(2 ** 31);
export const INT32_MAX = 2 ** 31 - 1;

export type LayoutFailureCode =
  | "SYTUI_AXIS_LIMIT_EXCEEDED"
  | "SYTUI_BOUNDARY_LIMIT_EXCEEDED"
  | "SYTUI_BOUNDARY_MALFORMED_VALUE"
  | "SYTUI_BOUNDARY_UNSAFE_NUMBER";

export class LayoutInputError extends Error {
  readonly code: LayoutFailureCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(code: LayoutFailureCode, expected: string, received: string, remedy: string) {
    super(`${code}: ${received}`);
    this.name = "LayoutInputError";
    this.code = code;
    this.expected = expected;
    this.received = received;
    this.remedy = remedy;
  }
}

export function invalid(expected: string, received: string): never {
  throw new LayoutInputError(
    "SYTUI_BOUNDARY_MALFORMED_VALUE",
    expected,
    received,
    "send a complete closed layout value with the documented discriminants",
  );
}

export function unsafe(label: string, received: number): never {
  throw new LayoutInputError(
    "SYTUI_BOUNDARY_UNSAFE_NUMBER",
    `${label} as a safe integer`,
    `${label}=${String(received)}`,
    "replace the value with a bounded integer cell measurement",
  );
}

export function limit(label: string, received: number): never {
  throw new LayoutInputError(
    "SYTUI_AXIS_LIMIT_EXCEEDED",
    `${label} within the SyTUI layout limit`,
    `${label}=${String(received)}`,
    "reduce the layout tree, viewport, or overlay count and retry",
  );
}
