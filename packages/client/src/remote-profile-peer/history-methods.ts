import {
  parseRecordedTurnPage,
  type RecordedTurnPage,
} from "../../../runtime/src/sessions/recorded-turns.ts";
import {
  historyIdentifier,
  historyMessageIdentifier,
  parseSessionHistoryPage,
  type SessionHistoryPage,
} from "../../../runtime/src/sessions/history-page.ts";
import {
  catalogIdentifier,
  catalogSequence,
  compareSessionCatalogRows,
  parseSessionCatalogPage,
  parseSessionMetadata,
  parseContextBlocks,
  parseContextDropResult,
  parseSessionDeleteResult,
  type ContextBlock,
  type ContextDropResult,
  type SessionDeleteResult,
  type SessionMetadata,
  parseSessionMetadataResult,
  prepareSessionCatalogQuery,
  prepareSessionMetadataValues,
  sessionTitleKey,
  type SessionCatalogPage,
  type SessionMetadataResult,
} from "../../../protocol/src/session-catalog.ts";
import {
  parseRecordedAdmissionPage,
  type RecordedAdmissionPage,
} from "../../../runtime/src/sessions/recorded-admissions.ts";
import {
  parseRecordedMessagePage,
  type RecordedMessagePage,
} from "../../../runtime/src/sessions/recorded-messages.ts";
import {
  parseRecordedMessageSearchPage,
  type RecordedMessageSearchPage,
} from "../../../runtime/src/sessions/recorded-message-search.ts";
import {
  parseRecordedSessionFilterPage,
  type RecordedSessionFilterPage,
} from "../../../runtime/src/sessions/recorded-session-filters.ts";
import { isConversationSearchQuery } from "../../../runtime/src/storage/conversation-search.ts";
import { parseSessionFilter } from "../../../runtime/src/storage/session-filter-pages.ts";
import {
  parseRecordedReplyPreview,
  type RecordedReplyPreview,
} from "../../../runtime/src/sessions/recorded-reply.ts";
import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { wireParams, resultObject } from "./wire.ts";
import { stopIdentifier } from "./queue-wire.ts";
import type {
  RemoteRecordedSummaryPage,
  RemoteRecordedSessionPage,
  RemoteProfilePeerWithTransfer,
} from "../remote-profile-peer.ts";
import type { PeerContext } from "./peer-context.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";

export function historyMethods(
  ctx: PeerContext,
): Pick<
  RemoteProfilePeerWithTransfer,
  | "getAdmissionMetadata"
  | "pageSessionHistory"
  | "pageRecordedAdmissions"
  | "pageRecordedMessages"
  | "pageRecordedTurns"
  | "searchRecordedMessages"
  | "pageFilteredRecordedSessions"
  | "previewRecordedReply"
  | "pageRecordedSummaries"
  | "pageSessionCatalog"
  | "getSessionMetadata"
  | "updateSessionMetadata"
  | "deleteSession"
  | "countLeftPrivateSessions"
  | "getContextBlocks"
  | "dropContext"
  | "pageRecordedSessions"
> {
  const { call } = ctx;
  return {
    async getAdmissionMetadata(submissionId): Promise<ControlObject> {
      if (
        typeof submissionId !== "string" ||
        !submissionId ||
        submissionId.length > 256 ||
        submissionId.includes("\0")
      )
        throw new TypeError("invalid admission identity");
      const selected = ctx.selectedProfileId;
      const generation = ctx.selectionGeneration;
      const value = wireParams(
        await call("client.session.admission.metadata.get", { submissionId }),
      );
      if (value["status"] === "unavailable" && Object.keys(value).length === 1) return value;
      const sequence = value["admissionSequence"];
      const completion = value["completion"];
      const profileId = value["profileId"];
      if (
        value["status"] !== "available" ||
        value["timing"] !== "current-record" ||
        value["submissionId"] !== submissionId ||
        typeof sequence !== "string" ||
        sequence.length > 128 ||
        !/^[1-9][0-9]*$/.test(sequence) ||
        (completion !== "completed" &&
          completion !== "incomplete" &&
          completion !== "unavailable") ||
        Object.keys(value).length !== (completion === "unavailable" ? 5 : 6) ||
        (completion === "unavailable"
          ? Object.hasOwn(value, "profileId")
          : typeof profileId !== "string" ||
            !profileId ||
            profileId.length > 256 ||
            profileId.includes("\0") ||
            selected === undefined ||
            profileId !== selected) ||
        selected === undefined ||
        ctx.selectedProfileId !== selected ||
        ctx.selectionGeneration !== generation
      )
        throw new Error("private runtime returned invalid admission metadata");
      return value;
    },
    async pageSessionHistory(
      identity,
      profileId,
      cursor,
      limit = 8,
      beforeMessageId,
    ): Promise<SessionHistoryPage> {
      if (
        !identity ||
        ![identity.runtimeId, identity.historyId, identity.sessionId, profileId].every(
          historyIdentifier,
        ) ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 8 ||
        (cursor !== undefined && !/^[a-zA-Z0-9-]{1,128}$/u.test(cursor)) ||
        (beforeMessageId !== undefined &&
          (cursor !== undefined || !historyMessageIdentifier(beforeMessageId)))
      )
        throw new TypeError("invalid history selection");
      const requested = { ...identity };
      const generation = ctx.selectionGeneration;
      const selected = ctx.selectedProfileId;
      if (selected !== undefined && profileId !== selected)
        throw new Error("older history unavailable");
      let value: unknown;
      try {
        value = await call("client.session.history.page", {
          ...requested,
          profileId,
          limit,
          ...(cursor === undefined ? {} : { cursor }),
          ...(beforeMessageId === undefined ? {} : { beforeMessageId }),
        });
      } catch {
        throw new Error("older history unavailable");
      }
      const page = parseSessionHistoryPage(value);
      if (
        !page ||
        page.profileId !== profileId ||
        page.identity.runtimeId !== requested.runtimeId ||
        page.identity.historyId !== requested.historyId ||
        page.identity.sessionId !== requested.sessionId ||
        page.entries.length > limit ||
        (cursor !== undefined && page.cursor !== cursor) ||
        generation !== ctx.selectionGeneration ||
        selected !== ctx.selectedProfileId
      )
        throw new Error("older history unavailable");
      return page;
    },
    async pageRecordedAdmissions(identity, cursor): Promise<RecordedAdmissionPage> {
      const requested = identity && {
        runtimeId: identity.runtimeId,
        historyId: identity.historyId,
        sessionId: identity.sessionId,
      };
      if (
        !parseRecordedAdmissionPage({
          identity: requested,
          admissions: [],
          cursor: cursor ?? "initial",
          nextCursor: null,
          metadataTiming: "current-records",
        })
      )
        throw new TypeError("invalid recorded admission selection");
      let value: unknown;
      try {
        value = await call("client.session.recorded.admissions.page", {
          sessionId: requested.sessionId,
          ...(cursor === undefined ? {} : { cursor }),
        });
      } catch {
        throw new Error("recorded admissions unavailable");
      }
      const page = parseRecordedAdmissionPage(value);
      if (
        !page ||
        page.identity.runtimeId !== requested.runtimeId ||
        page.identity.historyId !== requested.historyId ||
        page.identity.sessionId !== requested.sessionId ||
        (cursor !== undefined && page.cursor !== cursor)
      )
        throw new Error("private runtime returned invalid recorded admissions");
      return page;
    },
    async pageRecordedTurns(identity): Promise<RecordedTurnPage> {
      if (!identity || !stopIdentifier(identity.sessionId))
        throw new TypeError("invalid recorded session identity");
      let value: unknown;
      try {
        value = await call("client.session.recorded.turns", { sessionId: identity.sessionId });
      } catch {
        throw new Error("recorded turns unavailable");
      }
      const page = parseRecordedTurnPage(value);
      if (
        !page ||
        page.identity.runtimeId !== identity.runtimeId ||
        page.identity.historyId !== identity.historyId ||
        page.identity.sessionId !== identity.sessionId
      )
        throw new Error("private runtime returned invalid recorded turns");
      return page;
    },
    async pageRecordedMessages(identity, selection): Promise<RecordedMessagePage> {
      if (
        !identity ||
        !stopIdentifier(identity.runtimeId) ||
        !stopIdentifier(identity.historyId) ||
        !stopIdentifier(identity.sessionId) ||
        (selection !== undefined &&
          (!stopIdentifier(selection.submissionId) ||
            (selection.cursor !== undefined &&
              (typeof selection.cursor !== "string" ||
                !/^[\x21-\x7e]{1,16384}$/u.test(selection.cursor)))))
      )
        throw new TypeError("invalid recorded message selection");
      const requested = {
        runtimeId: identity.runtimeId,
        historyId: identity.historyId,
        sessionId: identity.sessionId,
      };
      const submissionId = selection?.submissionId;
      const cursor = selection?.cursor;
      let value: unknown;
      try {
        value = await call("client.session.recorded.messages.page", {
          sessionId: requested.sessionId,
          ...(submissionId === undefined ? {} : { submissionId }),
          ...(cursor === undefined ? {} : { cursor }),
        });
      } catch {
        throw new Error("recorded messages unavailable");
      }
      const page = parseRecordedMessagePage(value);
      if (
        !page ||
        page.identity.runtimeId !== requested.runtimeId ||
        page.identity.historyId !== requested.historyId ||
        page.identity.sessionId !== requested.sessionId ||
        (page.status === "available" &&
          ((submissionId !== undefined && page.submissionId !== submissionId) ||
            (cursor !== undefined && page.cursor !== cursor)))
      )
        throw new Error("private runtime returned invalid recorded messages");
      return page;
    },
    async searchRecordedMessages(query, cursor): Promise<RecordedMessageSearchPage> {
      if (
        !isConversationSearchQuery(query) ||
        (cursor !== undefined &&
          (typeof cursor !== "string" || !/^[\x21-\x7e]{1,16384}$/u.test(cursor)))
      )
        throw new TypeError("invalid recorded message search selection");
      const requested = { query, ...(cursor === undefined ? {} : { cursor }) };
      let value: unknown;
      try {
        value = await call("client.session.recorded.messages.search", requested);
      } catch {
        throw new Error("recorded message search unavailable");
      }
      const page = parseRecordedMessageSearchPage(value);
      if (
        !page ||
        page.query !== requested.query ||
        (cursor !== undefined && page.cursor !== cursor)
      )
        throw new Error("private runtime returned invalid recorded message search");
      return page;
    },
    async pageFilteredRecordedSessions(filter, cursor): Promise<RecordedSessionFilterPage> {
      const parsedFilter = parseSessionFilter(filter);
      const scope = ctx.recordedSessionFilterScope;
      if (
        !parsedFilter ||
        !scope ||
        (cursor !== undefined &&
          (typeof cursor !== "string" || !/^[\x21-\x7e]{1,16384}$/u.test(cursor)))
      )
        throw new TypeError("invalid recorded session filter selection");
      const requestedFilter = {
        profileId: parsedFilter.profileId,
        recovery: parsedFilter.recovery,
      };
      let value: unknown;
      try {
        value = await call("client.session.recorded.filtered.page", {
          filter: requestedFilter,
          ...(cursor === undefined ? {} : { cursor }),
        });
      } catch {
        throw new Error("recorded session filters unavailable");
      }
      const page = parseRecordedSessionFilterPage(value);
      if (
        !page ||
        page.scope.runtimeId !== scope.runtimeId ||
        page.scope.historyId !== scope.historyId ||
        page.filter.profileId !== requestedFilter.profileId ||
        page.filter.recovery !== requestedFilter.recovery ||
        (cursor !== undefined && page.cursor !== cursor)
      )
        throw new Error("private runtime returned invalid recorded session filters");
      return page;
    },
    async previewRecordedReply(identity): Promise<RecordedReplyPreview> {
      if (
        !identity ||
        !stopIdentifier(identity.runtimeId) ||
        !stopIdentifier(identity.historyId) ||
        !stopIdentifier(identity.sessionId)
      )
        throw new TypeError("invalid recorded session identity");
      const requested = { ...identity };
      let value: unknown;
      try {
        value = await call("client.session.recorded.preview", { sessionId: requested.sessionId });
      } catch {
        throw new Error("recorded reply preview unavailable");
      }
      const preview = parseRecordedReplyPreview(value);
      if (
        !preview ||
        preview.identity.runtimeId !== requested.runtimeId ||
        preview.identity.historyId !== requested.historyId ||
        preview.identity.sessionId !== requested.sessionId
      )
        throw new Error("private runtime returned invalid recorded reply preview");
      return preview;
    },
    async pageRecordedSummaries(cursor): Promise<RemoteRecordedSummaryPage> {
      const value = resultObject(
        await call(
          "client.session.recorded.summaries.page",
          cursor === undefined ? {} : { cursor },
        ),
      );
      const rows = value["summaries"];
      const nextCursor = value["nextCursor"];
      const truncated = value["truncated"];
      if (
        Object.keys(value).length !== 4 ||
        value["metadataTiming"] !== "current-records" ||
        !Array.isArray(rows) ||
        rows.length > 64 ||
        typeof truncated !== "boolean" ||
        (nextCursor !== null &&
          (typeof nextCursor !== "string" ||
            nextCursor.length === 0 ||
            nextCursor.length > 16_384)) ||
        truncated !== (nextCursor !== null) ||
        (truncated && rows.length !== 64)
      )
        throw new Error("private runtime returned invalid recorded summary page");
      const summaries: RemoteRecordedSummaryPage["summaries"][number][] = [];
      for (const row of rows) {
        if (
          !isRecord(row) ||
          Object.keys(row).length !== 4 ||
          !isRecord(row["identity"]) ||
          Object.keys(row["identity"]).length !== 3 ||
          !stopIdentifier(row["identity"]["runtimeId"]) ||
          !stopIdentifier(row["identity"]["historyId"]) ||
          !stopIdentifier(row["identity"]["sessionId"]) ||
          !stopIdentifier(row["submissionId"]) ||
          typeof row["admissionSequence"] !== "string" ||
          !/^[1-9]\d{0,127}$/u.test(row["admissionSequence"]) ||
          (row["completion"] !== "completed" &&
            row["completion"] !== "incomplete" &&
            row["completion"] !== "unavailable")
        )
          throw new Error("private runtime returned invalid recorded summary");
        const identity = {
          runtimeId: row["identity"]["runtimeId"],
          historyId: row["identity"]["historyId"],
          sessionId: row["identity"]["sessionId"],
        };
        const first = summaries[0]?.identity;
        if (
          (first &&
            (first.runtimeId !== identity.runtimeId || first.historyId !== identity.historyId)) ||
          summaries.some((previous) => previous.identity.sessionId === identity.sessionId)
        )
          throw new Error("private runtime returned inconsistent recorded summaries");
        summaries.push({
          identity,
          submissionId: row["submissionId"],
          admissionSequence: row["admissionSequence"],
          completion: row["completion"],
        });
      }
      return { summaries, nextCursor, truncated, metadataTiming: "current-records" };
    },
    async pageSessionCatalog(unverifiedQuery, cursor): Promise<SessionCatalogPage> {
      const query = prepareSessionCatalogQuery(unverifiedQuery);
      if (
        cursor !== undefined &&
        (typeof cursor !== "string" || cursor.length === 0 || cursor.length > 16384)
      )
        throw new TypeError("invalid session catalogue cursor");
      const page = parseSessionCatalogPage(
        resultObject(
          await call("client.session.catalog.page", {
            query: { ...query },
            ...(cursor === undefined ? {} : { cursor }),
          }),
        ),
      );
      const title = sessionTitleKey(query.title);
      let previous: (typeof page.sessions)[number] | undefined;
      for (const row of page.sessions) {
        if (
          (query.profileId !== null && row.profileId !== query.profileId) ||
          (query.recovery !== null && row.recovery !== query.recovery) ||
          (query.view !== "all" && row.metadata.archived !== (query.view === "archived")) ||
          (query.pinnedOnly && !row.metadata.pinned) ||
          !sessionTitleKey(row.metadata.title ?? row.identity.sessionId).includes(title) ||
          (previous !== undefined && compareSessionCatalogRows(query.order, previous, row) >= 0)
        )
          throw new Error("private runtime returned inconsistent session catalogue");
        previous = row;
      }
      return page;
    },
    async getSessionMetadata(sessionId): Promise<SessionMetadata | null> {
      if (!catalogIdentifier(sessionId)) throw new TypeError("invalid session metadata target");
      const value = resultObject(await call("client.session.metadata.get", { sessionId }));
      if (Object.keys(value).length !== 1 || !Object.hasOwn(value, "metadata"))
        throw new Error("private runtime returned invalid session metadata readback");
      return value["metadata"] === null ? null : parseSessionMetadata(value["metadata"]);
    },
    async updateSessionMetadata(
      sessionId,
      expectedRevision,
      unverifiedValues,
    ): Promise<SessionMetadataResult> {
      if (!catalogIdentifier(sessionId) || !catalogSequence(expectedRevision))
        throw new TypeError("invalid session metadata target");
      const values = prepareSessionMetadataValues(unverifiedValues);
      return parseSessionMetadataResult(
        resultObject(
          await call("client.session.metadata.update", {
            sessionId,
            expectedRevision,
            values: { ...values },
          }),
        ),
      );
    },
    async deleteSession(sessionId): Promise<SessionDeleteResult> {
      if (!catalogIdentifier(sessionId)) throw new TypeError("invalid session delete target");
      return parseSessionDeleteResult(
        resultObject(await call("client.session.delete", { sessionId })),
      );
    },
    async countLeftPrivateSessions(): Promise<number> {
      const { count } = resultObject(await call("client.window.private.left", {}));
      if (typeof count !== "number" || !Number.isSafeInteger(count))
        throw new Error("private runtime returned an invalid count of private sessions");
      return count;
    },
    async getContextBlocks(): Promise<readonly ContextBlock[]> {
      return parseContextBlocks(resultObject(await call("client.session.context.blocks", {})));
    },
    async dropContext(turnId): Promise<ContextDropResult> {
      if (turnId !== undefined && !catalogIdentifier(turnId))
        throw new TypeError("invalid context drop target");
      return parseContextDropResult(
        resultObject(
          await call("client.session.context.drop", turnId === undefined ? {} : { turnId }),
        ),
      );
    },
    async pageRecordedSessions(cursor): Promise<RemoteRecordedSessionPage> {
      const value = resultObject(
        await call("client.session.recorded.page", cursor === undefined ? {} : { cursor }),
      );
      const sessions = value["sessions"];
      const nextCursor = value["nextCursor"];
      const truncated = value["truncated"];
      if (
        Object.keys(value).length !== 3 ||
        !Object.hasOwn(value, "sessions") ||
        !Object.hasOwn(value, "nextCursor") ||
        !Object.hasOwn(value, "truncated") ||
        !Array.isArray(sessions) ||
        sessions.length > 64 ||
        typeof truncated !== "boolean" ||
        (nextCursor !== null &&
          (typeof nextCursor !== "string" ||
            nextCursor.length === 0 ||
            nextCursor.length > 16_384)) ||
        truncated !== (nextCursor !== null) ||
        (truncated && sessions.length !== 64)
      )
        throw new Error("private runtime returned invalid recorded session page");
      const identities: EventHistoryIdentity[] = [];
      for (const item of sessions) {
        if (
          !isRecord(item) ||
          Object.keys(item).length !== 3 ||
          !stopIdentifier(item["runtimeId"]) ||
          !stopIdentifier(item["historyId"]) ||
          !stopIdentifier(item["sessionId"])
        )
          throw new Error("private runtime returned invalid recorded session identity");
        const identity = {
          runtimeId: item["runtimeId"],
          historyId: item["historyId"],
          sessionId: item["sessionId"],
        };
        const first = identities[0];
        if (
          (first &&
            (first.runtimeId !== identity.runtimeId || first.historyId !== identity.historyId)) ||
          identities.some((previous) => previous.sessionId === identity.sessionId)
        )
          throw new Error("private runtime returned inconsistent recorded session identities");
        identities.push(identity);
      }
      return { sessions: identities, nextCursor, truncated };
    },
  };
}
