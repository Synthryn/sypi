import { parseContextReadback } from "../context.ts";
import type { SideAnswer, SideUsage } from "../../../runtime/src/service/side-question.ts";
import { contextSettings } from "../../../runtime/src/profiles/context-settings.ts";
import type { SkipReason } from "../../../runtime/src/context/prune.ts";
import { resultObject } from "./wire.ts";
import type { PeerContext } from "./peer-context.ts";
import type { RemoteProfilePeerWithTransfer } from "../remote-profile-peer.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";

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
  if (!isRecord(value)) return undefined;
  const count = (field: string): number | null => {
    const item = value[field];
    return typeof item === "number" && Number.isFinite(item) && item >= 0 ? item : null;
  };
  return {
    inputTokens: count("inputTokens"),
    outputTokens: count("outputTokens"),
    totalTokens: count("totalTokens"),
    costUsd: count("costUsd"),
  };
}
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
const num = (value: unknown): number => (typeof value === "number" ? value : 0);
const rows = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : []);
const skipReason = (value: unknown): SkipReason =>
  value === "unknown" || value === "already-dropped" || value === "too-small"
    ? value
    : "original-unavailable";
export function contextMethods(
  ctx: PeerContext,
): Pick<
  RemoteProfilePeerWithTransfer,
  | "setContextSource"
  | "setContextSettings"
  | "getContextState"
  | "decideContextConsent"
  | "requestCompaction"
  | "pruneContext"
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
    async getContextState(sessionId) {
      const result = resultObject(await call("client.context.state.get", { sessionId }));
      return parseContextReadback(result["context"]);
    },
    async decideContextConsent(target, choice) {
      if (!["once", "decline", "settings", "send-unchanged"].includes(choice))
        throw new Error("invalid Context decision");
      const result = resultObject(await call("client.context.consent.decide", { target, choice }));
      if (result["choice"] !== choice) throw new Error("invalid Context decision receipt");
    },
    async requestCompaction(sessionId, request) {
      const result = resultObject(
        await call("client.context.compact.request", {
          sessionId,
          ...(request.instructions === undefined ? {} : { instructions: request.instructions }),
          ...(request.cancel === true ? { cancel: true } : {}),
          ...(request.method === undefined ? {} : { method: request.method }),
        }),
      );
      if (typeof result["staged"] !== "boolean") throw new Error("invalid compaction receipt");
      return result["staged"];
    },
    async pruneContext(sessionId, request, options) {
      const result = resultObject(
        await call("client.context.prune.request", {
          sessionId,
          mode: request.mode,
          ...(request.mode === "keep-last" ? { count: request.count } : {}),
          ...(request.mode === "older-than" ? { count: request.turns } : {}),
          ...(request.mode !== "keep-last" && request.mode !== "older-than" && request.effectIds
            ? { effectIds: [...request.effectIds] }
            : {}),
          ...(options?.dryRun === true ? { dryRun: true } : {}),
        }),
      );
      if (request.mode === "restore") {
        if (!Array.isArray(result["restored"])) throw new Error("invalid prune receipt");
        return { mode: "restore", restored: strings(result["restored"]) };
      }
      if (!Array.isArray(result["dropped"]) || !Array.isArray(result["skipped"]))
        throw new Error("invalid prune receipt");
      return {
        mode: request.mode,
        dryRun: result["dryRun"] === true,
        dropped: rows(result["dropped"]).map((row) => ({
          effectId: String(row["effectId"]),
          operation: String(row["operation"]),
          originalBytes: num(row["originalBytes"]),
          age: num(row["age"]),
        })),
        skipped: rows(result["skipped"]).map((row) => ({
          effectId: String(row["effectId"]),
          reason: skipReason(row["reason"]),
        })),
        bytesBefore: num(result["bytesBefore"]),
        bytesAfter: num(result["bytesAfter"]),
        tokensSaved: num(result["tokensSaved"]),
        observed: result["observed"] === true,
      };
    },
    async askSide(sessionId, askId, question, context) {
      return parseSideAnswer(
        resultObject(
          await call("client.side.ask", {
            sessionId,
            askId,
            question,
            ...(context === undefined ? {} : { context }),
          }),
        ),
      );
    },
    async summarizeHandoff(sessionId, askId, request) {
      return parseSideAnswer(
        resultObject(await call("client.handoff.summarize", { sessionId, askId, ...request })),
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
