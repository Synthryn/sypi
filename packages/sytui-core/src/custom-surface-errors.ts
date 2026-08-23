import {
  SYTUI_CORE_REVISION,
  contractErrorContext,
  contractFailure,
  type ContractResult,
} from "@sytui/spec";

export type CustomSurfaceFailureCode =
  | "SYTUI_BOUNDARY_INVALID_UNICODE"
  | "SYTUI_BOUNDARY_LIMIT_EXCEEDED"
  | "SYTUI_BOUNDARY_MALFORMED_VALUE"
  | "SYTUI_BOUNDARY_UNSAFE_NUMBER";

export class CustomSurfaceInputError extends Error {
  readonly code: CustomSurfaceFailureCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(
    code: CustomSurfaceFailureCode,
    expected: string,
    received: string,
    remedy = "repair the custom surface content and retry",
  ) {
    super(`${code}: ${received}`);
    this.name = "CustomSurfaceInputError";
    this.code = code;
    this.expected = expected;
    this.received = received;
    this.remedy = remedy;
  }
}

export function customSurfaceFailure(cause: unknown): ContractResult<never> {
  if (cause instanceof CustomSurfaceInputError) {
    return contractFailure({
      code: cause.code,
      class: cause.code === "SYTUI_BOUNDARY_LIMIT_EXCEEDED" ? "resource-limit" : "invalid-input",
      operation: "boundary.parse",
      expected: [cause.expected],
      received: [cause.received],
      remedy: cause.remedy,
      context: contractErrorContext({
        contractId: "sytui.core",
        contractRevision: SYTUI_CORE_REVISION,
      }),
    });
  }
  return contractFailure({
    code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
    class: "invalid-input",
    operation: "boundary.parse",
    expected: ["a bounded custom surface render transaction"],
    received: [cause instanceof Error ? `<${cause.name}>` : "<unknown>"],
    remedy: "repair the custom surface callback and retry",
    context: contractErrorContext({
      contractId: "sytui.core",
      contractRevision: SYTUI_CORE_REVISION,
    }),
  });
}

export function invalid(expected: string, received: string): never {
  throw new CustomSurfaceInputError("SYTUI_BOUNDARY_MALFORMED_VALUE", expected, received);
}

export function limit(label: string, received: number): never {
  throw new CustomSurfaceInputError(
    "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    `${label} within the custom surface resource limit`,
    `${label}=${String(received)}`,
    "reduce the custom surface content or configured limit and retry",
  );
}

export function unsafe(label: string, received: number): never {
  throw new CustomSurfaceInputError(
    "SYTUI_BOUNDARY_UNSAFE_NUMBER",
    `${label} as a bounded safe integer`,
    `${label}=${String(received)}`,
    "replace the custom surface coordinate or dimension with a bounded integer",
  );
}
