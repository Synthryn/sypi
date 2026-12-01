import { isModelRole } from "../../../profiles/model-roles.ts";
import { askSide } from "../../side-question.ts";
import type { ControlValue } from "../../../../../protocol/src/session-contract.ts";
import { objectParams, identifier, rpcError, response } from "../rpc-frames.ts";
import { selectionFor } from "../session-state.ts";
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
  const { sideAsks, profileCatalog, providerForRole } = ctx;

  if (call.method === "client.side.ask" || call.method === "client.handoff.summarize") {
    // A handoff summary is a side request with the caller's own instructions and a larger body.
    const handoff = call.method === "client.handoff.summarize";
    const params = handoff
      ? objectParams(call.params, ["profileId", "askId", "instructions", "material", "role"])
      : objectParams(call.params, ["profileId", "askId", "question"]);
    const question = params?.[handoff ? "material" : "question"];
    const instructions = params?.["instructions"];
    if (
      !params ||
      !identifier(params["profileId"]) ||
      !identifier(params["askId"]) ||
      typeof question !== "string" ||
      question.trim() === "" ||
      Buffer.byteLength(question) > (handoff ? MAX_HANDOFF_BYTES : 16_384) ||
      (handoff &&
        (typeof instructions !== "string" ||
          instructions.trim() === "" ||
          Buffer.byteLength(instructions) > 16_384 ||
          !identifier(params["role"]))) ||
      sideAsks.has(params["askId"])
    )
      return rpcError(call, -32602, handoff ? "invalid handoff request" : "invalid side question");
    const admission = profileCatalog.admit(connectionId, params["profileId"]);
    const selected =
      admission.status === "admitted"
        ? providerForRole(
            admission.snapshot.profile,
            // A handoff names its role; any other value ("default") means the profile's own model.
            handoff ? (isModelRole(params["role"]) ? params["role"] : undefined) : "fast",
          )
        : undefined;
    const peer = selectionFor(selected);
    if (!selected || !peer)
      return response(call, { status: "failed", reason: "no model is selected" });
    if (
      selected.kind === "xai-responses" ||
      selected.kind === "meta-responses" ||
      selected.kind === "azure-responses"
    )
      return response(call, {
        status: "failed",
        reason: handoff
          ? "handoff summaries are not available for this provider"
          : "side questions are not available for this provider",
      });
    const { provider: family, selection, ...rest } = peer;
    const controller = new AbortController();
    sideAsks.set(params["askId"], controller);
    try {
      const answer = await askSide({
        provider: family,
        selection,
        question,
        ...(handoff ? { system: instructions as string, outputTokens: HANDOFF_OUTPUT_TOKENS } : {}),
        fetcher: selected.fetcher,
        signal: controller.signal,
        ...("maxOutputTokens" in rest ? { maxOutputTokens: rest.maxOutputTokens } : {}),
        ...(family === "chat-completions"
          ? { chat: rest as NonNullable<Parameters<typeof askSide>[0]["chat"]> }
          : {}),
      });
      return response(call, answer as unknown as ControlValue);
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
