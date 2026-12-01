import {
  objectParams,
  identifier,
  rpcError,
  response,
  objectParamsWithOptional,
} from "../rpc-frames.ts";
import type { RuntimeContext } from "../context.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";

export async function handleContextRequest(
  ctx: RuntimeContext,
  rpcRequest: DispatchRequest,
): Promise<DispatchResult> {
  const { call } = rpcRequest;
  const { contextControl, profileCatalog } = ctx;

  if (call.method === "client.context.state.get") {
    const params = objectParams(call.params, ["profileId"]);
    if (!params || !identifier(params["profileId"]))
      return rpcError(call, -32602, "invalid Context profile");
    return response(call, { context: contextControl.state(params["profileId"]) });
  }
  if (call.method === "client.context.compact.request") {
    const params = objectParamsWithOptional(call.params, ["profileId"], ["instructions", "cancel"]);
    const instructions = params?.["instructions"] ?? "";
    if (
      !params ||
      !identifier(params["profileId"]) ||
      typeof instructions !== "string" ||
      Buffer.byteLength(instructions) > 4096 ||
      (params["cancel"] !== undefined && params["cancel"] !== true) ||
      profileCatalog.loadProfile(params["profileId"])?.status !== "available"
    )
      return rpcError(call, -32602, "invalid manual compaction request");
    if (params["cancel"] === true)
      return response(call, { staged: contextControl.unstageManual(params["profileId"]) });
    contextControl.stageManual(params["profileId"], instructions.trim());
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
