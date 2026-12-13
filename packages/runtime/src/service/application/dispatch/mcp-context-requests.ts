import type { ExecutionIdentity } from "../../../../../protocol/src/handshake-contract.ts";
import {
  executeMcpContextOperation,
  readMcpContextOriginal,
  mcpContextScope,
  type SelectedMcpContext,
} from "../../../mcp/context-operation.ts";
import {
  parseMcpContextRequest,
  parseMcpContextReference,
  type McpContextRequest,
  type McpContextReference,
} from "../../../../../protocol/src/mcp-context.ts";
import { createOriginalStore } from "../../../artifacts/originals.ts";
import { RuntimeSubmissionAdmission } from "../../../sessions/admission.ts";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { ControlObject } from "../../../../../protocol/src/session-contract.ts";
import {
  objectParamsWithOptional,
  identifier,
  rpcError,
  response,
  controlValue,
  objectParams,
  digest,
  notify,
} from "../rpc-frames.ts";
import { initialSession, appendEvent } from "../session-state.ts";
import type { RuntimeContext } from "../context.ts";
import { ownersOf } from "../folder-owners.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";

export async function handleMcpContextRequest(
  ctx: RuntimeContext,
  rpcRequest: DispatchRequest,
): Promise<DispatchResult> {
  const { call, connectionId, sendFrame } = rpcRequest;
  const {
    profileCatalog,
    mcpContextOperations,
    stateDirectory,
    grantService,
    pendingMcpApprovals,
    approvalRecords,
  } = ctx;
  const workspace = ctx.workspaceOf(connectionId);
  switch (call.method) {
    case "client.mcp.context.page": {
      const params = objectParamsWithOptional(call.params, ["profileId", "serverId"], ["cursor"]);
      if (
        !params ||
        !identifier(params["profileId"]) ||
        !identifier(params["serverId"]) ||
        (Object.hasOwn(params, "cursor") && typeof params["cursor"] !== "string")
      )
        return rpcError(call, -32602, "invalid MCP context page parameters");
      if (
        !workspace.identityIsCurrent() ||
        profileCatalog.loadProfile(params["profileId"])?.status !== "available"
      )
        return rpcError(call, -32004, "MCP context profile or workspace is unavailable");
      return response(
        call,
        controlValue(
          await (
            await ownersOf(ctx, workspace)
          ).mcp.pageContexts(
            params["profileId"],
            params["serverId"],
            typeof params["cursor"] === "string" ? params["cursor"] : undefined,
          ),
        ),
      );
    }
    case "client.mcp.context.cancel": {
      const params = objectParams(call.params, ["operationId", "profileId"]);
      if (!params) return rpcError(call, -32602, "invalid MCP context cancellation");
      let reference: McpContextReference;
      try {
        reference = parseMcpContextReference(controlValue(params));
      } catch {
        return rpcError(call, -32602, "invalid MCP context cancellation");
      }
      const owned = mcpContextOperations.get(reference.operationId);
      const requested =
        owned?.connectionId === connectionId && owned.profileId === reference.profileId;
      if (requested) owned.controller.abort(new Error("User cancelled MCP context operation"));
      return response(call, { requested });
    }
    case "client.mcp.context.original.get": {
      const params = objectParamsWithOptional(
        call.params,
        ["operationId", "profileId"],
        ["offset"],
      );
      if (
        !params ||
        (Object.hasOwn(params, "offset") &&
          (typeof params["offset"] !== "number" ||
            !Number.isSafeInteger(params["offset"]) ||
            params["offset"] < 0))
      )
        return rpcError(call, -32602, "invalid MCP context original range");
      let reference: McpContextReference;
      try {
        reference = parseMcpContextReference(
          controlValue({
            operationId: params["operationId"],
            profileId: params["profileId"],
          }),
        );
      } catch {
        return rpcError(call, -32602, "invalid MCP context original reference");
      }
      return response(
        call,
        controlValue(
          await readMcpContextOriginal({
            runtimeId: ctx.seed.identity.runtimeId,
            reference,
            offset: typeof params["offset"] === "number" ? params["offset"] : 0,
            directory: join(stateDirectory, "originals"),
            journal: ctx.journal,
            grants: (await ownersOf(ctx, workspace)).grants.enforcement,
          }),
        ),
      );
    }
    case "client.mcp.context.invoke": {
      if (call.params === undefined) return rpcError(call, -32602, "invalid MCP context request");
      let request: McpContextRequest;
      try {
        request = parseMcpContextRequest(call.params);
      } catch {
        return rpcError(call, -32602, "invalid MCP context request");
      }
      if (!workspace.identityIsCurrent())
        return rpcError(call, -32004, "runtime workspace identity changed");
      const loaded = profileCatalog.loadProfile(request.profileId);
      if (loaded?.status !== "available") return rpcError(call, -32004, "profile is unavailable");
      const reference = { operationId: request.operationId, profileId: request.profileId };
      if (mcpContextOperations.has(request.operationId) || mcpContextOperations.size >= 8)
        return response(call, {
          status: "unavailable",
          reference,
          reason: "context-operation-capacity",
        });
      let selected: SelectedMcpContext;
      const folder = await ownersOf(ctx, workspace);
      const mcpConnections = folder.mcp;
      try {
        selected = request.reference.startsWith("command:")
          ? await mcpConnections.selectPromptCommand(
              request.profileId,
              request.serverId,
              request.reference.slice(8),
            )
          : mcpConnections.selectContext(request.profileId, request.serverId, request.reference);
      } catch {
        return response(call, {
          status: "unavailable",
          reference,
          reason: "stale-source-refresh-required",
        });
      }
      const scope = mcpContextScope(ctx.seed.identity.runtimeId, reference);
      const controller = new AbortController();
      const abortSource = () =>
        controller.abort(new Error("MCP context source disconnected or changed"));
      selected.signal.addEventListener("abort", abortSource, { once: true });
      if (selected.signal.aborted) abortSource();
      mcpContextOperations.set(request.operationId, {
        connectionId,
        profileId: request.profileId,
        controller,
        scope,
      });
      try {
        if (controller.signal.aborted)
          return response(call, { status: "denied", reference, reason: "source-unavailable" });
        if (await ctx.journal.readSubmission(scope))
          return response(call, {
            status: "unknown",
            reference,
            reason: "prior-operation-read-stored-output",
          });
        const message: ControlObject = {
          text: `Retrieve configured MCP context from ${request.serverId}; no model request.`,
          context: { reference: request.reference, arguments: { ...request.arguments } },
        };
        const admission = await new RuntimeSubmissionAdmission({
          profiles: profileCatalog,
          journal: ctx.journal,
        }).admit({
          scope,
          profileId: request.profileId,
          message,
          selectionReferences: { [`mcp-context:${request.serverId}`]: request.reference },
        });
        if (admission.status !== "admitted")
          return response(call, {
            status: "unavailable",
            reference,
            reason: "control-admission-unavailable",
          });
        const execution: ExecutionIdentity = Object.freeze({
          profileId: request.profileId,
          runId: randomUUID(),
          generation: randomUUID(),
          configRevision: `sha256:${digest(JSON.stringify({ profile: admission.admission.profile, context: selected.entry.provenance }))}`,
        });
        const control = initialSession(
          stateDirectory,
          loaded.definition,
          false,
          scope.identity,
          execution,
        );
        const conversation = { ...scope, profileId: request.profileId };
        await ctx.journal.conversation.appendRecord({
          ...conversation,
          recordId: "context-request",
          kind: "user-message",
          content: message,
        });
        appendEvent(control, {
          kind: "submission.accepted",
          submissionId: scope.submissionId,
          clientId: scope.clientId,
          disposition: "started",
          execution,
        });
        const result = await executeMcpContextOperation({
          reference,
          scope,
          execution,
          selected,
          arguments: request.arguments,
          authority: await grantService.enforcement.capture(request.profileId),
          grants: folder.grants.enforcement,
          journal: ctx.journal,
          originals: createOriginalStore({
            directory: join(stateDirectory, "originals"),
            scope,
            journal: ctx.journal,
          }),
          signal: controller.signal,
          request: (target) =>
            new Promise<boolean>((resolveConsent) => {
              if (controller.signal.aborted) {
                resolveConsent(false);
                return;
              }
              let settled = false;
              const finish = (allowed: boolean) => {
                if (settled) return;
                settled = true;
                controller.signal.removeEventListener("abort", abort);
                pendingMcpApprovals.delete(target.approvalId);
                resolveConsent(allowed);
              };
              const abort = () => {
                approvalRecords.delete(target.approvalId);
                finish(false);
              };
              pendingMcpApprovals.set(target.approvalId, { target, folder });
              controller.signal.addEventListener("abort", abort, { once: true });
              approvalRecords.set(target.approvalId, {
                scope,
                session: control,
                execution,
                target: controlValue(target.target),
                settle: (decision) => finish(decision === "approved"),
              });
              appendEvent(control, {
                kind: "approval.waiting",
                approvalId: target.approvalId,
                submissionId: scope.submissionId,
                clientId: scope.clientId,
                execution,
              });
              try {
                notify(sendFrame, "runtime.mcp.context.approval.pending", target.target);
              } catch {
                abort();
              }
            }),
        });
        if (result.status !== "unknown")
          await ctx.journal.conversation.completeSubmission(conversation);
        return response(call, controlValue(result));
      } finally {
        selected.signal.removeEventListener("abort", abortSource);
        controller.abort(new Error("MCP context operation settled"));
        mcpContextOperations.delete(request.operationId);
      }
    }
    default:
      return UNHANDLED;
  }
}
