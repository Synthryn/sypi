import { expect, it } from "vitest";
import { recordedServiceFixture } from "../../../helpers/recorded-service.ts";
import { openSessionViewStore } from "../../../../packages/runtime/src/storage/session-views.ts";

it("pages canonical history backwards with bounded Unicode parts and no producer calls", async () => {
  const f = await recordedServiceFixture("history-page", "client.session.history.page");
  try {
    const profileId = (await f.peer.openWorkspace()).runtime.profile.id;
    for (let index = 0; index < 12; index++) {
      const scope = {
        identity: f.identity,
        clientId: "private-user",
        submissionId: `request-${index}`,
        profileId,
      };
      await f.journal.admit({ scope, payload: null });
      await f.journal.conversation.appendRecord({
        ...scope,
        recordId: "user",
        kind: "user-message",
        content: { text: index === 0 ? "😀".repeat(2200) : `question ${index}` },
      });
      await f.journal.conversation.appendRecord({
        ...scope,
        recordId: "answer",
        kind: "assistant-message",
        content: { text: `answer ${index}` },
        provider: { providerId: "offline-provider", accountBindingId: "offline-account" },
      });
    }
    const foreign = {
      identity: f.identity,
      clientId: "private-user",
      submissionId: "foreign",
      profileId: "foreign-profile",
    };
    await f.journal.admit({ scope: foreign, payload: null });
    await f.journal.conversation.appendRecord({
      ...foreign,
      recordId: "user",
      kind: "user-message",
      content: { text: "foreign secret" },
    });
    const read = f.peer.pageSessionHistory?.bind(f.peer);
    if (!read) throw new Error("history method missing");
    const first = await read(f.identity, profileId, undefined, 3);
    expect(first.entries.map((entry) => entry.content)).toEqual([
      "answer 10",
      "question 11",
      "answer 11",
    ]);
    expect(await read(f.identity, profileId, first.cursor, 3)).toEqual(first);
    const anchored = await read(f.identity, profileId, undefined, 3, "user-request-5");
    expect(anchored.entries.map((entry) => entry.content)).toEqual([
      "answer 3",
      "question 4",
      "answer 4",
    ]);
    expect(await read(f.identity, profileId, anchored.cursor, 3)).toEqual(anchored);
    await expect(read(f.identity, profileId, undefined, 3, "user-foreign")).rejects.toThrow(
      "older history unavailable",
    );
    const all = [...first.entries];
    let cursor = first.nextCursor;
    let calls = 0;
    while (cursor !== null && calls++ < 12) {
      const page = await read(f.identity, profileId, cursor, 3);
      expect(page.entries.length).toBeLessThanOrEqual(3);
      expect(page.entries.length).toBeGreaterThan(0);
      expect(page.entries.every((part) => Buffer.byteLength(part.content) <= 4096)).toBe(true);
      all.unshift(...page.entries);
      cursor = page.nextCursor;
    }
    expect(cursor).toBeNull();
    expect(
      all
        .filter((part) => part.messageId === "user-request-0")
        .map((part) => part.content)
        .join(""),
    ).toBe("😀".repeat(2200));
    expect(new Set(all.map((part) => part.id)).size).toBe(all.length);
    expect(all.at(-1)?.content).toBe("answer 11");
    expect(JSON.stringify(all)).not.toContain("foreign secret");
    await expect(read(f.identity, profileId, `${first.cursor}tampered`, 3)).rejects.toThrow(
      "older history unavailable",
    );
    for (const key of ["runtimeId", "historyId", "sessionId"] as const)
      await expect(
        read({ ...f.identity, [key]: "foreign" }, profileId, first.cursor, 3),
      ).rejects.toThrow("older history unavailable");
    await expect(read(f.identity, "foreign-profile", first.cursor, 3)).rejects.toThrow(
      "older history unavailable",
    );
    const params = { ...f.identity, profileId, limit: 3 };
    for (const principal of ["model", "plugin"] as const) {
      const denied = await f.rpc(await f.connect(principal), params);
      expect(denied.kind === "response" && "error" in denied && denied.error.code).toBe(-32001);
    }
    const user = await f.connect("user");
    for (const limit of [0, 9, -1, 1.5]) {
      const denied = await f.rpc(user, { ...params, limit });
      expect(denied.kind === "response" && "error" in denied && denied.error.code).toBe(-32602);
    }
    const changed = await f.peer.createProfile("History other profile");
    if (changed.status !== "created") throw new Error("profile unavailable");
    await f.peer.selectProfile(changed.profile.id);
    await expect(read(f.identity, profileId, first.nextCursor ?? undefined, 3)).rejects.toThrow(
      "older history unavailable",
    );
    await f.peer.selectProfile(profileId);
    await expect(read(f.identity, profileId, first.cursor, 3)).rejects.toThrow(
      "older history unavailable",
    );
    expect((await read(f.identity, profileId, undefined, 3)).entries).toEqual(first.entries);
  } finally {
    await f.close();
  }
});

it("marks only canonical captured messages as initial paging anchors", async () => {
  const f = await recordedServiceFixture("history-status-anchor", "client.session.history.page");
  try {
    const profileId = (await f.peer.openWorkspace()).runtime.profile.id;
    const views = openSessionViewStore(f);
    for (const submissionId of ["status-only", "canonical"]) {
      const scope = { identity: f.identity, profileId, clientId: "private-user", submissionId };
      await f.journal.admit({ scope, payload: null });
      if (submissionId === "canonical") {
        await f.journal.conversation.appendRecord({
          ...scope,
          recordId: "user",
          kind: "user-message",
          content: { text: "question" },
        });
        await f.journal.conversation.appendRecord({
          ...scope,
          recordId: "assistant",
          kind: "assistant-message",
          content: { text: "answer" },
          provider: { providerId: "offline-provider", accountBindingId: "offline-account" },
        });
      }
      const journal = await f.journal.readSubmission(scope);
      if (!journal) throw new Error("missing admitted submission");
      views.saveSessionView({
        ...scope,
        sequence: journal.admissionSequence,
        status: "stopped",
        journal,
      });
    }
    await f.peer.selectProfile(profileId);
    const transcript = (await f.peer.openWorkspace()).runtime.transcript;
    expect(transcript.find((entry) => entry.id === "assistant-status-only")).toMatchObject({
      content: "Stopped before any reply",
    });
    expect(
      transcript.find((entry) => entry.id === "assistant-status-only")?.canonicalMessage,
    ).toBeUndefined();
    expect(transcript.filter((entry) => entry.canonicalMessage).map((entry) => entry.id)).toEqual([
      "user-canonical",
      "assistant-canonical",
    ]);
  } finally {
    await f.close();
  }
});
