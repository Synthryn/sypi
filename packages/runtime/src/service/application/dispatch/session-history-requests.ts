import { historyIdentifier, historyMessageIdentifier } from "../../../sessions/history-page.ts";
import { parseRecordedAdmissionPage } from "../../../sessions/recorded-admissions.ts";
import {
  parseRecordedMessagePage,
  type RecordedMessagePage,
} from "../../../sessions/recorded-messages.ts";
import { parseRecordedMessageSearchPage } from "../../../sessions/recorded-message-search.ts";
import { parseRecordedSessionFilterPage } from "../../../sessions/recorded-session-filters.ts";
import {
  parseRecordedReplyPreview,
  type RecordedReplyPreview,
} from "../../../sessions/recorded-reply.ts";
import { isConversationSearchQuery } from "../../../storage/conversation-search.ts";
import { parseSessionFilter } from "../../../storage/session-filter-pages.ts";
import {
  objectParams,
  identifier,
  rpcError,
  response,
  objectParamsWithOptional,
} from "../rpc-frames.ts";
import { sameHistoryIdentity, sessionIdentity } from "../session-state.ts";
import { HISTORY_ID } from "../runtime-state.ts";
import { hiddenFrom, privateElsewhere } from "../private-work.ts";
import type { RuntimeContext } from "../context.ts";
import { withHistoryTools } from "../history-tools.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";

export async function handleSessionHistoryRequest(
  ctx: RuntimeContext,
  rpcRequest: DispatchRequest,
): Promise<DispatchResult> {
  const { call, connectionId } = rpcRequest;
  const { historyPages, stateDirectory, views } = ctx;
  switch (call.method) {
    case "client.session.admission.metadata.get": {
      const params = objectParams(call.params, ["submissionId"]);
      if (!params || !identifier(params["submissionId"]))
        return rpcError(call, -32602, "invalid admission identity");
      const selected = ctx.windowOf(connectionId).session;
      const profileId = selected.profile.id;
      const submission = await ctx.journal.readUserSubmission(
        selected.identity,
        params["submissionId"],
      );
      const metadata =
        submission &&
        (await ctx.journal.readAdmissionMetadata({
          ...submission.scope,
          profileId,
        }));
      if (ctx.windows.get(connectionId)?.session !== selected || !metadata)
        return response(call, { status: "unavailable" });
      return response(call, {
        status: "available",
        timing: "current-record",
        submissionId: params["submissionId"],
        ...metadata,
      });
    }
    case "client.session.history.page": {
      const params = objectParamsWithOptional(
        call.params,
        ["runtimeId", "historyId", "sessionId", "profileId", "limit"],
        ["cursor", "beforeMessageId"],
      );
      const limit = params?.["limit"];
      const cursor = params?.["cursor"];
      const beforeMessageId = params?.["beforeMessageId"];
      if (
        !params ||
        !["runtimeId", "historyId", "sessionId", "profileId"].every((key) =>
          historyIdentifier(params[key]),
        ) ||
        typeof limit !== "number" ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 8 ||
        (Object.hasOwn(params, "cursor") &&
          (typeof cursor !== "string" || !/^[a-zA-Z0-9-]{1,128}$/u.test(cursor))) ||
        (Object.hasOwn(params, "beforeMessageId") &&
          (cursor !== undefined || !historyMessageIdentifier(beforeMessageId)))
      )
        return rpcError(call, -32602, "invalid history selection");
      const { session: captured, generation } = ctx.windowOf(connectionId);
      if (
        params["profileId"] !== captured.profile.id ||
        !sameHistoryIdentity(captured.identity, {
          runtimeId: params["runtimeId"] as string,
          historyId: params["historyId"] as string,
          sessionId: params["sessionId"] as string,
        })
      )
        return rpcError(call, -32004, "older history unavailable");
      try {
        const page = await historyPages.read(
          ctx.journal,
          captured.identity,
          captured.profile.id,
          `${connectionId}:${generation}`,
          typeof cursor === "string" ? cursor : undefined,
          limit,
          typeof beforeMessageId === "string" ? beforeMessageId : undefined,
          (parts) => withHistoryTools(parts, captured.identity, captured.profile.id, ctx.turnRows),
        );
        // An internal caller has no window to leave; its read stands on the session it began on.
        if (
          ctx.isAttached(connectionId) &&
          ctx.windows.get(connectionId)?.generation !== generation
        )
          return rpcError(call, -32004, "older history unavailable");
        return response(call, page);
      } catch {
        return rpcError(call, -32004, "older history unavailable");
      }
    }
    case "client.session.recorded.admissions.page": {
      const params = objectParamsWithOptional(call.params, ["sessionId"], ["cursor"]);
      const cursor = params?.["cursor"];
      const sessionId = params?.["sessionId"];
      if (
        !params ||
        !identifier(sessionId) ||
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          new TextEncoder().encode(sessionId),
        ) !== sessionId ||
        (Object.hasOwn(params, "cursor") &&
          (typeof cursor !== "string" || !/^[\x21-\x7e]{1,16384}$/u.test(cursor)))
      )
        return rpcError(call, -32602, "invalid parameters");
      const { runtimeId } = sessionIdentity(
        stateDirectory,
        ctx.windowOf(connectionId).session.profile.id,
      );
      const identity = { runtimeId, historyId: HISTORY_ID, sessionId };
      try {
        const page = await ctx.journal.pageConversationAdmissions(
          identity,
          null,
          typeof cursor === "string" ? cursor : undefined,
        );
        const parsed = parseRecordedAdmissionPage({
          identity,
          admissions: page.admissions,
          cursor: page.cursor,
          nextCursor: page.nextCursor ?? null,
          metadataTiming: "current-records",
        });
        if (!parsed || (cursor !== undefined && parsed.cursor !== cursor))
          return rpcError(call, -32004, "recorded admissions unavailable");
        return response(call, parsed);
      } catch {
        return rpcError(call, -32004, "recorded admissions unavailable");
      }
    }
    case "client.session.recorded.messages.page": {
      const params = objectParamsWithOptional(
        call.params,
        ["sessionId"],
        ["submissionId", "cursor"],
      );
      const submissionId = params?.["submissionId"];
      const cursor = params?.["cursor"];
      if (
        !params ||
        !identifier(params["sessionId"]) ||
        (Object.hasOwn(params, "submissionId") && !identifier(submissionId)) ||
        (Object.hasOwn(params, "cursor") &&
          (typeof cursor !== "string" ||
            !/^[\x21-\x7e]{1,16384}$/u.test(cursor) ||
            !identifier(submissionId)))
      )
        return rpcError(call, -32602, "invalid parameters");
      const { runtimeId } = sessionIdentity(
        stateDirectory,
        ctx.windowOf(connectionId).session.profile.id,
      );
      const identity = { runtimeId, historyId: HISTORY_ID, sessionId: params["sessionId"] };
      const unavailable: RecordedMessagePage = {
        identity,
        status: "unavailable",
        submissionId: null,
        profileId: null,
        admissionSequence: null,
        messages: [],
        cursor: null,
        nextCursor: null,
      };
      try {
        const latest =
          submissionId === undefined
            ? (await ctx.journal.discoverSubmissions(identity, null)).submissions.at(-1)
            : undefined;
        const selected =
          typeof submissionId === "string" ? submissionId : latest?.scope.submissionId;
        if (!selected) return response(call, unavailable);
        const admission = await ctx.journal.readUserSubmission(identity, selected);
        if (
          !admission ||
          (latest && latest.admissionSequence !== admission.admissionSequence) ||
          admission.scope.submissionId !== selected ||
          !sameHistoryIdentity(admission.scope.identity, identity)
        )
          return response(call, unavailable);
        const scope = admission.scope;
        const view = views.readSessionView(identity, scope.clientId, selected);
        if (
          !view ||
          view.sequence !== admission.admissionSequence ||
          view.clientId !== scope.clientId ||
          view.submissionId !== selected ||
          !sameHistoryIdentity(view.identity, identity)
        )
          return response(call, unavailable);
        const page = await ctx.journal.pageConversationText(
          { ...scope, profileId: view.profileId },
          typeof cursor === "string" ? cursor : undefined,
        );
        if (!page) return response(call, unavailable);
        const parsed = parseRecordedMessagePage({
          identity,
          status: "available",
          submissionId: selected,
          profileId: view.profileId,
          admissionSequence: admission.admissionSequence,
          messages: page.messages,
          cursor: page.cursor,
          nextCursor: page.nextCursor ?? null,
        });
        if (!parsed || (cursor !== undefined && parsed.cursor !== cursor))
          return response(call, unavailable);
        return response(call, parsed);
      } catch {
        // Retained evidence cannot authorize replay or a fallback to another admission.
        return response(call, unavailable);
      }
    }
    case "client.session.recorded.turns": {
      const params = objectParams(call.params, ["sessionId"]);
      if (!params || !identifier(params["sessionId"]))
        return rpcError(call, -32602, "invalid parameters");
      const { runtimeId } = sessionIdentity(
        stateDirectory,
        ctx.windowOf(connectionId).session.profile.id,
      );
      const identity = { runtimeId, historyId: HISTORY_ID, sessionId: params["sessionId"] };
      try {
        return response(call, { identity, turns: await ctx.recordedTurns(identity) });
      } catch {
        return rpcError(call, -32004, "recorded turns unavailable");
      }
    }
    case "client.session.recorded.messages.search": {
      const params = objectParamsWithOptional(call.params, ["query"], ["cursor"]);
      const query = params?.["query"];
      const cursor = params?.["cursor"];
      if (
        !params ||
        !isConversationSearchQuery(query) ||
        (Object.hasOwn(params, "cursor") &&
          (typeof cursor !== "string" || !/^[\x21-\x7e]{1,16384}$/u.test(cursor)))
      )
        return rpcError(call, -32602, "invalid parameters");
      const selectedCursor = typeof cursor === "string" ? cursor : undefined;
      const selected = ctx.windowOf(connectionId).session;
      const { runtimeId } = sessionIdentity(stateDirectory, selected.profile.id);
      const scope = { runtimeId, historyId: HISTORY_ID, clientId: null };
      try {
        const page = await ctx.journal.searchConversationMessages(scope, query, selectedCursor, [
          ...(await privateElsewhere(ctx, connectionId)),
        ]);
        if (
          page.scope.runtimeId !== scope.runtimeId ||
          page.scope.historyId !== scope.historyId ||
          page.scope.clientId !== scope.clientId ||
          page.query !== query ||
          (selectedCursor !== undefined && page.cursor !== selectedCursor)
        )
          return rpcError(call, -32004, "recorded message search unavailable");
        const parsed = parseRecordedMessageSearchPage({
          scope: { runtimeId, historyId: HISTORY_ID },
          query: page.query,
          hits: page.hits.map((hit) => ({
            identity: { runtimeId, historyId: HISTORY_ID, sessionId: hit.sessionId },
            submissionId: hit.submissionId,
            profileId: hit.profileId,
            admissionSequence: hit.admissionSequence,
            messageSequence: hit.messageSequence,
            kind: hit.kind,
            excerpt: hit.excerpt,
            excerptTruncated: hit.excerptTruncated,
          })),
          cursor: page.cursor,
          nextCursor: page.nextCursor ?? null,
        });
        if (!parsed) return rpcError(call, -32004, "recorded message search unavailable");
        return response(call, parsed);
      } catch {
        return rpcError(call, -32004, "recorded message search unavailable");
      }
    }
    case "client.session.recorded.filtered.page": {
      const params = objectParamsWithOptional(call.params, ["filter"], ["cursor"]);
      const filter = parseSessionFilter(params?.["filter"]);
      const cursor = params?.["cursor"];
      if (
        !params ||
        !filter ||
        (Object.hasOwn(params, "cursor") &&
          (typeof cursor !== "string" || !/^[\x21-\x7e]{1,16384}$/u.test(cursor)))
      )
        return rpcError(call, -32602, "invalid parameters");
      const selected = ctx.windowOf(connectionId).session;
      const { runtimeId } = sessionIdentity(stateDirectory, selected.profile.id);
      const scope = { runtimeId, historyId: HISTORY_ID, clientId: null };
      const selectedCursor = typeof cursor === "string" ? cursor : undefined;
      try {
        const page = await ctx.journal.pageFilteredSessions(scope, filter, selectedCursor);
        if (
          page.scope.runtimeId !== scope.runtimeId ||
          page.scope.historyId !== scope.historyId ||
          page.scope.clientId !== scope.clientId ||
          page.filter.profileId !== filter.profileId ||
          page.filter.recovery !== filter.recovery ||
          (selectedCursor !== undefined && page.cursor !== selectedCursor)
        )
          return rpcError(call, -32004, "recorded session filters unavailable");
        const parsed = parseRecordedSessionFilterPage({
          scope: { runtimeId, historyId: HISTORY_ID },
          filter: page.filter,
          sessions: page.sessions
            .filter(({ sessionId }) => !hiddenFrom(ctx, connectionId, sessionId))
            .map((row) => ({
              identity: { runtimeId, historyId: HISTORY_ID, sessionId: row.sessionId },
              submissionId: row.submissionId,
              admissionSequence: row.admissionSequence,
              profileId: row.profileId,
              recovery: row.recovery,
            })),
          cursor: page.cursor,
          nextCursor: page.nextCursor ?? null,
          metadataTiming: "current-records",
        });
        if (!parsed) return rpcError(call, -32004, "recorded session filters unavailable");
        return response(call, parsed);
      } catch {
        return rpcError(call, -32004, "recorded session filters unavailable");
      }
    }
    case "client.session.recorded.preview": {
      const params = objectParams(call.params, ["sessionId"]);
      if (!params || !identifier(params["sessionId"]))
        return rpcError(call, -32602, "invalid parameters");
      const { runtimeId } = sessionIdentity(
        stateDirectory,
        ctx.windowOf(connectionId).session.profile.id,
      );
      const identity = { runtimeId, historyId: HISTORY_ID, sessionId: params["sessionId"] };
      let preview: RecordedReplyPreview = {
        identity,
        status: "unavailable",
        submissionId: null,
        profileId: null,
        admissionSequence: null,
        text: null,
        truncated: false,
      };
      try {
        // Discovery returns the bounded newest set in ascending admission order.
        const latest = (await ctx.journal.discoverSubmissions(identity, null)).submissions.at(-1);
        if (latest) {
          const scope = latest.scope;
          const admission = await ctx.journal.readSubmission(scope);
          if (
            admission &&
            admission.admissionSequence === latest.admissionSequence &&
            admission.scope.clientId === scope.clientId &&
            admission.scope.submissionId === scope.submissionId &&
            admission.scope.identity.runtimeId === identity.runtimeId &&
            admission.scope.identity.historyId === identity.historyId &&
            admission.scope.identity.sessionId === identity.sessionId
          ) {
            preview = {
              ...preview,
              submissionId: scope.submissionId,
              admissionSequence: admission.admissionSequence,
            };
            const view = views.readSessionView(identity, scope.clientId, scope.submissionId);
            if (view && view.sequence === admission.admissionSequence) {
              preview = { ...preview, profileId: view.profileId };
              const canonical = await ctx.journal.conversation.readLatestAssistantText({
                ...scope,
                profileId: view.profileId,
              });
              if (canonical) {
                let text = "";
                let bytes = 0;
                for (const character of canonical) {
                  const size = new TextEncoder().encode(character).length;
                  if (bytes + size > 4096) break;
                  text += character;
                  bytes += size;
                }
                const available = parseRecordedReplyPreview({
                  ...preview,
                  status: "available",
                  text,
                  truncated: text.length < canonical.length,
                });
                if (available) preview = available;
              }
            }
          }
        }
      } catch {
        // Missing or invalid retained evidence is not permission to replay or use older text.
      }
      return response(call, preview);
    }
    case "client.session.recorded.summaries.page": {
      const params = objectParamsWithOptional(call.params, [], ["cursor"]);
      const cursor = params?.["cursor"];
      if (
        !params ||
        (Object.hasOwn(params, "cursor") &&
          (typeof cursor !== "string" || cursor.length === 0 || cursor.length > 16_384))
      )
        return rpcError(call, -32602, "invalid parameters");
      const { runtimeId } = sessionIdentity(
        stateDirectory,
        ctx.windowOf(connectionId).session.profile.id,
      );
      const page = await ctx.journal.pageSessions(
        { runtimeId, historyId: HISTORY_ID, clientId: null },
        typeof cursor === "string" ? cursor : undefined,
      );
      const summaries = [];
      for (const identity of page.sessions) {
        if (hiddenFrom(ctx, connectionId, identity.sessionId)) continue;
        const summary = await ctx.journal.readLatestAdmission(identity, null);
        if (!summary) throw new Error("recorded summary admission unavailable");
        summaries.push(summary);
      }
      return response(call, {
        summaries,
        nextCursor: page.nextCursor ?? null,
        truncated: page.truncated,
        metadataTiming: "current-records",
      });
    }
    default:
      return UNHANDLED;
  }
}
