import {
  HOST_TOOLS_RESULT,
  HOST_TOOLS_SET,
  HOST_TOOLS_UPDATE,
} from "../../../../../protocol/src/host-tools-contract.ts";
import { TOOL_DEFINITIONS, isObject } from "../../../agent/file-turn.ts";
import { HostToolRefusal } from "../../../host-tools/registry.ts";
import type { RuntimeContext } from "../context.ts";
import {
  identifier,
  objectParams,
  objectParamsWithOptional,
  response,
  rpcError,
} from "../rpc-frames.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";

// The names the model's own tool table offers (read, edit, ..., todo, har, ask, wait, glob,
// workspace_search): derived from it, so a tool added there is reserved here.
const BUILT_IN_NAMES: ReadonlySet<string> = new Set(
  TOOL_DEFINITIONS.flatMap((tool) =>
    isObject(tool) && typeof tool["name"] === "string" ? [tool["name"]] : [],
  ),
);

/** `client.hosttools.*`: a connected program offers tools to the model and answers their calls. */
export function handleHostToolRequest(
  ctx: RuntimeContext,
  { call, connectionId }: DispatchRequest,
): DispatchResult {
  if (call.kind !== "request") return UNHANDLED;
  try {
    switch (call.method) {
      case HOST_TOOLS_SET: {
        const params = objectParams(call.params, ["tools"]);
        if (!params) return rpcError(call, -32602, "invalid host tools request");
        const credentials = ctx.providers
          .map((provider) => provider.selection.apiKey)
          .filter((key) => key !== "");
        const toolNames = ctx.hostTools.declare(
          connectionId,
          params["tools"],
          BUILT_IN_NAMES,
          credentials,
        );
        // The owner token: the bridge answers only prompts that carry it.
        return response(call, { toolNames, owner: connectionId });
      }
      case HOST_TOOLS_RESULT: {
        const params = objectParamsWithOptional(call.params, ["callId", "content"], ["isError"]);
        if (!params || !identifier(params["callId"]))
          return rpcError(call, -32602, "invalid host tool result");
        const isError = params["isError"];
        if (isError !== undefined && typeof isError !== "boolean")
          return rpcError(call, -32602, "invalid host tool result");
        const settled = ctx.hostTools.result(
          connectionId,
          params["callId"],
          params["content"],
          isError,
        );
        return response(call, { settled });
      }
      case HOST_TOOLS_UPDATE: {
        const params = objectParamsWithOptional(call.params, ["callId"], ["partial"]);
        if (!params || !identifier(params["callId"]))
          return rpcError(call, -32602, "invalid host tool update");
        return response(call, { live: ctx.hostTools.update(connectionId, params["callId"]) });
      }
      default:
        return UNHANDLED;
    }
  } catch (error) {
    if (error instanceof HostToolRefusal || error instanceof TypeError)
      return rpcError(call, -32602, error.message);
    throw error;
  }
}
