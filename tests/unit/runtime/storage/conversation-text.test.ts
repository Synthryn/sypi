import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import {
  openJournal,
  type ConversationScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import {
  parseConversationTextParts,
  type ConversationTextPart,
} from "../../../../packages/runtime/src/storage/conversation-text.ts";

const scope: ConversationScope = {
  identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
  clientId: "client",
  submissionId: "submission",
  profileId: "profile",
};

async function record(
  journal: Awaited<ReturnType<typeof openJournal>>,
  target: ConversationScope,
  text: string,
  id = "user",
) {
  await journal.admit({
    scope: {
      identity: target.identity,
      clientId: target.clientId,
      submissionId: target.submissionId,
    },
    payload: { text: "admitted" },
  });
  await journal.conversation.appendRecord({
    ...target,
    recordId: id,
    kind: "user-message",
    content: { text },
  });
}

it("canonical message pages preserve scope and a stable text cut", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-message-pages-"));
  const journal = await openJournal(join(directory, "journal.sqlite"));
  try {
    const text = "\uFEFF" + "a😀é".repeat(6000) + "final tail";
    await record(journal, scope, text);
    await journal.conversation.appendRecord({
      ...scope,
      recordId: "empty",
      kind: "assistant-message",
      content: { text: "" },
      provider: { providerId: "provider", accountBindingId: "account" },
    });
    const foreignScopes = [
      { ...scope, identity: { ...scope.identity, runtimeId: "foreign-runtime" } },
      { ...scope, identity: { ...scope.identity, historyId: "foreign-history" } },
      { ...scope, identity: { ...scope.identity, sessionId: "foreign-session" } },
      { ...scope, clientId: "foreign-client" },
      { ...scope, submissionId: "foreign-submission" },
      { ...scope, submissionId: "foreign-profile-submission", profileId: "foreign-profile" },
    ];
    for (const foreign of foreignScopes) await record(journal, foreign, "foreign text");
    const initial = await journal.pageConversationText(scope);
    if (initial === undefined) throw new Error("expected admitted conversation text page");
    expect(initial?.nextCursor).toBeTypeOf("string");
    await journal.conversation.appendRecord({
      ...scope,
      recordId: "later",
      kind: "assistant-message",
      content: { text: "later append" },
      provider: { providerId: "provider", accountBindingId: "account" },
    });
    const parts: ConversationTextPart[] = [];
    let page: typeof initial | undefined = initial;
    for (let count = 0; page && count < 10; count++) {
      parts.push(...page.messages);
      expect(await journal.pageConversationText(scope, page.cursor)).toEqual(page);
      if (!page.nextCursor) break;
      page = await journal.pageConversationText(scope, page.nextCursor);
    }
    expect(
      parts
        .filter((part) => part.kind === "user-message")
        .map((part) => part.text)
        .join(""),
    ).toBe(text);
    expect(parts.at(-1)).toMatchObject({
      kind: "assistant-message",
      text: "",
      offset: 0,
      final: true,
    });
    expect(page?.nextCursor).toBeUndefined();
    await expect(
      journal.pageConversationText({ ...scope, profileId: "foreign-profile" }),
    ).rejects.toThrow("conversation admission profile does not match");
    expect(parts.length).toBeGreaterThan(0);
    expect(parts.every((part) => Buffer.byteLength(part.text) <= 4096)).toBe(true);
    for (const foreign of foreignScopes) {
      expect((await journal.pageConversationText(foreign))?.messages[0]?.text).toBe("foreign text");
      await expect(journal.pageConversationText(foreign, initial.cursor)).rejects.toThrow(
        "conversation text cursor is invalid, foreign, or stale",
      );
    }
  } finally {
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("canonical message cursors reject forged foreign stale and malformed pages", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-message-cursors-"));
  const path = join(directory, "journal.sqlite");
  let journal = await openJournal(path);
  try {
    await record(journal, scope, "hello");
    const page = await journal.pageConversationText(scope);
    if (page === undefined) throw new Error("expected admitted conversation text page");
    expect(page?.messages[0]?.text).toBe("hello");
    const cursor = page.cursor;
    await expect(
      journal.pageConversationText(scope, `${cursor[0] === "A" ? "B" : "A"}${cursor.slice(1)}`),
    ).rejects.toThrow("conversation text cursor is invalid, foreign, or stale");
    await expect(journal.pageConversationText(scope, "x".repeat(16385))).rejects.toThrow(
      "conversation text cursor is invalid, foreign, or stale",
    );
    const discoveryScope = {
      runtimeId: scope.identity.runtimeId,
      historyId: scope.identity.historyId,
      clientId: scope.clientId,
    };
    expect((await journal.pageSessions(discoveryScope)).sessions).toContainEqual(scope.identity);
    await expect(journal.pageSessions(discoveryScope, cursor)).rejects.toThrow(
      "journal session page cursor is invalid, future, or stale",
    );
    // A syntactically valid token for another purpose cannot acquire a valid text-page MAC.
    const payload = Buffer.from(
      JSON.stringify({
        purpose: "session-page",
        sequenceCut: "999",
        afterSequence: "0",
        offset: 0,
      }),
    ).toString("base64url");
    await expect(
      journal.pageConversationText(scope, `${payload}.${cursor.split(".")[1]}`),
    ).rejects.toThrow("conversation text cursor is invalid, foreign, or stale");
    const good = { sequence: "1", kind: "user-message", offset: 0, text: "😀", final: false };
    expect(
      parseConversationTextParts([good, { ...good, offset: 4, text: "tail", final: true }]),
    ).toHaveLength(2);
    for (const malformed of [
      [{ ...good, text: "\uD800" }],
      [{ ...good, text: "", final: false }],
      [good, { ...good, offset: 3, final: true }],
      [good, { ...good, sequence: "2", offset: 0, final: true }],
      [
        { ...good, final: true },
        { ...good, offset: 4, final: true },
      ],
      [{ ...good, private: "not allowed" }],
      [{ ...good, text: "a".repeat(4097) }],
    ])
      expect(parseConversationTextParts(malformed)).toBeUndefined();
    await journal.close();
    journal = await openJournal(path);
    await expect(journal.pageConversationText(scope, cursor)).rejects.toThrow(
      "conversation text cursor is invalid, foreign, or stale",
    );
    expect((await journal.pageConversationText(scope))?.messages[0]?.text).toBe("hello");
  } finally {
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("canonical text paging preserves stores and excludes private record fields", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-message-private-"));
  const path = join(directory, "journal.sqlite");
  const journal = await openJournal(path);
  const database = new DatabaseSync(path);
  try {
    await record(journal, scope, "visible user");
    await journal.conversation.appendRecord({
      ...scope,
      recordId: "assistant",
      kind: "assistant-message",
      content: { text: "visible assistant" },
      provider: {
        providerId: "private-provider",
        accountBindingId: "private-account",
        opaque: { secret: "private-opaque" },
      },
    });
    const journalScope = {
      identity: scope.identity,
      clientId: scope.clientId,
      submissionId: scope.submissionId,
    };
    await journal.recordIntent(journalScope, "tool", { operation: "private-operation" });
    await journal.recordResult(journalScope, "tool", "completed");
    await journal.conversation.appendRecord({
      ...scope,
      recordId: "tool-result",
      kind: "tool-result",
      effectId: "tool",
      content: { text: "private-tool-result" },
    });
    const snapshot = () =>
      [
        "journal_meta",
        "journal_submissions",
        "journal_effects",
        "journal_events",
        "conversation_records_v1",
        "conversation_submissions_v1",
        "conversation_meta_v1",
        "conversation_cuts_v1",
      ].map((table) => database.prepare(`SELECT * FROM ${table}`).all());
    const before = snapshot();
    const page = await journal.pageConversationText(scope);
    expect(page?.messages.map((part) => part.text)).toEqual(["visible user", "visible assistant"]);
    expect(JSON.stringify(page)).not.toContain("private-");
    expect(
      await journal.pageConversationText({ ...scope, submissionId: "absent" }),
    ).toBeUndefined();
    expect(snapshot()).toEqual(before);
    database
      .prepare("UPDATE conversation_records_v1 SET content_json = ? WHERE record_id = 'user'")
      .run('{"text":"bad","extra":true}');
    const corrupt = snapshot();
    await expect(journal.pageConversationText(scope)).rejects.toThrow(
      "stored assistant display text is invalid",
    );
    expect(snapshot()).toEqual(corrupt);
    database
      .prepare("UPDATE conversation_records_v1 SET content_json = ? WHERE record_id = 'user'")
      .run('{"text":"\\ud800"}');
    await expect(journal.pageConversationText(scope)).rejects.toThrow(
      "stored assistant display text is invalid",
    );
    database
      .prepare("UPDATE conversation_records_v1 SET content_json = ? WHERE record_id = 'user'")
      .run('{"text":"restored"}');
    database.prepare("UPDATE conversation_submissions_v1 SET admission_sequence = '999'").run();
    const mismatch = snapshot();
    await expect(journal.pageConversationText(scope)).rejects.toThrow(
      "conversation admission metadata does not match its journal admission",
    );
    expect(snapshot()).toEqual(mismatch);
  } finally {
    database.close();
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
