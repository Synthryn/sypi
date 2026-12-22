import { isRecord } from "../../../../protocol/src/value-guards.ts";
import type { Redactor } from "../../redaction/redactor.ts";
import { approvalPreview } from "../approval-preview.ts";
import type {
  PrivateRuntimeProvider,
  PrivateRuntimeApproval,
  PrivateRuntimeCommandApprovalTarget,
  PrivateRuntimeApprovalPrincipal,
} from "./types.ts";
import type { RuntimeApprovalRequest } from "./runtime-state.ts";
import { digest, exactKeys, identifier } from "./rpc-frames.ts";

export function approvalPrincipal(
  provider: PrivateRuntimeProvider | undefined,
): PrivateRuntimeApprovalPrincipal | undefined {
  if (!provider) return undefined;
  return Object.freeze({
    kind: "model",
    provider:
      provider.kind === "xai-responses" ||
      provider.kind === "meta-responses" ||
      provider.kind === "azure-responses"
        ? "responses"
        : (provider.kind ?? "responses"),
    model: provider.selection.model,
  });
}

export function publicApproval(
  approvalId: string,
  approval: RuntimeApprovalRequest,
  redactor: Redactor,
): PrivateRuntimeApproval {
  const request = approval.target;
  const expectedRevision =
    approval.operation === "create" ? "target-absent" : request.expectedRevision;
  if (typeof expectedRevision !== "string") {
    throw new TypeError("approved file replacement requires a captured revision");
  }
  const preview = approvalPreview(
    approval,
    approval.operation,
    { ...request, expectedRevision },
    redactor,
  );
  return {
    approvalId,
    approvalBinding: request.approvalBinding,
    operation: approval.operation,
    principal: approval.principal,
    execution: request.execution,
    grantId: request.grantId,
    path: request.path,
    resourcePath: request.resourcePath,
    expectedRevision,
    replacementDigest: `sha256:${digest(request.replacement)}`,
    replacement: request.replacement,
    ...(preview === undefined ? {} : { preview }),
  };
}

export function encodeApprovalBinding(value: unknown): PrivateRuntimeApproval | undefined {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "approvalId",
      "approvalBinding",
      "operation",
      "principal",
      "execution",
      "grantId",
      "path",
      "resourcePath",
      "expectedRevision",
      "replacementDigest",
      "replacement",
      ...(Object.hasOwn(value, "preview") ? ["preview"] : []),
    ])
  )
    return undefined;
  const execution = value["execution"];
  const principal = value["principal"];
  const operation = value["operation"];
  if (
    (operation !== "read" &&
      operation !== "edit" &&
      operation !== "create" &&
      operation !== "replace") ||
    !identifier(value["approvalId"]) ||
    !identifier(value["approvalBinding"]) ||
    !identifier(value["grantId"]) ||
    !identifier(value["path"]) ||
    !identifier(value["resourcePath"]) ||
    !identifier(value["expectedRevision"]) ||
    !identifier(value["replacementDigest"]) ||
    typeof value["replacement"] !== "string" ||
    !isRecord(principal) ||
    !exactKeys(principal, ["kind", "provider", "model"]) ||
    principal["kind"] !== "model" ||
    (principal["provider"] !== "responses" &&
      principal["provider"] !== "messages" &&
      principal["provider"] !== "generate-content" &&
      principal["provider"] !== "chat-completions" &&
      principal["provider"] !== "bedrock-converse" &&
      principal["provider"] !== "acp") ||
    !identifier(principal["model"]) ||
    !isRecord(execution) ||
    !exactKeys(execution, ["profileId", "runId", "generation", "configRevision"]) ||
    !identifier(execution["profileId"]) ||
    !identifier(execution["runId"]) ||
    !identifier(execution["generation"]) ||
    !identifier(execution["configRevision"])
  ) {
    return undefined;
  }
  return value as unknown as PrivateRuntimeApproval;
}

export function commandApprovalTarget(
  value: unknown,
): PrivateRuntimeCommandApprovalTarget | undefined {
  if (!isRecord(value) || !exactKeys(value, ["approvalId", "callId", "execution", "binding"])) {
    return undefined;
  }
  const execution = value["execution"];
  if (
    !identifier(value["approvalId"]) ||
    !identifier(value["callId"]) ||
    !identifier(value["binding"]) ||
    !isRecord(execution) ||
    !exactKeys(execution, ["profileId", "runId", "generation", "configRevision"]) ||
    !identifier(execution["profileId"]) ||
    !identifier(execution["runId"]) ||
    !identifier(execution["generation"]) ||
    !identifier(execution["configRevision"])
  ) {
    return undefined;
  }
  return value as unknown as PrivateRuntimeCommandApprovalTarget;
}
