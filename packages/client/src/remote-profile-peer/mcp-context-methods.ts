import type { McpContextApproval } from "../../../runtime/src/mcp/context-consent.ts";
import {
  parseMcpContextPage,
  parseMcpContextRequest,
  parseMcpContextResult,
  parseMcpContextOriginal,
} from "../../../protocol/src/mcp-context.ts";
import { parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { wireParams } from "./wire.ts";
import { parseMcpContextApprovalPending, parseApprovalOffers } from "./approval-wire.ts";
import type { PeerContext } from "./peer-context.ts";
import type { RemoteProfilePeerWithTransfer } from "../remote-profile-peer.ts";

export function mcpContextMethods(
  ctx: PeerContext,
): Pick<
  RemoteProfilePeerWithTransfer,
  | "pageMcpContexts"
  | "invokeMcpContext"
  | "cancelMcpContext"
  | "getMcpContextOriginal"
  | "onMcpContextApproval"
  | "getMcpContextApprovalOffers"
  | "decideMcpContextApproval"
> {
  const { call, mcpContextRequests, connection, decideMcpConsent } = ctx;
  return {
    async pageMcpContexts(profileId, serverId, cursor) {
      const page = parseMcpContextPage(
        wireParams(
          await call("client.mcp.context.page", {
            profileId,
            serverId,
            ...(cursor === undefined ? {} : { cursor }),
          }),
        ),
      );
      if (page.profileId !== profileId || page.serverId !== serverId)
        throw new Error("MCP context page changed owner");
      return page;
    },
    async invokeMcpContext(request) {
      const params: ControlObject = {
        operationId: request.operationId,
        profileId: request.profileId,
        serverId: request.serverId,
        reference: request.reference,
        arguments: Object.freeze({ ...request.arguments }),
      };
      const captured = parseMcpContextRequest(params);
      if (mcpContextRequests.has(captured.operationId))
        throw new Error("MCP context operation is already pending");
      Object.freeze(params);
      mcpContextRequests.set(captured.operationId, captured);
      try {
        const result = parseMcpContextResult(
          wireParams(await call("client.mcp.context.invoke", params)),
        );
        if (
          result.reference.operationId !== captured.operationId ||
          result.reference.profileId !== captured.profileId
        )
          throw new Error("MCP context response changed owner");
        return result;
      } finally {
        mcpContextRequests.delete(captured.operationId);
      }
    },
    async cancelMcpContext(reference) {
      const result = wireParams(
        await call("client.mcp.context.cancel", {
          operationId: reference.operationId,
          profileId: reference.profileId,
        }),
      );
      if (Object.keys(result).length !== 1 || typeof result["requested"] !== "boolean")
        throw new Error("invalid MCP context cancellation response");
    },
    async getMcpContextOriginal(reference, offset = 0) {
      if (!Number.isSafeInteger(offset) || offset < 0)
        throw new TypeError("invalid MCP context original offset");
      const value = parseMcpContextOriginal(
        wireParams(
          await call("client.mcp.context.original.get", {
            operationId: reference.operationId,
            profileId: reference.profileId,
            offset,
          }),
        ),
      );
      if (
        value.status === "available" &&
        (value.reference.operationId !== reference.operationId ||
          value.reference.profileId !== reference.profileId ||
          value.offset !== offset)
      )
        throw new Error("MCP original changed owner or range");
      return value;
    },
    onMcpContextApproval(listener) {
      return connection.onFrame((frame) => {
        const envelope = parseRpcEnvelope(frame);
        if (
          envelope.kind !== "notification" ||
          envelope.method !== "runtime.mcp.context.approval.pending"
        )
          return;
        let approval: McpContextApproval;
        try {
          approval = parseMcpContextApprovalPending(envelope.params);
        } catch {
          return;
        }
        const owner = mcpContextRequests.get(approval.operationId);
        if (
          owner &&
          owner.profileId === approval.execution.profileId &&
          owner.serverId === approval.serverId &&
          (owner.reference === approval.reference ||
            (owner.reference.startsWith("command:") && approval.operation === "prompt.get"))
        )
          listener(approval);
      });
    },
    async getMcpContextApprovalOffers(approval) {
      approval = parseMcpContextApprovalPending(approval);
      return parseApprovalOffers(
        await call("client.mcp.approval.offers.get", { approval }),
        approval.approvalId,
        approval.execution.profileId,
        "mcp-context",
      );
    },
    async decideMcpContextApproval(approval, decision, choice) {
      await decideMcpConsent(parseMcpContextApprovalPending(approval), decision, choice);
    },
  };
}
