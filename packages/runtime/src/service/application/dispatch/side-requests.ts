import { isModelRole } from "../../../profiles/model-roles.ts";
import { askRoleChain } from "../role-fallback.ts";
import { askSide } from "../../side-question.ts";
import {
  objectParams,
  objectParamsWithOptional,
  identifier,
  rpcError,
  response,
} from "../rpc-frames.ts";
import { selectionFor } from "../provider-binding.ts";
import { openSessionProfile } from "../session-home.ts";
import type { RuntimeContext } from "../context.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";

/** Largest conversation text a handoff summary request carries, and the most it may answer with. */
const MAX_HANDOFF_BYTES = 262_144;
const HANDOFF_OUTPUT_TOKENS = 4096;
export async function handleSideRequest(
  ctx: RuntimeContext,
  rpcRequest: DispatchRequest,
): Promise<DispatchResult> {
  const { call, connectionId } = rpcRequest;
  const { sideAsks, profileCatalog } = ctx;

  if (call.method === "client.side.ask" || call.method === "client.handoff.summarize") {
    // A handoff summary is a side request with the caller's own instructions and a larger body.
    const handoff = call.method === "client.handoff.summarize";
    const params = handoff
      ? objectParams(call.params, ["sessionId", "askId", "instructions", "material", "role"])
      : objectParamsWithOptional(call.params, ["sessionId", "askId", "question"], ["context"]);
    const question = params?.[handoff ? "material" : "question"];
    const instructions = params?.["instructions"];
    if (
      !params ||
      !identifier(params["sessionId"]) ||
      !identifier(params["askId"]) ||
      typeof question !== "string" ||
      question.trim() === "" ||
      Buffer.byteLength(question) > (handoff ? MAX_HANDOFF_BYTES : 16_384) ||
      (!handoff &&
        params["context"] !== undefined &&
        (typeof params["context"] !== "string" ||
          Buffer.byteLength(params["context"]) > MAX_HANDOFF_BYTES)) ||
      (handoff &&
        (typeof instructions !== "string" ||
          instructions.trim() === "" ||
          Buffer.byteLength(instructions) > 16_384 ||
          !identifier(params["role"]))) ||
      sideAsks.has(params["askId"])
    )
      return rpcError(call, -32602, handoff ? "invalid handoff request" : "invalid side question");
    const profileId = openSessionProfile(ctx, params["sessionId"]);
    if (profileId === undefined) return rpcError(call, -32004, "session is not open");
    const admission = profileCatalog.admit(connectionId, profileId);
    if (admission.status !== "admitted")
      return response(call, { status: "failed", reason: "no model is selected" });
    const controller = new AbortController();
    sideAsks.set(params["askId"], controller);
    try {
      const answer = await askRoleChain(
        ctx,
        admission.snapshot.profile,
        // A handoff names its role; any other value ("default") means the profile's own model.
        handoff ? (isModelRole(params["role"]) ? params["role"] : undefined) : "fast",
        async (selected) => {
          const peer = selectionFor(selected);
          if (!peer) return { status: "failed", reason: "no model is selected" };
          if (
            selected.kind === "xai-responses" ||
            selected.kind === "meta-responses" ||
            selected.kind === "azure-responses" ||
            peer.provider === "acp"
          )
            return {
              status: "failed",
              reason: handoff
                ? "handoff summaries are not available for this provider"
                : "side questions are not available for this provider",
            };
          const { provider: family, selection, ...rest } = peer;
          return askSide({
            provider: family,
            selection,
            question,
            ...(handoff
              ? { system: instructions as string, outputTokens: HANDOFF_OUTPUT_TOKENS }
              : typeof params["context"] === "string" && params["context"].trim() !== ""
                ? { context: params["context"] }
                : {}),
            fetcher: selected.fetcher,
            signal: controller.signal,
            ...("maxOutputTokens" in rest ? { maxOutputTokens: rest.maxOutputTokens } : {}),
            ...(family === "chat-completions"
              ? { chat: rest as NonNullable<Parameters<typeof askSide>[0]["chat"]> }
              : {}),
          });
        },
        params["sessionId"],
      );
      return response(call, answer);
    } finally {
      sideAsks.delete(params["askId"]);
    }
  }
  if (call.method === "client.side.cancel") {
    const params = objectParams(call.params, ["askId"]);
    if (!params || !identifier(params["askId"]))
      return rpcError(call, -32602, "invalid side question");
    const pending = sideAsks.get(params["askId"]);
    pending?.abort();
    return response(call, { cancelled: pending !== undefined });
  }
  return UNHANDLED;
}
