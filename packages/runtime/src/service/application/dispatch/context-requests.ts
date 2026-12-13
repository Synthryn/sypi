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
    const params = objectParamsWithOptional(
      call.params,
      ["sessionId"],
      ["instructions", "cancel", "method"],
    );
    const instructions = params?.["instructions"] ?? "";
    if (
      !params ||
      !identifier(params["sessionId"]) ||
      typeof instructions !== "string" ||
      Buffer.byteLength(instructions) > 4096 ||
      (params["cancel"] !== undefined && params["cancel"] !== true)
    )
      return rpcError(call, -32602, "invalid manual compaction request");
    if (params["method"] !== undefined && params["method"] !== "shake")
      return rpcError(call, -32602, 'invalid compaction method; the only valid value is "shake"');
    const profileId = openSessionProfile(ctx, params["sessionId"]);
    if (profileId === undefined) return rpcError(call, -32004, "session is not open");
    if (profileCatalog.loadProfile(profileId)?.status !== "available")
      return rpcError(call, -32602, "invalid manual compaction request");
    if (params["cancel"] === true)
      return response(call, { staged: contextControl.unstageManual(params["sessionId"]) });
    contextControl.stageManual(
      params["sessionId"],
      instructions.trim(),
      params["method"] === "shake" ? "shake" : undefined,
    );
    return response(call, { staged: true });
  }
  if (call.method === "client.context.prune.request") {
    const params = objectParamsWithOptional(
      call.params,
      ["sessionId", "mode"],
      ["count", "effectIds", "dryRun"],
    );
    const ids = params?.["effectIds"];
    const mode = params?.["mode"];
    const count = params?.["count"];
    const wholeCount = (min: number) =>
      typeof count === "number" && Number.isSafeInteger(count) && count >= min && count <= 10_000;
    const idList: string[] | undefined =
      Array.isArray(ids) && ids.length <= 128 && ids.every(identifier) ? ids : undefined;
    const valid =
      params !== undefined &&
      identifier(params["sessionId"]) &&
      (params["dryRun"] === undefined || typeof params["dryRun"] === "boolean") &&
      // Each mode takes exactly its own argument.
      ((mode === "keep-last" && wholeCount(0) && ids === undefined) ||
        (mode === "older-than" && wholeCount(1) && ids === undefined) ||
        (mode === "ids" && idList !== undefined && idList.length > 0 && count === undefined) ||
        (mode === "restore" && (ids === undefined || idList !== undefined) && count === undefined));
    if (!valid) return rpcError(call, -32602, "invalid Context prune request");
    const sessionId = String(params["sessionId"]);
    if (openSessionProfile(ctx, sessionId) === undefined)
      return rpcError(call, -32004, "session is not open");
    const dryRun = params["dryRun"] === true;
    const n = typeof count === "number" ? count : 0;
    const request =
      mode === "restore"
        ? idList === undefined
          ? { mode: "restore" as const }
          : { mode: "restore" as const, effectIds: idList }
        : mode === "keep-last"
          ? { mode: "keep-last" as const, count: n }
          : mode === "older-than"
            ? { mode: "older-than" as const, turns: n }
            : { mode: "ids" as const, effectIds: idList ?? [] };
    return response(call, await contextControl.prune(sessionId, request, dryRun));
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
