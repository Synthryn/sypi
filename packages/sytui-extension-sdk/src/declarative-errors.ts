import { contractErrorContext, contractFailure, type ContractResult } from "@sytui/spec";
import { CONTRACT_ID, CONTRACT_REVISION } from "./declarative-limits.ts";

export function failure(
  code:
    | "SYTUI_BOUNDARY_LIMIT_EXCEEDED"
    | "SYTUI_CONTRACT_REVISION_UNSUPPORTED"
    | "SYTUI_HASH_MISMATCH"
    | "SYTUI_MANIFEST_MALFORMED"
    | "SYTUI_PROFILE_UNSUPPORTED"
    | "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
  errorClass: "contract-mismatch" | "invalid-input" | "resource-limit" | "unavailable-capability",
  expected: string,
  received: string,
  remedy: string,
  retryability: "after-correction" | "never" = "after-correction",
): ContractResult<never> {
  return contractFailure({
    code,
    class: errorClass,
    operation: "manifest.verify",
    expected: [expected],
    received: [received],
    remedy,
    retryability,
    terminalOutcome: errorClass === "unavailable-capability" ? "unavailable" : "rejected",
    context: contractErrorContext({ contractId: CONTRACT_ID, contractRevision: CONTRACT_REVISION }),
  });
}

export function malformed(expected: string, received: string): ContractResult<never> {
  return failure(
    "SYTUI_MANIFEST_MALFORMED",
    "invalid-input",
    expected,
    received,
    "send one closed, schema-valid declarative package with bounded values",
  );
}
