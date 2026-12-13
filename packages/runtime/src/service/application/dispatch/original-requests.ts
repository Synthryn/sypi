import { createOriginalStore } from "../../../artifacts/originals.ts";
import {
  originalRetentionSettings,
  setOriginalRetentionSettings,
  retentionDays,
} from "../../../artifacts/retention.ts";
import { readSubmissionContributors } from "../../../storage/contributor-receipts.ts";
import { readSubmissionUsage } from "../../../storage/usage-receipts.ts";
import {
  parseSavedSessionRequestPage,
  savedSessionRequests,
} from "../../../usage/saved-requests.ts";
import { join } from "node:path";
import {
  objectParams,
  rpcError,
  response,
  identifier,
  objectParamsWithOptional,
} from "../rpc-frames.ts";
import { sessionIdentity, classifyUsageRequest } from "../session-state.ts";
import { CLIENT_ID } from "../runtime-state.ts";
import { homeOfSession } from "../session-home.ts";
import type { RuntimeContext } from "../context.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";

export async function handleOriginalRequest(
  ctx: RuntimeContext,
  rpcRequest: DispatchRequest,
): Promise<DispatchResult> {
  const { call, connectionId } = rpcRequest;
  const { retentionSettingsPath, serializeQueue, readRetainedOriginal, stateDirectory, views } =
    ctx;
  switch (call.method) {
    case "client.originals.settings.get": {
      if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
      return response(call, originalRetentionSettings(retentionSettingsPath));
    }
    case "client.originals.settings.set": {
      const params = objectParams(call.params, ["expectedRevision", "retentionDays"]);
      if (
        !params ||
        !Number.isSafeInteger(params["expectedRevision"]) ||
        (params["expectedRevision"] as number) < 0
      )
        return rpcError(call, -32602, "invalid parameters");
      let days: number;
      try {
        days = retentionDays(params["retentionDays"]);
      } catch {
        return rpcError(call, -32602, "invalid retention days");
      }
      return serializeQueue(async () =>
        response(
          call,
          setOriginalRetentionSettings(
            retentionSettingsPath,
            params["expectedRevision"] as number,
            days,
          ),
        ),
      );
    }
    case "client.session.original.pin":
    case "client.session.original.lifetime.get": {
      const pin = call.method === "client.session.original.pin";
      const params = objectParams(
        call.params,
        pin ? ["submissionId", "effectId", "pinned"] : ["submissionId", "effectId"],
      );
      if (
        !params ||
        !identifier(params["submissionId"]) ||
        !identifier(params["effectId"]) ||
        (pin && typeof params["pinned"] !== "boolean")
      )
        return rpcError(call, -32602, "invalid parameters");
      const submissionId = params["submissionId"];
      const effectId = params["effectId"];
      return serializeQueue(async () => {
        // The pin must target the session whose original was authorized, even if the
        // user switches profiles while the lookup awaits.
        const owner = ctx.windowOf(connectionId).session;
        const original = await readRetainedOriginal(submissionId, effectId, connectionId);
        if (!original || ctx.windows.get(connectionId)?.session !== owner)
          return response(call, { status: "unavailable" });
        if (original.expired) return response(call, { status: "expired" });
        const submission = await ctx.journal.readUserSubmission(owner.identity, submissionId);
        const effect = submission?.effects.find((item) => item.effectId === effectId);
        if (!submission || !effect || ctx.windows.get(connectionId)?.session !== owner)
          return response(call, { status: "unavailable" });
        const store = createOriginalStore({
          directory: join(stateDirectory, "originals"),
          scope: submission.scope,
          journal: ctx.journal,
        });
        // Selection and live authority are rechecked after the store's final await.
        const stillCurrent = () =>
          ctx.windows.get(connectionId)?.session === owner && original.isCurrent();
        if (pin)
          return response(call, {
            status: await store.pin(effect, params["pinned"] as boolean, stillCurrent),
          });
        const lifetime = await store.lifetime(effect, stillCurrent);
        return response(
          call,
          lifetime ? { status: "available", pinned: lifetime.pinned } : { status: "unavailable" },
        );
      });
    }
    case "client.session.original.range.get": {
      const params = objectParams(call.params, ["submissionId", "effectId", "offset", "length"]);
      const offset = params?.["offset"];
      const length = params?.["length"];
      if (
        !params ||
        !identifier(params["submissionId"]) ||
        !identifier(params["effectId"]) ||
        typeof offset !== "number" ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        typeof length !== "number" ||
        !Number.isSafeInteger(length) ||
        length < 1 ||
        length > 8192 ||
        !Number.isSafeInteger(offset + length)
      )
        return rpcError(call, -32602, "invalid parameters");
      const unavailable = () => response(call, { status: "unavailable" });
      const original = await readRetainedOriginal(
        params["submissionId"],
        params["effectId"],
        connectionId,
      );
      if (
        !original ||
        ctx.windows.get(connectionId)?.session !== original.selected ||
        !original.isCurrent()
      )
        return unavailable();
      if (original?.expired)
        return response(call, {
          status: "expired",
          ...(original.captureStatus
            ? {
                captureStatus: original.captureStatus,
                storageLimitBytes: original.storageLimitBytes,
              }
            : {}),
        });
      if (offset > original.bytes.length) return unavailable();
      const end = Math.min(offset + length, original.bytes.length);
      const bytes = original.bytes.subarray(offset, end);
      if (ctx.windows.get(connectionId)?.session !== original.selected || !original.isCurrent())
        return unavailable();
      return response(call, {
        status: "available",
        format: "stored-json",
        encoding: "base64",
        offset,
        byteLength: bytes.length,
        totalBytes: original.bytes.length,
        ...(original.captureStatus
          ? {
              captureStatus: original.captureStatus,
              storageLimitBytes: original.storageLimitBytes,
            }
          : {}),
        partial: offset !== 0 || end < original.bytes.length,
        final: end === original.bytes.length,
        base64: bytes.toString("base64"),
        reference: original.reference,
        origin: original.origin,
      });
    }
    case "client.session.original.get": {
      const params = objectParams(call.params, ["submissionId", "effectId"]);
      if (!params || !identifier(params["submissionId"]) || !identifier(params["effectId"]))
        return rpcError(call, -32602, "invalid parameters");
      const unavailable = () => response(call, { status: "unavailable" });
      const original = await readRetainedOriginal(
        params["submissionId"],
        params["effectId"],
        connectionId,
      );
      if (
        !original ||
        ctx.windows.get(connectionId)?.session !== original.selected ||
        !original.isCurrent()
      )
        return unavailable();
      if (original.expired)
        return response(call, {
          status: "expired",
          ...(original.captureStatus
            ? {
                captureStatus: original.captureStatus,
                storageLimitBytes: original.storageLimitBytes,
              }
            : {}),
        });
      const { bytes } = original;
      let end = Math.min(bytes.length, 8192);
      while (end > 0 && end < bytes.length && (bytes.readUInt8(end) & 0xc0) === 0x80) end--;
      const text = bytes.subarray(0, end).toString("utf8");
      if (ctx.windows.get(connectionId)?.session !== original.selected || !original.isCurrent())
        return unavailable();
      return response(call, {
        status: "available",
        text,
        truncated: end < bytes.length,
        totalBytes: bytes.length,
        ...(original.captureStatus
          ? {
              captureStatus: original.captureStatus,
              storageLimitBytes: original.storageLimitBytes,
            }
          : {}),
        reference: original.reference,
        origin: original.origin,
      });
    }
    case "client.session.usage.requests.page": {
      const params = objectParamsWithOptional(call.params, ["sessionId"], ["cursor"]);
      const sessionId = params?.["sessionId"];
      const cursor = params?.["cursor"];
      if (
        !params ||
        !identifier(sessionId) ||
        (Object.hasOwn(params, "cursor") &&
          (typeof cursor !== "string" || !/^[\x21-\x7e]{1,16384}$/u.test(cursor)))
      )
        return rpcError(call, -32602, "invalid parameters");
      const identity = sessionIdentity(stateDirectory, sessionId);
      const profileId = await homeOfSession(ctx, sessionId);
      const clientId = null;
      try {
        const page = await ctx.journal.pageSubmissions(
          identity,
          clientId,
          typeof cursor === "string" ? cursor : undefined,
        );
        const catalog = savedSessionRequests(
          identity,
          profileId,
          clientId,
          {
            submissions: page.submissions.toReversed(),
            truncated: page.nextCursor !== undefined,
          },
          views.loadSessionView(identity),
        );
        const parsed = parseSavedSessionRequestPage({
          identity,
          profileId,
          requests: catalog.requests.toReversed(),
          cursor: page.cursor,
          nextCursor: page.nextCursor ?? null,
          metadataTiming: "current-records",
        });
        if (!parsed || (cursor !== undefined && parsed.cursor !== cursor))
          return rpcError(call, -32004, "saved request pages unavailable");
        return response(call, parsed);
      } catch {
        return rpcError(call, -32004, "saved request pages unavailable");
      }
    }
    case "client.session.usage.requests.list": {
      const params = objectParams(call.params, ["sessionId"]);
      if (!params || !identifier(params["sessionId"]))
        return rpcError(call, -32602, "invalid parameters");
      const identity = sessionIdentity(stateDirectory, params["sessionId"]);
      const profileId = await homeOfSession(ctx, params["sessionId"]);
      const discovery = await ctx.journal.discoverSubmissions(identity, null);
      return response(
        call,
        savedSessionRequests(identity, profileId, null, discovery, views.loadSessionView(identity)),
      );
    }
    case "client.session.usage.get": {
      const params = objectParams(call.params, ["sessionId", "submissionId"]);
      if (!params || !identifier(params["sessionId"]) || !identifier(params["submissionId"]))
        return rpcError(call, -32602, "invalid parameters");
      const profileId = await homeOfSession(ctx, params["sessionId"]);
      const scope = {
        identity: sessionIdentity(stateDirectory, params["sessionId"]),
        clientId: CLIENT_ID,
        submissionId: params["submissionId"],
      };
      const submission = await ctx.journal.readUserSubmission(scope.identity, scope.submissionId);
      return response(
        call,
        readSubmissionUsage({
          scope: submission?.scope ?? scope,
          profileId,
          submission,
          store: ctx.usageReceipts,
          classify: classifyUsageRequest,
        }),
      );
    }
    case "client.session.contributors.get": {
      const params = objectParams(call.params, ["sessionId", "submissionId"]);
      if (!params || !identifier(params["sessionId"]) || !identifier(params["submissionId"]))
        return rpcError(call, -32602, "invalid parameters");
      const profileId = await homeOfSession(ctx, params["sessionId"]);
      const scope = {
        identity: sessionIdentity(stateDirectory, params["sessionId"]),
        clientId: CLIENT_ID,
        submissionId: params["submissionId"],
      };
      const submission = await ctx.journal.readUserSubmission(scope.identity, scope.submissionId);
      return response(
        call,
        readSubmissionContributors({
          scope: submission?.scope ?? scope,
          profileId,
          submission,
          store: ctx.contributorReceipts,
          classify: classifyUsageRequest,
        }),
      );
    }
    default:
      return UNHANDLED;
  }
}
