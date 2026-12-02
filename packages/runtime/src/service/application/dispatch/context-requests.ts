import {
  objectParams,
  identifier,
  rpcError,
  response,
  objectParamsWithOptional,
} from "../rpc-frames.ts";
import { openSessionProfile } from "../session-home.ts";
import type { RuntimeContext } from "../context.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";

export async function handleContextRequest(
  ctx: RuntimeContext,
  rpcRequest: DispatchRequest,
): Promise<DispatchResult> {
  const { call } = rpcRequest;
  const { contextControl, profileCatalog } = ctx;

  if (call.method === "client.context.state.get") {
    const params = objectParams(call.params, ["sessionId"]);
    if (!params || !identifier(params["sessionId"]))
      return rpcError(call, -32602, "invalid Context session");
    const profileId = openSessionProfile(ctx, params["sessionId"]);
    if (profileId === undefined) return rpcError(call, -32004, "session is not open");
    return response(call, { context: contextControl.state(params["sessionId"]) });
  }
  if (call.method === "client.context.compact.request") {
    const params = objectParamsWithOptional(call.params, ["sessionId"], ["instructions", "cancel"]);
    const instructions = params?.["instructions"] ?? "";
    if (
      !params ||
      !identifier(params["sessionId"]) ||
      typeof instructions !== "string" ||
      Buffer.byteLength(instructions) > 4096 ||
      (params["cancel"] !== undefined && params["cancel"] !== true)
    )
      return rpcError(call, -32602, "invalid manual compaction request");
    const profileId = openSessionProfile(ctx, params["sessionId"]);
    if (profileId === undefined) return rpcError(call, -32004, "session is not open");
    if (profileCatalog.loadProfile(profileId)?.status !== "available")
      return rpcError(call, -32602, "invalid manual compaction request");
    if (params["cancel"] === true)
      return response(call, { staged: contextControl.unstageManual(params["sessionId"]) });
    contextControl.stageManual(params["sessionId"], instructions.trim());
    return response(call, { staged: true });
  }
  if (call.method === "client.context.consent.decide") {
    const params = objectParams(call.params, ["target", "choice"]);
    if (!params) return rpcError(call, -32602, "invalid Context decision");
    try {
      return response(call, {
        choice: contextControl.decide(params["target"], params["choice"]),
      });
    } catch {
      return rpcError(call, -32006, "Context decision is invalid, stale or not offered");
    }
  }
  return UNHANDLED;
}
