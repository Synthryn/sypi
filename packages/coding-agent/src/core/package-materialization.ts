import { isRecord } from "./package-install-context.ts";

export interface MaterializationRequest {
  readonly source: string;
  readonly reason: "missing" | "version-mismatch" | "refresh";
}

export type MaterializationRequirementKind =
  | "external-account"
  | "api-key"
  | "token"
  | "password"
  | "system-tool";

export interface MaterializationRequirement {
  readonly kind: MaterializationRequirementKind;
  readonly name: string;
}

export type MaterializationRequirements =
  | readonly MaterializationRequirement[]
  | { readonly kind: "unknown" };

export interface MaterializationAcceptance {
  readonly type: "accepted";
  readonly request: MaterializationRequest;
  readonly requirements: MaterializationRequirements;
}

export interface RequirementDisclosure {
  readonly request: MaterializationRequest;
  readonly requirements: MaterializationRequirements;
  readonly acceptance: MaterializationAcceptance;
}

export type MaterializationDecision =
  | { readonly action: "install"; readonly evidence: RequirementDisclosure }
  | { readonly action: "skip" }
  | { readonly action: "error"; readonly message?: string };

export type MaterializationHandler = (
  request: MaterializationRequest,
) => Promise<MaterializationDecision>;

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actualKeys = Reflect.ownKeys(value);
  return actualKeys.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function isMaterializationRequirementKind(value: unknown): value is MaterializationRequirementKind {
  switch (value) {
    case "external-account":
    case "api-key":
    case "token":
    case "password":
    case "system-tool":
      return true;
    default:
      return false;
  }
}

function isMaterializationRequirement(value: unknown): value is MaterializationRequirement {
  if (!isRecord(value) || !hasExactKeys(value, ["kind", "name"])) return false;
  return (
    isMaterializationRequirementKind(value["kind"]) &&
    typeof value["name"] === "string" &&
    value["name"].trim() !== ""
  );
}

function isMaterializationRequirements(value: unknown): value is MaterializationRequirements {
  if (Array.isArray(value)) {
    const entryKeys = Reflect.ownKeys(value).filter((key) => key !== "length");
    return entryKeys.length === value.length && value.every(isMaterializationRequirement);
  }
  return isRecord(value) && hasExactKeys(value, ["kind"]) && value["kind"] === "unknown";
}

function isMaterializationRequirementEntries(
  value: MaterializationRequirements,
): value is readonly MaterializationRequirement[] {
  return Array.isArray(value);
}

function materializationRequirementsMatch(
  left: MaterializationRequirements,
  right: MaterializationRequirements,
): boolean {
  const leftIsEntries = isMaterializationRequirementEntries(left);
  const rightIsEntries = isMaterializationRequirementEntries(right);
  if (!leftIsEntries && !rightIsEntries) return left.kind === right.kind;
  if (!leftIsEntries || !rightIsEntries || left.length !== right.length) return false;
  return left.every(
    (requirement, index) =>
      requirement.kind === right[index]?.kind && requirement.name === right[index]?.name,
  );
}

function isMaterializationRequest(value: unknown): value is MaterializationRequest {
  if (!isRecord(value) || !hasExactKeys(value, ["source", "reason"])) return false;
  return (
    typeof value["source"] === "string" &&
    value["source"].trim() !== "" &&
    (value["reason"] === "missing" ||
      value["reason"] === "version-mismatch" ||
      value["reason"] === "refresh")
  );
}

function materializationRequestsMatch(
  left: MaterializationRequest,
  right: MaterializationRequest,
): boolean {
  return left.source === right.source && left.reason === right.reason;
}

/** Validate a receipt before a package operation can materialize a remote source. */
export function isExactMaterializationReceipt(
  value: unknown,
  request: MaterializationRequest,
): value is RequirementDisclosure {
  if (!isRecord(value) || !hasExactKeys(value, ["request", "requirements", "acceptance"]))
    return false;
  if (
    !isMaterializationRequest(value["request"]) ||
    !materializationRequestsMatch(value["request"], request)
  )
    return false;
  if (!isMaterializationRequirements(value["requirements"])) return false;

  const acceptance = value["acceptance"];
  if (!isRecord(acceptance) || !hasExactKeys(acceptance, ["type", "request", "requirements"]))
    return false;
  return (
    acceptance["type"] === "accepted" &&
    isMaterializationRequest(acceptance["request"]) &&
    materializationRequestsMatch(acceptance["request"], request) &&
    isMaterializationRequirements(acceptance["requirements"]) &&
    materializationRequirementsMatch(acceptance["requirements"], value["requirements"])
  );
}
