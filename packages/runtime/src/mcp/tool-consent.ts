import { randomUUID } from "node:crypto";
import { hostToolsIdentity } from "../../../protocol/src/host-tools-contract.ts";
import { digest } from "./context-consent.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import type { SelectedMcpTool } from "../agent/file-turn-core.ts";
import type { AuthoritySnapshot, GrantSelector } from "../permissions/grants.ts";
import { freezeMetadata } from "./catalogue-validation.ts";
import { dispatchFolded } from "./fold.ts";
import type { ApprovalConsentTarget, GrantClaim, GrantEnforcement } from "../service/grants.ts";

type Context = Parameters<NonNullable<SelectedMcpTool["authorizeInvocation"]>>[0];
export interface McpConsentTarget extends ApprovalConsentTarget {
  target: {
    approvalId: string;
    binding: string;
    execution: Context["execution"];
    /** The configured server's name, shown to the person; `selector` is what a grant is bound to. */
    serverName?: string;
    tool: string;
    arguments: ControlObject;
    selector: Extract<GrantSelector, { family: "mcp" }>;
    /** The connection that registered a host tool; only that connection's bridge may answer. */
    owner?: string;
  };
}

/** Discovery and source eligibility are ceilings, not remembered user consent. */
export function consentMcpTools(
  tools: readonly SelectedMcpTool[],
  context: Pick<Context, "execution" | "scope">,
  grants: GrantEnforcement,
  request: (target: McpConsentTarget) => Promise<boolean>,
  authority: AuthoritySnapshot | undefined,
): readonly SelectedMcpTool[] {
  return tools.map((tool) => {
    if (tool.discoverySearch) return tool;
    // Each tool behind a folded server asks and is granted on its own name and arguments.
    if (tool.folded)
      return dispatchFolded(
        tool,
        consentMcpTools(tool.folded.members, context, grants, request, authority),
        tool.folded.authorizeList,
      );
    const claims = new WeakMap<ControlObject, { claim: GrantClaim; digest: string }>();
    const source = tool.authorizeInvocation;
    return {
      ...tool,
      authorizeInvocation: (input) => {
        const retained = claims.get(input.arguments);
        return (
          retained?.claim.current() === true &&
          retained.digest === digest(input.arguments) &&
          source?.(input) === true
        );
      },
      catalogue: {
        get entries() {
          return tool.catalogue.entries;
        },
        async invokeTool(input) {
          claims.delete(input.arguments);
          try {
            const execution = context.execution;
            if (
              !authority ||
              digest(tool.execution) !== digest(execution) ||
              !tool.catalogue.entries?.includes(input.entry) ||
              input.entry !== tool.entry ||
              input.signal?.aborted ||
              source?.({ ...context, entry: input.entry, arguments: input.arguments }) !== true
            )
              return { status: "denied" };
            const encoded = parseRpcEnvelope(
              encodeRpcRequest("tools/call", 0, { arguments: input.arguments }),
            );
            if (
              encoded.kind !== "request" ||
              !encoded.params ||
              Array.isArray(encoded.params) ||
              typeof encoded.params !== "object"
            )
              return { status: "denied" };
            const args = (encoded.params as ControlObject)["arguments"] as ControlObject;
            freezeMetadata(args);
            const serverIdentity = input.entry.provenance.serverIdentity;
            if (!serverIdentity) return { status: "denied" };
            const selector: Extract<GrantSelector, { family: "mcp" }> = {
              family: "mcp",
              serverIdentity,
              tool: input.entry.provenance.name,
              schemaBinding: digest(input.entry.descriptor),
              argumentsDigest: digest(args),
            };
            let snapshot = authority;
            let claim = grants.match(execution.profileId, snapshot, selector);
            if (!claim) {
              snapshot = await grants.capture(execution.profileId);
              const approvalId = randomUUID();
              const binding = digest({ execution, selector });
              const hostOwned =
                serverIdentity === hostToolsIdentity(String(input.entry.provenance.context));
              const target: McpConsentTarget = {
                approvalId,
                execution,
                selectors: [selector],
                // The grant would name a connection that never comes back, so only "once" is offered.
                ...(hostOwned
                  ? {
                      persistentUnavailableReason:
                        "A host tool's connection is temporary; each call asks.",
                    }
                  : {}),
                target: {
                  approvalId,
                  binding,
                  execution,
                  ...(tool.serverName === undefined ? {} : { serverName: tool.serverName }),
                  tool: selector.tool,
                  // The call's transcript card, so a client joins the question to it.
                  ...(input.toolCallId === undefined
                    ? {}
                    : { toolCallId: `tool-${context.scope.submissionId}-${input.toolCallId}` }),
                  arguments: args,
                  selector,
                  ...(hostOwned ? { owner: String(input.entry.provenance.context) } : {}),
                },
              };
              if (grants.unattended || !(await request(target))) return { status: "denied" };
              claim = await grants.approved(
                execution.profileId,
                snapshot,
                approvalId,
                execution,
                binding,
              );
            }
            if (
              !claim ||
              !claim.current() ||
              input.signal?.aborted ||
              digest(input.arguments) !== selector.argumentsDigest
            )
              return { status: "denied" };
            claims.set(input.arguments, { claim, digest: selector.argumentsDigest });
            return await tool.catalogue.invokeTool({
              ...input,
              arguments: args,
              authorizeInvocation: () =>
                claim.current() &&
                digest(input.arguments) === selector.argumentsDigest &&
                input.authorizeInvocation?.() === true,
            });
          } catch {
            return { status: "denied" };
          }
        },
      },
    };
  });
}
