import { createHash, randomUUID } from "node:crypto";
import type { ExecutionIdentity } from "../../../protocol/src/handshake-contract.ts";
import type { McpContextEntry } from "../../../protocol/src/mcp-context.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import type { AuthoritySnapshot, McpContextGrantSelector } from "../permissions/grants.ts";
import type { ApprovalConsentTarget, GrantClaim, GrantEnforcement } from "../service/grants.ts";

export const digest = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function mcpContextDeclarationBinding(
  descriptor: ControlObject,
  protocolVersion: string,
): string {
  return digest({ descriptor, protocolVersion });
}

export interface McpContextApproval {
  readonly approvalId: string;
  readonly operationId: string;
  readonly reference: string;
  readonly grantId: string;
  readonly binding: string;
  readonly execution: ExecutionIdentity;
  readonly serverId: string;
  readonly operation: McpContextGrantSelector["operation"];
  readonly target: string;
  readonly arguments: ControlObject;
  readonly selector: McpContextGrantSelector;
}
export interface McpContextConsentTarget extends ApprovalConsentTarget {
  readonly target: McpContextApproval;
}

export interface McpContextAuthorization {
  readonly grantId: string;
  readonly execution: ExecutionIdentity;
  readonly arguments: Readonly<Record<string, string>>;
  readonly selector: McpContextGrantSelector;
  current(): boolean;
}

/** Server metadata selects an operation; only a current user-issued grant authorizes it. */
export async function authorizeMcpContext(input: {
  readonly operationId: string;
  readonly execution: ExecutionIdentity;
  readonly serverId: string;
  readonly entry: McpContextEntry;
  readonly arguments: Readonly<Record<string, string>>;
  readonly authority: AuthoritySnapshot | undefined;
  readonly grants: GrantEnforcement;
  readonly request: (target: McpContextConsentTarget) => Promise<boolean>;
  readonly isCurrent: () => boolean;
  readonly signal?: AbortSignal;
}): Promise<McpContextAuthorization | undefined> {
  const { entry, operationId } = input;
  const execution = Object.freeze({ ...input.execution });
  const source = { ...entry.provenance };
  const family = entry.family;
  const targetId = entry.target;
  const currentSource = (): boolean => {
    if (input.signal?.aborted) return false;
    try {
      return (
        input.isCurrent() &&
        entry.family === family &&
        entry.target === targetId &&
        entry.provenance.serverIdentity === source.serverIdentity &&
        entry.provenance.protocolVersion === source.protocolVersion &&
        entry.provenance.generation === source.generation &&
        entry.provenance.declarationBinding === source.declarationBinding &&
        source.declarationBinding ===
          mcpContextDeclarationBinding(entry.descriptor, source.protocolVersion)
      );
    } catch {
      return false;
    }
  };
  if (!input.authority || !currentSource()) return undefined;
  const args = Object.freeze({ ...input.arguments });
  if (Object.values(args).some((value) => typeof value !== "string")) return undefined;
  if (entry.family === "resources" && Object.keys(args).length !== 0) return undefined;
  const selector: McpContextGrantSelector = Object.freeze({
    family: "mcp-context",
    serverIdentity: source.serverIdentity,
    operation: family === "resources" ? "resource.read" : "prompt.get",
    target: targetId,
    protocolVersion: source.protocolVersion,
    declarationBinding: source.declarationBinding,
    argumentsDigest: digest(args),
  });
  let snapshot = input.authority;
  let claim: GrantClaim | undefined = input.grants.match(execution.profileId, snapshot, selector);
  let grantId = claim?.id;
  if (!claim) {
    snapshot = await input.grants.capture(execution.profileId);
    if (!currentSource() || digest(input.arguments) !== selector.argumentsDigest) return undefined;
    const approvalId = randomUUID();
    grantId = `consent:${approvalId}`;
    const binding = digest({ execution, selector, operationId: operationId });
    const target: McpContextConsentTarget = {
      approvalId,
      operationId: operationId,
      execution,
      selectors: [selector],
      target: {
        approvalId,
        operationId,
        reference: entry.reference,
        grantId,
        binding,
        execution,
        serverId: input.serverId,
        operation: selector.operation,
        target: selector.target,
        arguments: args,
        selector,
      },
    };
    if (!(await input.request(target))) return undefined;
    claim = await input.grants.approved(
      execution.profileId,
      snapshot,
      approvalId,
      execution,
      binding,
    );
  }
  if (!claim || !grantId) return undefined;
  const retained = claim;
  const current = () =>
    currentSource() && retained.current() && digest(input.arguments) === selector.argumentsDigest;
  if (!current()) return undefined;
  return { execution, grantId, arguments: args, selector, current };
}
