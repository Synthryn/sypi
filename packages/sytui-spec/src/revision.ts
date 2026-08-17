import {
  contractErrorContext,
  contractFailure,
  contractSuccess,
  safeContractValue,
  type ContractResult,
} from "./errors.ts";

const REVISION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const CONTRACT_IDENTIFIER_PATTERN =
  /^(?:@[A-Za-z0-9][A-Za-z0-9._-]{0,62}\/)?[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_CONTRACT_IDENTIFIER_LENGTH = 128;

export interface RevisionIdentity {
  readonly major: string;
  readonly minor: string;
  readonly text: string;
}

export interface RevisionReference {
  readonly contractId: string;
  readonly revision: string;
}

export function parseRevision(value: unknown): ContractResult<RevisionIdentity> {
  if (typeof value !== "string") return malformedRevision(value);
  const match = REVISION_PATTERN.exec(value);
  if (match === null) return malformedRevision(value);
  const major = match[1];
  const minor = match[2];
  if (major === undefined || minor === undefined) return malformedRevision(value);
  return contractSuccess(Object.freeze({ major, minor, text: value }));
}

export function isExactV0Revision(value: unknown): value is string {
  const parsed = parseRevision(value);
  return parsed.ok && parsed.value.major === "0";
}

export function isContractIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_CONTRACT_IDENTIFIER_LENGTH &&
    CONTRACT_IDENTIFIER_PATTERN.test(value)
  );
}

export function revisionsMatch(expected: RevisionReference, received: RevisionReference): boolean {
  return expected.contractId === received.contractId && expected.revision === received.revision;
}

function malformedRevision(value: unknown): ContractResult<never> {
  return contractFailure({
    code: "SYTUI_REVISION_MALFORMED",
    class: "invalid-input",
    operation: "revision.parse",
    expected: ["immutable major.minor revision"],
    received: [safeContractValue(value)],
    remedy: "provide an exact revision such as 0.1 without latest, patch, or range syntax",
    context: contractErrorContext(),
  });
}
