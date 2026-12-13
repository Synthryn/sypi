import {
  SESSION_CATALOG_PAGE_SIZE,
  catalogRecord,
  catalogSequence,
  compareSessionCatalogRows,
  parseSessionCatalogRow,
  prepareSessionCatalogQuery,
  sessionTitleKey,
} from "../../../../protocol/src/session-catalog.ts";
import { readSessionCatalogCursor, signSessionCatalogCursor } from "../session-catalog.ts";
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  filterIdentifier,
  filterRecord,
  prepareSessionFilter,
  parseFilteredSessionRows,
  signSessionFilterCursor,
  readSessionFilterCursor,
} from "../session-filter-pages.ts";
import { parseConversationAdmissions } from "../conversation-admissions.ts";
import { conversationTextLimits, parseConversationTextParts } from "../conversation-text.ts";
import { isConversationSearchQuery } from "../conversation-search.ts";
import { prepareConversationScope } from "../conversation.ts";
import type { JournalCommand } from "./types.ts";
import {
  checkedConversationSearchCursor,
  checkedConversationSearchRead,
  checkedDiscoveryTarget,
  checkedJournalSubmissionPageCursor,
  checkedJournalSubmissionPageRead,
  checkedSessionDiscoveryScope,
  checkedSessionPageCursor,
  checkedSessionPageRead,
  createConversationSearchCursor,
  createJournalSubmissionPageCursor,
  createSessionPageCursor,
  exactKeys,
  invalidConversationAdmissionCursor,
  invalidConversationTextCursor,
  isRecord,
  validFaithfulIdentifier,
  validIdentifier,
  validSequence,
  validSequenceCut,
} from "./validators.ts";

import type { PrivateJournal } from "../journal.ts";

/** What the paging readers share with the open journal: the worker request pipe, the cursor MAC key, and the open-state gate. */
export interface JournalPagingContext {
  readonly request: <T>(command: JournalCommand) => Promise<T>;
  readonly cursorKey: Buffer;
  /** Throws the journal's failure unless the worker is open. */
  readonly assertOpen: () => void;
}

export function pagingMethods({
  request,
  cursorKey: sessionPageCursorKey,
  assertOpen,
}: JournalPagingContext): Pick<
  PrivateJournal,
  | "pageConversationAdmissions"
  | "pageConversationText"
  | "pageSessionCatalog"
  | "pageFilteredSessions"
  | "pageSessions"
  | "searchConversationMessages"
  | "pageSubmissions"
> {
  return {
    pageConversationAdmissions: async (identity, clientId, cursor) => {
      const target = checkedDiscoveryTarget(identity, clientId);
      const encoder = new TextEncoder();
      const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
      if (
        [
          target.identity.runtimeId,
          target.identity.historyId,
          target.identity.sessionId,
          target.clientId,
        ].some(
          (id) =>
            id !== null && (!validIdentifier(id) || decoder.decode(encoder.encode(id)) !== id),
        )
      )
        throw new TypeError("invalid conversation admission identity");
      const scopeKey = JSON.stringify([
        target.identity.runtimeId,
        target.identity.historyId,
        target.identity.sessionId,
        target.clientId,
      ]);
      const purpose = "conversation-admissions-page-v1";
      const invalid = invalidConversationAdmissionCursor;
      const sign = (sequenceCut: string, afterSequence: string | null) => {
        const payload = Buffer.from(
          JSON.stringify({ purpose, scopeKey, sequenceCut, afterSequence }),
        ).toString("base64url");
        return `${payload}.${createHmac("sha256", sessionPageCursorKey).update(payload).digest("base64url")}`;
      };
      let sequenceCut: string | null = null;
      let afterSequence: string | null = null;
      if (cursor !== undefined) {
        if (
          typeof cursor !== "string" ||
          cursor.length > 16384 ||
          !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/u.test(cursor)
        )
          throw invalid();
        const [payload, signature] = cursor.split(".");
        if (payload === undefined || signature === undefined) throw invalid();
        const actual = Buffer.from(signature, "base64url");
        const expected = createHmac("sha256", sessionPageCursorKey).update(payload).digest();
        if (
          actual.length !== expected.length ||
          actual.toString("base64url") !== signature ||
          !timingSafeEqual(actual, expected)
        )
          throw invalid();
        const bytes = Buffer.from(payload, "base64url");
        if (bytes.toString("base64url") !== payload) throw invalid();
        let state: unknown;
        try {
          state = JSON.parse(bytes.toString("utf8"));
        } catch {
          throw invalid();
        }
        if (
          !isRecord(state) ||
          !exactKeys(state, ["purpose", "scopeKey", "sequenceCut", "afterSequence"]) ||
          state["purpose"] !== purpose ||
          state["scopeKey"] !== scopeKey ||
          !validSequenceCut(state["sequenceCut"]) ||
          (state["afterSequence"] !== null &&
            (!validSequence(state["afterSequence"]) ||
              BigInt(state["afterSequence"]) > BigInt(state["sequenceCut"])))
        )
          throw invalid();
        sequenceCut = state["sequenceCut"];
        afterSequence = state["afterSequence"];
      }
      const value = await request<unknown>({
        type: "conversation-admissions-page",
        ...target,
        sequenceCut,
        afterSequence,
      });
      if (
        !isRecord(value) ||
        !exactKeys(value, [
          "identity",
          "clientId",
          "sequenceCut",
          "afterSequence",
          "admissions",
          "more",
        ]) ||
        !isRecord(value["identity"]) ||
        !exactKeys(value["identity"], ["runtimeId", "historyId", "sessionId"]) ||
        value["identity"]["runtimeId"] !== target.identity.runtimeId ||
        value["identity"]["historyId"] !== target.identity.historyId ||
        value["identity"]["sessionId"] !== target.identity.sessionId ||
        value["clientId"] !== target.clientId ||
        !validSequenceCut(value["sequenceCut"]) ||
        (sequenceCut !== null && value["sequenceCut"] !== sequenceCut) ||
        value["afterSequence"] !== afterSequence ||
        typeof value["more"] !== "boolean"
      )
        throw new Error("invalid conversation admission page");
      const admissions = parseConversationAdmissions(value["admissions"]);
      if (
        admissions === undefined ||
        (value["more"] && admissions.length !== 32) ||
        (afterSequence !== null && admissions.length === 0) ||
        admissions.some(
          (row) =>
            BigInt(row.admissionSequence) > BigInt(value["sequenceCut"] as string) ||
            (afterSequence !== null && BigInt(row.admissionSequence) >= BigInt(afterSequence)),
        )
      )
        throw new Error("nonprogressing conversation admission page");
      const current = sign(value["sequenceCut"], afterSequence);
      const last = admissions.at(-1);
      const nextCursor =
        value["more"] && last ? sign(value["sequenceCut"], last.admissionSequence) : undefined;
      if (nextCursor === current) throw new Error("nonprogressing conversation admission cursor");
      return Object.freeze({ admissions, cursor: current, nextCursor });
    },
    pageConversationText: async (unverifiedScope, cursor) => {
      const scope = prepareConversationScope(unverifiedScope);
      const purpose = "conversation-text-page-v1";
      const scopeKey = JSON.stringify([
        scope.identity.runtimeId,
        scope.identity.historyId,
        scope.identity.sessionId,
        scope.clientId,
        scope.submissionId,
        scope.profileId,
      ]);
      const sign = (sequenceCut: string, afterSequence: string, offset: number) => {
        const payload = Buffer.from(
          JSON.stringify({ purpose, scopeKey, sequenceCut, afterSequence, offset }),
        ).toString("base64url");
        return `${payload}.${createHmac("sha256", sessionPageCursorKey).update(payload).digest("base64url")}`;
      };
      let sequenceCut: string | null = null;
      let afterSequence = "0";
      let offset = 0;
      if (cursor !== undefined) {
        if (
          typeof cursor !== "string" ||
          cursor.length > conversationTextLimits.cursorCharacters ||
          !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/u.test(cursor)
        )
          throw invalidConversationTextCursor();
        const [payload, signature] = cursor.split(".");
        if (payload === undefined || signature === undefined) throw invalidConversationTextCursor();
        const expected = createHmac("sha256", sessionPageCursorKey).update(payload).digest();
        const actual = Buffer.from(signature, "base64url");
        if (
          actual.length !== expected.length ||
          actual.toString("base64url") !== signature ||
          !timingSafeEqual(actual, expected)
        )
          throw invalidConversationTextCursor();
        const bytes = Buffer.from(payload, "base64url");
        if (bytes.toString("base64url") !== payload) throw invalidConversationTextCursor();
        let state: unknown;
        try {
          state = JSON.parse(bytes.toString("utf8"));
        } catch {
          throw invalidConversationTextCursor();
        }
        if (
          !isRecord(state) ||
          !exactKeys(state, ["purpose", "scopeKey", "sequenceCut", "afterSequence", "offset"]) ||
          state["purpose"] !== purpose ||
          state["scopeKey"] !== scopeKey ||
          !validSequenceCut(state["sequenceCut"]) ||
          !validSequenceCut(state["afterSequence"]) ||
          BigInt(state["afterSequence"]) > BigInt(state["sequenceCut"]) ||
          typeof state["offset"] !== "number" ||
          !Number.isSafeInteger(state["offset"]) ||
          state["offset"] < 0 ||
          state["offset"] > 1_048_576 ||
          (state["afterSequence"] === "0" && state["offset"] !== 0)
        )
          throw invalidConversationTextCursor();
        sequenceCut = state["sequenceCut"];
        afterSequence = state["afterSequence"];
        offset = state["offset"];
      }
      const value = await request<unknown>({
        type: "conversation-text-page",
        scope,
        sequenceCut,
        afterSequence,
        offset,
      });
      if (value === undefined) return undefined;
      if (
        !isRecord(value) ||
        !exactKeys(value, [
          "scope",
          "sequenceCut",
          "afterSequence",
          "offset",
          "messages",
          "more",
        ]) ||
        JSON.stringify(value["scope"]) !== JSON.stringify(scope) ||
        !validSequenceCut(value["sequenceCut"]) ||
        (sequenceCut !== null && value["sequenceCut"] !== sequenceCut) ||
        value["afterSequence"] !== afterSequence ||
        value["offset"] !== offset ||
        typeof value["more"] !== "boolean"
      )
        throw new Error("invalid conversation text page");
      const messages = parseConversationTextParts(value["messages"]);
      if (messages === undefined) throw new Error("invalid conversation text parts");
      const first = messages[0];
      const last = messages.at(-1);
      if (
        (first &&
          (offset > 0
            ? first.sequence !== afterSequence || first.offset !== offset
            : BigInt(first.sequence) <= BigInt(afterSequence) || first.offset !== 0)) ||
        messages.some((part) => BigInt(part.sequence) > BigInt(value["sequenceCut"] as string)) ||
        (value["more"] && messages.length !== conversationTextLimits.partsPerPage) ||
        (!value["more"] && last && !last.final) ||
        (offset > 0 && !first)
      )
        throw new Error("nonprogressing conversation text page");
      const current = sign(value["sequenceCut"], afterSequence, offset);
      const nextCursor =
        value["more"] && last
          ? sign(
              value["sequenceCut"],
              last.sequence,
              last.final ? 0 : last.offset + Buffer.byteLength(last.text),
            )
          : undefined;
      if (nextCursor === current) throw new Error("nonprogressing conversation text cursor");
      return Object.freeze({ messages, cursor: current, nextCursor });
    },
    pageSessionCatalog: async (unverifiedScope, unverifiedQuery, cursor, folder = null) => {
      assertOpen();
      const scope = checkedSessionDiscoveryScope(unverifiedScope);
      const query = prepareSessionCatalogQuery(unverifiedQuery);
      const position =
        cursor === undefined
          ? null
          : readSessionCatalogCursor(cursor, scope, query, folder, sessionPageCursorKey);
      const value = await request<unknown>({
        type: "session-catalog-page",
        scope,
        query,
        position,
        folder,
      });
      assertOpen();
      if (
        !catalogRecord(value, ["sequenceCut", "revision", "sessions"]) ||
        !catalogSequence(value["sequenceCut"]) ||
        !catalogSequence(value["revision"]) ||
        !Array.isArray(value["sessions"]) ||
        value["sessions"].length > SESSION_CATALOG_PAGE_SIZE + 1 ||
        (position !== null &&
          (position.sequenceCut !== value["sequenceCut"] ||
            position.revision !== value["revision"]))
      )
        throw new Error("invalid session catalogue response");
      const rows = value["sessions"].map(parseSessionCatalogRow);
      const title = sessionTitleKey(query.title);
      const seen = new Set<string>();
      let previous: (typeof rows)[number] | undefined;
      for (const row of rows) {
        if (
          row.identity.runtimeId !== scope.runtimeId ||
          row.identity.historyId !== scope.historyId ||
          seen.has(row.identity.sessionId) ||
          BigInt(row.admissionSequence) > BigInt(value["sequenceCut"]) ||
          BigInt(row.metadata.revision) > BigInt(value["revision"]) ||
          (query.profileId !== null && row.profileId !== query.profileId) ||
          (query.recovery !== null && row.recovery !== query.recovery) ||
          (query.view !== "all" && row.metadata.archived !== (query.view === "archived")) ||
          (query.pinnedOnly && !row.metadata.pinned) ||
          !sessionTitleKey(row.metadata.title ?? row.identity.sessionId).includes(title) ||
          (previous !== undefined && compareSessionCatalogRows(query.order, previous, row) >= 0)
        )
          throw new Error("inconsistent session catalogue response");
        seen.add(row.identity.sessionId);
        previous = row;
      }
      const current = {
        sequenceCut: value["sequenceCut"],
        revision: value["revision"],
        after: position?.after ?? null,
      };
      const last = rows[SESSION_CATALOG_PAGE_SIZE - 1];
      const nextCursor =
        rows.length > SESSION_CATALOG_PAGE_SIZE && last
          ? signSessionCatalogCursor(
              scope,
              query,
              folder,
              {
                ...current,
                after: {
                  pinned: last.metadata.pinned,
                  sessionId: last.identity.sessionId,
                  key:
                    query.order === "title"
                      ? sessionTitleKey(last.metadata.title ?? last.identity.sessionId)
                      : last.admissionSequence,
                },
              },
              sessionPageCursorKey,
            )
          : null;
      return Object.freeze({
        schemaVersion: 1 as const,
        sessions: Object.freeze(rows.slice(0, SESSION_CATALOG_PAGE_SIZE)),
        sequenceCut: current.sequenceCut,
        revision: current.revision,
        cursor: signSessionCatalogCursor(scope, query, folder, current, sessionPageCursorKey),
        nextCursor,
        truncated: nextCursor !== null,
      });
    },
    pageFilteredSessions: async (unverifiedScope, unverifiedFilter, cursor) => {
      assertOpen();
      const scope = checkedSessionDiscoveryScope(unverifiedScope);
      if (Object.values(scope).some((id) => id !== null && !filterIdentifier(id)))
        throw new TypeError("invalid session filter scope");
      const filter = prepareSessionFilter(unverifiedFilter);
      const position =
        cursor === undefined
          ? null
          : readSessionFilterCursor(cursor, scope, filter, sessionPageCursorKey);
      const value = await request<unknown>({
        type: "session-filter-page",
        scope,
        filter,
        sequenceCut: position?.sequenceCut ?? null,
        afterSessionId: position?.afterSessionId ?? null,
      });
      assertOpen();
      if (
        !filterRecord(value, ["sequenceCut", "sessions"]) ||
        !validSequenceCut(value["sequenceCut"]) ||
        (position !== null && position.sequenceCut !== value["sequenceCut"])
      )
        throw new Error("invalid filtered session metadata");
      const rows = parseFilteredSessionRows(value["sessions"]);
      if (
        rows.some(
          (row) =>
            BigInt(row.admissionSequence) > BigInt(value["sequenceCut"] as string) ||
            (filter.profileId !== null && row.profileId !== filter.profileId) ||
            (filter.recovery !== null && row.recovery !== filter.recovery) ||
            (position !== null &&
              position.afterSessionId !== null &&
              Buffer.compare(Buffer.from(row.sessionId), Buffer.from(position.afterSessionId)) >=
                0),
        )
      )
        throw new Error("invalid filtered session metadata");
      const current = {
        sequenceCut: value["sequenceCut"],
        afterSessionId: position?.afterSessionId ?? null,
      };
      const last = rows[31];
      const nextCursor =
        rows.length > 32 && last
          ? signSessionFilterCursor(
              scope,
              filter,
              { sequenceCut: current.sequenceCut, afterSessionId: last.sessionId },
              sessionPageCursorKey,
            )
          : undefined;
      return Object.freeze({
        scope: Object.freeze(scope),
        filter,
        sessions: Object.freeze(rows.slice(0, 32)),
        cursor: signSessionFilterCursor(scope, filter, current, sessionPageCursorKey),
        ...(nextCursor === undefined ? {} : { nextCursor }),
      });
    },
    pageSessions: async (unverifiedScope, cursor) => {
      const scope = checkedSessionDiscoveryScope(unverifiedScope);
      let sequenceCut: string | null = null;
      let afterSessionId: string | null = null;
      if (cursor !== undefined) {
        const state = checkedSessionPageCursor(cursor, scope, sessionPageCursorKey);
        sequenceCut = state.sequenceCut;
        afterSessionId = state.afterSessionId;
      }
      const value = await request<unknown>({
        type: "discover-sessions-page",
        scope,
        sequenceCut,
        afterSessionId,
      });
      const page = checkedSessionPageRead(value, scope);
      const firstSessionId = page.sessions[0]?.sessionId;
      if (
        afterSessionId !== null &&
        firstSessionId !== undefined &&
        Buffer.compare(Buffer.from(afterSessionId), Buffer.from(firstSessionId)) >= 0
      ) {
        throw new Error("journal worker returned session page identities out of order");
      }
      let nextCursor: string | undefined;
      if (page.truncated) {
        if (page.afterSessionId === undefined) {
          throw new Error("journal worker returned an incomplete session continuation");
        }
        nextCursor = createSessionPageCursor(
          {
            scope,
            sequenceCut: page.sequenceCut,
            afterSessionId: page.afterSessionId,
          },
          sessionPageCursorKey,
        );
      }
      return Object.freeze({
        sessions: page.sessions,
        nextCursor,
        truncated: page.truncated,
      });
    },
    searchConversationMessages: async (unverifiedScope, query, cursor) => {
      assertOpen();
      const scope = checkedSessionDiscoveryScope(unverifiedScope);
      if (
        !validFaithfulIdentifier(scope.runtimeId) ||
        !validFaithfulIdentifier(scope.historyId) ||
        (scope.clientId !== null && !validFaithfulIdentifier(scope.clientId))
      )
        throw new TypeError("conversation message search scope is invalid");
      if (!isConversationSearchQuery(query))
        throw new TypeError("conversation message search query is invalid");
      const scopeKey = JSON.stringify([scope.runtimeId, scope.historyId, scope.clientId]);
      let sequenceCut: string | null = null;
      let afterSequence: string | null = null;
      if (cursor !== undefined) {
        const state = checkedConversationSearchCursor(
          cursor,
          scopeKey,
          query,
          sessionPageCursorKey,
        );
        sequenceCut = state.sequenceCut;
        afterSequence = state.afterSequence;
      }
      const value = await request<unknown>({
        type: "conversation-message-search-page",
        scope,
        query,
        sequenceCut,
        afterSequence,
      });
      assertOpen();
      const page = checkedConversationSearchRead(value, scope, query, sequenceCut, afterSequence);
      const currentCursor = createConversationSearchCursor(
        { scopeKey, query, sequenceCut: page.sequenceCut, afterSequence },
        sessionPageCursorKey,
      );
      const last = page.hits[7];
      const nextCursor =
        page.hits.length > 8 && last
          ? createConversationSearchCursor(
              {
                scopeKey,
                query,
                sequenceCut: page.sequenceCut,
                afterSequence: last.messageSequence,
              },
              sessionPageCursorKey,
            )
          : undefined;
      if (nextCursor === currentCursor)
        throw new Error("nonprogressing conversation message search cursor");
      const hits = Object.freeze(page.hits.slice(0, 8));
      return Object.freeze({
        scope: Object.freeze(scope),
        query,
        hits,
        cursor: currentCursor,
        ...(nextCursor === undefined ? {} : { nextCursor }),
      });
    },
    pageSubmissions: async (unverifiedIdentity, unverifiedClientId, cursor) => {
      const target = checkedDiscoveryTarget(unverifiedIdentity, unverifiedClientId);
      const scope = {
        runtimeId: target.identity.runtimeId,
        historyId: target.identity.historyId,
        sessionId: target.identity.sessionId,
        clientId: target.clientId,
      };
      if (Object.values(scope).some((id) => id !== null && !validFaithfulIdentifier(id))) {
        throw new TypeError("journal submission page identity is invalid");
      }
      let sequenceCut: string | null = null;
      let afterSequence: string | null = null;
      if (cursor !== undefined) {
        const state = checkedJournalSubmissionPageCursor(cursor, scope, sessionPageCursorKey);
        sequenceCut = state.sequenceCut;
        afterSequence = state.afterSequence;
      }
      const value = await request<unknown>({
        type: "journal-submission-page",
        ...target,
        sequenceCut,
        afterSequence,
      });
      assertOpen();
      const page = checkedJournalSubmissionPageRead(value, target, sequenceCut, afterSequence);
      const currentCursor = createJournalSubmissionPageCursor(
        { scope, sequenceCut: page.sequenceCut, afterSequence: page.afterSequence },
        sessionPageCursorKey,
      );
      const last = page.submissions.at(-1);
      const nextCursor =
        page.more && last
          ? createJournalSubmissionPageCursor(
              {
                scope,
                sequenceCut: page.sequenceCut,
                afterSequence: last.admissionSequence,
              },
              sessionPageCursorKey,
            )
          : undefined;
      if (nextCursor === currentCursor) {
        throw new Error("journal worker returned a nonprogressing submission cursor");
      }
      const submissions = page.submissions.map((row) => ({
        scope: {
          identity: { ...target.identity },
          clientId: row.clientId,
          submissionId: row.submissionId,
        },
        admissionSequence: row.admissionSequence,
        recovery: row.recovery,
      }));
      return Object.freeze({
        submissions: Object.freeze(submissions),
        cursor: currentCursor,
        nextCursor,
      });
    },
  };
}
