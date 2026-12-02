import { expect, it } from "vitest";
import { recordedServiceFixture } from "../../../helpers/recorded-service.ts";
import type { SessionFilter } from "../../../../packages/runtime/src/storage/session-filter-pages.ts";

async function fixture() {
  const service = await recordedServiceFixture(
    "recorded-session-filters",
    "client.session.recorded.filtered.page",
  );
  const { identity, journal } = service;
  async function save(
    sessionId: string,
    submissionId: string,
    profileId: string,
    recovery: "pending" | "outcome-unknown" | "completed" | "terminal" = "pending",
    options: { readonly canonical?: boolean; readonly clientId?: string } = {},
  ) {
    const scope = {
      identity: { ...identity, sessionId },
      clientId: options.clientId ?? "private-user",
      submissionId,
      profileId,
    };
    await journal.admit({ scope, payload: { text: "saved request" } });
    if (options.canonical !== false)
      await journal.conversation.appendRecord({
        ...scope,
        recordId: "user",
        kind: "user-message",
        content: { text: `private ${submissionId}` },
      });
    if (recovery !== "pending") {
      await journal.recordIntent(scope, "saved-effect", { operation: "private" });
      if (recovery === "completed") await journal.recordResult(scope, "saved-effect", "completed");
      if (recovery === "terminal") await journal.recordResult(scope, "saved-effect", "failed");
    }
    const admission = await journal.readSubmission(scope);
    if (!admission) throw new Error("saved admission unavailable");
    return admission.admissionSequence;
  }
  return {
    ...service,
    save,
  };
}

function failureCode(value: unknown): number | undefined {
  if (value === null || typeof value !== "object" || !("error" in value)) return undefined;
  const error = value.error;
  return error !== null && typeof error === "object" && "code" in error
    ? (error.code as number)
    : undefined;
}

it("filtered recorded-session pages return current latest user metadata only", async () => {
  const f = await fixture();
  try {
    await f.save("session-z", "request-z", "saved-z");
    await f.save("session-a", "request-old", "old-profile");
    const latestSequence = await f.save(
      "session-a",
      "request-new",
      "latest-profile",
      "outcome-unknown",
    );
    await f.save("session-m", "request-m", " saved-é ", "completed");
    await f.save("session-t", "request-t", "saved-t", "terminal");
    await f.save("session-y", "request-null", "deleted-profile", "pending", {
      canonical: false,
    });
    await f.save("foreign-session", "foreign-request", "foreign-profile", "pending", {
      clientId: "another-client",
    });

    const beforeRead = await f.journal.lastSequence();
    const read = f.peer.pageFilteredRecordedSessions?.bind(f.peer);
    if (!read) throw new Error("filtered recorded sessions unavailable");
    const all = await read({ profileId: null, recovery: null });
    expect(all).toMatchObject({
      scope: { runtimeId: f.identity.runtimeId, historyId: f.identity.historyId },
      filter: { profileId: null, recovery: null },
      metadataTiming: "current-records",
      nextCursor: null,
    });
    expect(
      all.sessions.map((row) => [
        row.identity.sessionId,
        row.submissionId,
        row.admissionSequence,
        row.profileId,
        row.recovery,
      ]),
    ).toEqual([
      ["session-z", "request-z", expect.any(String), "saved-z", "pending"],
      ["session-y", "request-null", expect.any(String), null, "pending"],
      ["session-t", "request-t", expect.any(String), "saved-t", "terminal"],
      ["session-m", "request-m", expect.any(String), " saved-é ", "completed"],
      ["session-a", "request-new", latestSequence, "latest-profile", "outcome-unknown"],
      // Another client instance of the same authenticated owner is included.
      ["foreign-session", "foreign-request", expect.any(String), "foreign-profile", "pending"],
    ]);
    expect(all.sessions.length).toBeGreaterThan(0);
    expect(all.sessions.every((row) => row.identity.runtimeId === f.identity.runtimeId)).toBe(true);
    expect(JSON.stringify(all)).not.toContain("private request");
    expect(JSON.stringify(all)).not.toContain("private request-new");

    expect((await read({ profileId: "old-profile", recovery: null })).sessions).toEqual([]);
    expect(
      (await read({ profileId: " saved-é ", recovery: null })).sessions.map(
        (row) => row.identity.sessionId,
      ),
    ).toEqual(["session-m"]);
    expect(
      (await read({ profileId: null, recovery: "outcome-unknown" })).sessions.map(
        (row) => row.identity.sessionId,
      ),
    ).toEqual(["session-a"]);
    expect(
      (await read({ profileId: null, recovery: "pending" })).sessions.map((row) => [
        row.identity.sessionId,
        row.profileId,
      ]),
    ).toEqual([
      ["session-z", "saved-z"],
      ["session-y", null],
      ["foreign-session", "foreign-profile"],
    ]);

    const selected = await f.peer.createProfile("Current profile must not replace saved metadata");
    if (selected.status !== "created") throw new Error("profile unavailable");
    await f.peer.selectProfile(selected.profile.id);
    expect(
      (await read({ profileId: null, recovery: null })).sessions.map((row) => [
        row.identity.sessionId,
        row.profileId,
      ]),
    ).toEqual([
      ["session-z", "saved-z"],
      ["session-y", null],
      ["session-t", "saved-t"],
      ["session-m", " saved-é "],
      ["session-a", "latest-profile"],
      ["foreign-session", "foreign-profile"],
    ]);
    expect(await f.journal.lastSequence()).toBe(beforeRead);
  } finally {
    await f.close();
  }
});

it("filtered recorded-session cursors preserve the admission cut and reject foreign callers", async () => {
  const f = await fixture();
  try {
    for (let index = 0; index < 33; index++)
      await f.save(
        `session-${String(index).padStart(2, "0")}`,
        `request-${index}`,
        "saved-profile",
      );
    const read = f.peer.pageFilteredRecordedSessions?.bind(f.peer);
    if (!read) throw new Error("filtered recorded sessions unavailable");
    const filter = { profileId: null, recovery: null } satisfies SessionFilter;
    const first = await read(filter);
    expect(first.sessions).toHaveLength(32);
    const nextCursor = first.nextCursor;
    if (!nextCursor) throw new Error("expected a filtered session continuation");
    expect(first.sessions[0]?.identity.sessionId).toBe("session-32");

    await f.save("session-99", "request-late", "late-profile");
    const afterInsert = await f.journal.lastSequence();
    const continuation = await read(filter, nextCursor);
    expect(continuation).toMatchObject({
      scope: first.scope,
      filter,
      cursor: nextCursor,
      nextCursor: null,
    });
    expect(continuation.sessions.map((row) => row.identity.sessionId)).toEqual(["session-00"]);
    expect(await read(filter, first.cursor)).toEqual(first);
    await expect(read({ profileId: "saved-profile", recovery: null }, nextCursor)).rejects.toThrow(
      "recorded session filters unavailable",
    );
    await expect(read(filter, `${nextCursor}tampered`)).rejects.toThrow(
      "recorded session filters unavailable",
    );

    for (const principal of ["model", "plugin"] as const) {
      const denied = await f.rpc(await f.connect(principal), { filter });
      expect(failureCode(denied)).toBe(-32001);
    }
    const user = await f.connect("user");
    for (const params of [
      {},
      { filter, runtimeId: "foreign" },
      { filter, historyId: "foreign" },
      { filter, clientId: "foreign" },
      { filter, sessionId: "foreign" },
      { filter, namespace: "foreign" },
      { filter, profileId: "foreign" },
      { filter: { profileId: null } },
      { filter: { profileId: null, recovery: "running" } },
      { filter: { profileId: "bad\0profile", recovery: null } },
      { filter: { profileId: "x".repeat(257), recovery: null } },
      { filter: { profileId: "é".repeat(129), recovery: null } },
      { filter: { ...filter, private: true } },
      { filter, cursor: "" },
      { filter, cursor: "\n" },
      { filter, cursor: "x".repeat(16_385) },
    ]) {
      const invalid = await f.rpc(user, params);
      expect(failureCode(invalid)).toBe(-32602);
    }
    expect(await f.journal.lastSequence()).toBe(afterInsert);
  } finally {
    await f.close();
  }
});
