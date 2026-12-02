import { parseContextReadback } from "../context.ts";
import type { SideAnswer, SideUsage } from "../../../runtime/src/service/side-question.ts";
import { contextSettings } from "../../../runtime/src/profiles/context-settings.ts";
import { record, resultObject } from "./wire.ts";
import type { PeerContext } from "./peer-context.ts";
import type { RemoteProfilePeerWithTransfer } from "../remote-profile-peer.ts";

function parseSideAnswer(result: Record<string, unknown>): SideAnswer {
  const usage = parseSideUsage(result["usage"]);
  if (result["status"] === "answered" && typeof result["text"] === "string")
    return { status: "answered", text: result["text"], ...(usage ? { usage } : {}) };
  if (result["status"] === "cancelled") return { status: "cancelled" };
  if (result["status"] === "failed" && typeof result["reason"] === "string")
    return { status: "failed", reason: result["reason"], ...(usage ? { usage } : {}) };
  throw new Error("invalid side answer");
}

/** A side question's usage receipt; anything off-shape is dropped rather than shown wrong. */
function parseSideUsage(value: unknown): SideUsage | undefined {
  if (!record(value)) return undefined;
  const fields = value;
  const count = (field: string): number | null => {
    const item = fields[field];
    return typeof item === "number" && Number.isFinite(item) && item >= 0 ? item : null;
  };
  return {
    inputTokens: count("inputTokens"),
    outputTokens: count("outputTokens"),
    totalTokens: count("totalTokens"),
    costUsd: count("costUsd"),
  };
}
export function contextMethods(
  ctx: PeerContext,
): Pick<
  RemoteProfilePeerWithTransfer,
  | "setContextSource"
  | "setContextSettings"
  | "getContextState"
  | "decideContextConsent"
  | "requestCompaction"
  | "askSide"
  | "summarizeHandoff"
  | "linkHandoff"
  | "cancelSide"
> {
  const { call, cacheView } = ctx;
  return {
    async setContextSource(profileId, action, sourceProfileId) {
      if (
        !["follow", "freeze", "detach"].includes(action) ||
        (action === "follow" ? !sourceProfileId : sourceProfileId !== undefined)
      )
        throw new Error("invalid Context source action");
      const result = await call(`client.profile.context.${action}`, {
        profileId,
        ...(sourceProfileId === undefined ? {} : { sourceProfileId }),
      });
      const status = resultObject(resultObject(result)["result"])["status"];
      if (
        status !== "updated" &&
        status !== "frozen" &&
        status !== "detached" &&
        status !== "not-followed" &&
        status !== "not-attached"
      )
        throw new Error("Context source mutation was refused");
      return cacheView(result).resolved;
    },
    async setContextSettings(profileId, patch) {
      if (patch.updates !== undefined) contextSettings(patch.updates);
      return cacheView(await call("client.profile.context.settings.set", { profileId, ...patch }))
        .resolved;
    },
    async getContextState(profileId) {
      const result = resultObject(await call("client.context.state.get", { profileId }));
      const state = parseContextReadback(result["context"]);
      if (state !== null && state.profileId !== profileId)
        throw new Error("invalid Context profile");
      return state;
    },
    async decideContextConsent(target, choice) {
      if (!["once", "decline", "settings", "send-unchanged"].includes(choice))
        throw new Error("invalid Context decision");
      const result = resultObject(await call("client.context.consent.decide", { target, choice }));
      if (result["choice"] !== choice) throw new Error("invalid Context decision receipt");
    },
    async requestCompaction(profileId, request) {
      const result = resultObject(
        await call("client.context.compact.request", {
          profileId,
          ...(request.instructions === undefined ? {} : { instructions: request.instructions }),
          ...(request.cancel === true ? { cancel: true } : {}),
        }),
      );
      if (typeof result["staged"] !== "boolean") throw new Error("invalid compaction receipt");
      return result["staged"];
    },
    async askSide(profileId, askId, question) {
      return parseSideAnswer(
        resultObject(await call("client.side.ask", { profileId, askId, question })),
      );
    },
    async summarizeHandoff(profileId, askId, request) {
      return parseSideAnswer(
        resultObject(await call("client.handoff.summarize", { profileId, askId, ...request })),
      );
    },
    async linkHandoff(request) {
      const result = resultObject(await call("client.session.handoff.link", request));
      const sessionId = result["sessionId"];
      if (result["linked"] !== true || typeof sessionId !== "string")
        throw new Error("private runtime did not link the handoff");
      return { sessionId };
    },
    async cancelSide(askId) {
      const result = resultObject(await call("client.side.cancel", { askId }));
      return result["cancelled"] === true;
    },
  };
}
