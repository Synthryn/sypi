import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import {
  isConversationSearchQuery,
  parseConversationSearchHits,
  type ConversationSearchHit,
} from "../../../../packages/runtime/src/storage/conversation-search.ts";
import {
  openJournal,
  type ConversationScope,
} from "../../../../packages/runtime/src/storage/journal.ts";

const baseScope: ConversationScope = {
  identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
  clientId: "client",
  submissionId: "submission",
  profileId: "profile",
};

async function admit(journal: Awaited<ReturnType<typeof openJournal>>, scope: ConversationScope) {
  const transition = await journal.admit({
    scope: {
      identity: scope.identity,
      clientId: scope.clientId,
      submissionId: scope.submissionId,
    },
    payload: { text: "admitted" },
  });
  return transition.sequence;
}

// The twelve matching sessions and enough unrelated ones around them.
const SESSIONS = 40;

it("saved message search pages authoritative text across recorded identities", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-message-search-pages-"));
  const journal = await openJournal(join(directory, "journal.sqlite"));
  try {
    const query = "é%_😀";
    const admitted: { readonly scope: ConversationScope; readonly sequence: string }[] = [];
    for (let index = 0; index < SESSIONS; index++) {
      const scope: ConversationScope = {
        ...baseScope,
        identity: { ...baseScope.identity, sessionId: `session-${String(index).padStart(3, "0")}` },
        submissionId: `submission-${index}`,
        profileId: `profile-${index % 4}`,
      };
      admitted.push({ scope, sequence: await admit(journal, scope) });
    }

    const expected: ConversationSearchHit[] = [];
    for (const [index, entry] of admitted.entries()) {
      const text =
        index < 12
          ? `older saved text ${query} from session ${index}`
          : index === 12
            ? "uppercase decoy É%_😀"
            : `unrelated saved message ${index}`;
      const user = await journal.conversation.appendRecord({
        ...entry.scope,
        recordId: "user",
        kind: "user-message",
        content: { text },
      });
      if (index < 12) {
        expected.push({
          sessionId: entry.scope.identity.sessionId,
          submissionId: entry.scope.submissionId,
          profileId: entry.scope.profileId,
          admissionSequence: entry.sequence,
          messageSequence: user.sequence,
          kind: "user-message",
          excerpt: text,
          excerptTruncated: false,
        });
      }
      if (index === 5) {
        const assistantText = `assistant saved text ${query} for session ${index}`;
        const assistant = await journal.conversation.appendRecord({
          ...entry.scope,
          recordId: "assistant",
          kind: "assistant-message",
          content: { text: assistantText },
          provider: { providerId: "provider", accountBindingId: "account" },
        });
        expected.push({
          sessionId: entry.scope.identity.sessionId,
          submissionId: entry.scope.submissionId,
          profileId: entry.scope.profileId,
          admissionSequence: entry.sequence,
          messageSequence: assistant.sequence,
          kind: "assistant-message",
          excerpt: assistantText,
          excerptTruncated: false,
        });
      }
    }

    const otherClientScope: ConversationScope = {
      ...baseScope,
      clientId: "other-client",
      identity: { ...baseScope.identity, sessionId: "session-000" },
      submissionId: "other-client-submission",
    };
    await admit(journal, otherClientScope);
    await journal.conversation.appendRecord({
      ...otherClientScope,
      recordId: "other-client-user",
      kind: "user-message",
      content: { text: `not in this client ${query}` },
    });

    const collection = {
      runtimeId: baseScope.identity.runtimeId,
      historyId: baseScope.identity.historyId,
      clientId: baseScope.clientId,
    };
    const first = await journal.searchConversationMessages(collection, query);
    const ordered = expected.toReversed();
    expect(first.scope).toEqual(collection);
    expect(first.query).toBe(query);
    expect(first.cursor).toBeTypeOf("string");
    expect(first.hits).toEqual(ordered.slice(0, 8));
    expect(first.nextCursor).toBeTypeOf("string");

    const newestScope = admitted[SESSIONS - 1]?.scope;
    if (!newestScope) throw new Error("expected the final recorded session");
    await journal.conversation.appendRecord({
      ...newestScope,
      recordId: "after-cut",
      kind: "assistant-message",
      content: { text: `later append ${query}` },
      provider: { providerId: "provider", accountBindingId: "account" },
    });
    const nextCursor = first.nextCursor;
    if (!nextCursor) throw new Error("expected a search continuation");
    const second = await journal.searchConversationMessages(collection, query, nextCursor);
    expect(second.cursor).toBe(nextCursor);
    expect(second.hits).toEqual(ordered.slice(8));
    expect(second.nextCursor).toBeUndefined();
    expect(second.hits.some((hit) => hit.submissionId === `submission-${SESSIONS - 1}`)).toBe(
      false,
    );

    const otherClient = await journal.searchConversationMessages(
      { ...collection, clientId: otherClientScope.clientId },
      query,
    );
    expect(otherClient.hits.map((hit) => hit.submissionId)).toEqual([
      otherClientScope.submissionId,
    ]);
  } finally {
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 20_000);

it("saved message search cursors bind scope query purpose and reader", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-message-search-cursors-"));
  const path = join(directory, "journal.sqlite");
  let journal = await openJournal(path);
  try {
    const scope = baseScope;
    await admit(journal, scope);
    for (let index = 0; index < 10; index++) {
      await journal.conversation.appendRecord({
        ...scope,
        recordId: `message-${index}`,
        kind: index === 0 ? "user-message" : "assistant-message",
        content: { text: `needle ${index}` },
        ...(index === 0
          ? {}
          : { provider: { providerId: "provider", accountBindingId: "account" } }),
      });
    }
    const collection = {
      runtimeId: scope.identity.runtimeId,
      historyId: scope.identity.historyId,
      clientId: scope.clientId,
    };
    const first = await journal.searchConversationMessages(collection, "needle");
    const nextCursor = first.nextCursor;
    if (!nextCursor) throw new Error("expected a search continuation");

    await expect(
      journal.searchConversationMessages(collection, "different", nextCursor),
    ).rejects.toThrow("conversation message search cursor");
    await expect(
      journal.searchConversationMessages(
        { ...collection, clientId: "foreign-client" },
        "needle",
        nextCursor,
      ),
    ).rejects.toThrow("conversation message search cursor");
    const tampered = `${nextCursor[0] === "A" ? "B" : "A"}${nextCursor.slice(1)}`;
    await expect(
      journal.searchConversationMessages(collection, "needle", tampered),
    ).rejects.toThrow("conversation message search cursor");

    const textPage = await journal.pageConversationText(scope);
    if (!textPage) throw new Error("expected a saved text page");
    await expect(
      journal.searchConversationMessages(collection, "needle", textPage.cursor),
    ).rejects.toThrow("conversation message search cursor");
    await expect(journal.pageConversationText(scope, first.cursor)).rejects.toThrow(
      "conversation text cursor",
    );
    await journal.close();
    await expect(journal.searchConversationMessages(collection, "needle")).rejects.toThrow(
      "journal worker is not open",
    );

    journal = await openJournal(path);
    await expect(
      journal.searchConversationMessages(collection, "needle", nextCursor),
    ).rejects.toThrow("conversation message search cursor");
    expect((await journal.searchConversationMessages(collection, "needle")).hits).toHaveLength(8);
  } finally {
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("saved message search excludes nonmessage payloads and rejects malformed evidence", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-message-search-evidence-"));
  const path = join(directory, "journal.sqlite");
  const journal = await openJournal(path);
  const database = new DatabaseSync(path);
  try {
    const scope = baseScope;
    const query = " needle ";
    const admissionSequence = await admit(journal, scope);
    const user = await journal.conversation.appendRecord({
      ...scope,
      recordId: "user",
      kind: "user-message",
      content: { text: `user${query}exact` },
    });
    const assistantText = `assistant${query}exact`;
    const assistant = await journal.conversation.appendRecord({
      ...scope,
      recordId: "assistant",
      kind: "assistant-message",
      content: { text: assistantText },
      provider: {
        providerId: "private-provider-value",
        accountBindingId: "private-account-value",
        opaque: { history: `opaque${query}private-value` },
      },
    });
    const nulText = `before\0${query}\0after`;
    const nulMessage = await journal.conversation.appendRecord({
      ...scope,
      recordId: "nul-message",
      kind: "assistant-message",
      content: { text: nulText },
      provider: { providerId: "synthetic-provider", accountBindingId: "synthetic-account" },
    });
    const longPrefix = "p".repeat(250);
    const longSuffix = "s".repeat(250);
    const clippedMessage = await journal.conversation.appendRecord({
      ...scope,
      recordId: "clipped-message",
      kind: "assistant-message",
      content: { text: `${longPrefix}${query}${longSuffix}` },
      provider: { providerId: "synthetic-provider", accountBindingId: "synthetic-account" },
    });
    const journalScope = {
      identity: scope.identity,
      clientId: scope.clientId,
      submissionId: scope.submissionId,
    };
    await journal.recordIntent(journalScope, "tool", { operation: "private-tool" });
    await journal.recordResult(journalScope, "tool", "completed");
    await journal.conversation.appendRecord({
      ...scope,
      recordId: "tool-result",
      kind: "tool-result",
      effectId: "tool",
      content: { text: `tool${query}private-value` },
    });

    const collection = {
      runtimeId: scope.identity.runtimeId,
      historyId: scope.identity.historyId,
      clientId: scope.clientId,
    };
    const permitted = await journal.searchConversationMessages(collection, query);
    expect(permitted.hits).toEqual([
      {
        sessionId: scope.identity.sessionId,
        submissionId: scope.submissionId,
        profileId: scope.profileId,
        admissionSequence,
        messageSequence: clippedMessage.sequence,
        kind: "assistant-message",
        excerpt: `${"p".repeat(116)}${query}${"s".repeat(116)}`,
        excerptTruncated: true,
      },
      {
        sessionId: scope.identity.sessionId,
        submissionId: scope.submissionId,
        profileId: scope.profileId,
        admissionSequence,
        messageSequence: nulMessage.sequence,
        kind: "assistant-message",
        excerpt: nulText,
        excerptTruncated: false,
      },
      {
        sessionId: scope.identity.sessionId,
        submissionId: scope.submissionId,
        profileId: scope.profileId,
        admissionSequence,
        messageSequence: assistant.sequence,
        kind: "assistant-message",
        excerpt: assistantText,
        excerptTruncated: false,
      },
      {
        sessionId: scope.identity.sessionId,
        submissionId: scope.submissionId,
        profileId: scope.profileId,
        admissionSequence,
        messageSequence: user.sequence,
        kind: "user-message",
        excerpt: `user${query}exact`,
        excerptTruncated: false,
      },
    ]);
    expect(JSON.stringify(permitted.hits)).not.toContain("private-provider-value");
    expect(JSON.stringify(permitted.hits)).not.toContain("private-account-value");
    expect(JSON.stringify(permitted.hits)).not.toContain("opaque");
    expect(JSON.stringify(permitted.hits)).not.toContain("tool-result");
    const firstHit = permitted.hits[0];
    if (!firstHit) throw new Error("expected a permitted saved message hit");
    expect(parseConversationSearchHits([firstHit])).toEqual([firstHit]);
    expect(parseConversationSearchHits([{ ...firstHit, unexpected: true }])).toBeUndefined();

    expect(isConversationSearchQuery(query)).toBe(true);
    for (const invalid of ["", " \t", "a\0b", "a".repeat(257), "\uD800"]) {
      expect(isConversationSearchQuery(invalid)).toBe(false);
      await expect(journal.searchConversationMessages(collection, invalid)).rejects.toThrow(
        "conversation message search query is invalid",
      );
    }

    database.exec("PRAGMA foreign_keys = OFF");
    database
      .prepare("UPDATE conversation_records_v1 SET content_json = ? WHERE record_id = 'assistant'")
      .run('{"text":17,"private":"malformed-value"}');
    const eventsBefore = database.prepare("SELECT count(*) AS count FROM journal_events").get();
    let corruptTextError: unknown;
    try {
      await journal.searchConversationMessages(collection, query);
    } catch (error) {
      corruptTextError = error;
    }
    expect(corruptTextError).toBeInstanceOf(Error);
    expect((corruptTextError as Error).message).toBe(
      "saved conversation message search evidence is invalid",
    );
    expect((corruptTextError as Error).message).not.toContain("malformed-value");
    expect(
      database
        .prepare("SELECT content_json FROM conversation_records_v1 WHERE record_id = 'assistant'")
        .get(),
    ).toEqual({ content_json: '{"text":17,"private":"malformed-value"}' });
    expect(database.prepare("SELECT count(*) AS count FROM journal_events").get()).toEqual(
      eventsBefore,
    );

    database
      .prepare("UPDATE conversation_records_v1 SET content_json = ? WHERE record_id = 'assistant'")
      .run(JSON.stringify({ text: assistantText }));
    database
      .prepare("UPDATE conversation_records_v1 SET profile_id = ? WHERE record_id = 'assistant'")
      .run("wrong-profile");
    await expect(journal.searchConversationMessages(collection, query)).rejects.toThrow(
      "saved conversation message search evidence is invalid",
    );
    expect(
      database
        .prepare("SELECT profile_id FROM conversation_records_v1 WHERE record_id = 'assistant'")
        .get(),
    ).toEqual({ profile_id: "wrong-profile" });
  } finally {
    database.close();
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
