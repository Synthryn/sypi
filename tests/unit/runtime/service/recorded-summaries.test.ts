import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { recordedServiceFixture } from "../../../helpers/recorded-service.ts";

it("private summaries page stable identities with current exact admission metadata", async () => {
  const f = await recordedServiceFixture(
    "recorded-summaries",
    "client.session.recorded.summaries.page",
  );
  const scopeFor = (sessionId: string, submissionId = "saved", clientId = "private-user") => ({
    identity: { ...f.identity, sessionId },
    clientId,
    submissionId,
    profileId: "deleted-profile",
  });
  const save = async (sessionId: string, completed: boolean) => {
    const scope = scopeFor(sessionId);
    await f.journal.admit({ scope, payload: { text: "private" } });
    await f.journal.conversation.appendRecord({
      ...scope,
      recordId: "user",
      kind: "user-message",
      content: { text: "private" },
    });
    if (completed) await f.journal.conversation.completeSubmission(scope);
    return scope;
  };
  try {
    await Promise.all(
      Array.from({ length: 65 }, (_, index) =>
        save(`saved-${index.toString().padStart(2, "0")}`, index !== 1),
      ),
    );
    const first = await f.peer.pageRecordedSummaries?.();
    expect(first).toMatchObject({ metadataTiming: "current-records", truncated: true });
    expect(first?.summaries).toHaveLength(64);
    expect(first?.summaries[0]).toMatchObject({ submissionId: "saved", completion: "completed" });
    expect(first?.summaries[1]).toMatchObject({ submissionId: "saved", completion: "incomplete" });
    if (!first?.nextCursor) throw new Error("expected summary continuation");
    const pending = scopeFor("saved-64", "newest");
    const current = await f.journal.admit({ scope: pending, payload: {} });
    // Another client instance of the same owner would be current, so use another runtime.
    const foreignRuntime = scopeFor("saved-64", "foreign-newer");
    await f.journal.admit({
      scope: { ...foreignRuntime, identity: { ...foreignRuntime.identity, runtimeId: "other" } },
      payload: {},
    });
    await save("saved-late", true);
    const before = await f.journal.lastSequence();
    const receipt = await f.journal.readSubmission(pending);
    const last = await f.peer.pageRecordedSummaries?.(first.nextCursor);
    expect(last).toEqual({
      summaries: [
        {
          identity: pending.identity,
          submissionId: "newest",
          admissionSequence: current.sequence,
          completion: "unavailable",
        },
      ],
      nextCursor: null,
      truncated: false,
      metadataTiming: "current-records",
    });
    await f.journal.conversation.appendRecord({
      ...pending,
      recordId: "user",
      kind: "user-message",
      content: { text: "new" },
    });
    expect((await f.peer.pageRecordedSummaries?.(first.nextCursor))?.summaries[0]?.completion).toBe(
      "incomplete",
    );
    await f.journal.conversation.completeSubmission(pending);
    expect((await f.peer.pageRecordedSummaries?.(first.nextCursor))?.summaries[0]?.completion).toBe(
      "completed",
    );
    const legacy = await f.peer.pageRecordedSessions?.();
    expect(Object.keys(legacy ?? {}).toSorted()).toEqual(["nextCursor", "sessions", "truncated"]);
    expect(legacy?.sessions).toHaveLength(64);
    expect(await f.journal.lastSequence()).toBe(before);
    expect(await f.journal.readSubmission(pending)).toEqual(receipt);
    for (const principal of ["model", "plugin"] as const) {
      const denied = await f.rpc(await f.connect(principal), {});
      expect(denied.kind === "response" && "error" in denied && denied.error.code).toBe(-32001);
    }
    const user = await f.connect("user");
    for (const params of [
      { runtimeId: "foreign" },
      { historyId: "foreign" },
      { clientId: "foreign" },
      { identity: { ...f.identity } },
      { sessionId: "saved-00" },
      { cursor: "" },
      { cursor: "x".repeat(16385) },
      { cursor: 1 },
    ]) {
      const invalid = await f.rpc(user, params);
      expect(invalid.kind === "response" && "error" in invalid && invalid.error.code).toBe(-32602);
    }
    await expect(f.peer.pageRecordedSummaries?.("unsigned")).rejects.toThrow(
      "private runtime request failed without changing caller authority",
    );
    const permitted = await f.rpc(user, {});
    expect(permitted.kind === "response" && "result" in permitted).toBe(true);
    expect(await f.journal.lastSequence()).toBe(before);
  } finally {
    await f.close(); // The shared fixture asserts zero provider calls across the real application.
  }
});

it("private summaries reject an existing marker with a mismatched admission sequence", async () => {
  const f = await recordedServiceFixture(
    "recorded-summaries-mismatch",
    "client.session.recorded.summaries.page",
  );
  const database = new DatabaseSync(join(f.stateDirectory, "journal.sqlite"));
  try {
    const admissions = [];
    for (const sessionId of ["control", "mismatch"]) {
      const scope = {
        identity: { ...f.identity, sessionId },
        clientId: "private-user",
        submissionId: "saved",
        profileId: "deleted-profile",
      };
      const admission = await f.journal.admit({ scope, payload: { text: sessionId } });
      await f.journal.conversation.appendRecord({
        ...scope,
        recordId: "user",
        kind: "user-message",
        content: { text: sessionId },
      });
      await f.journal.conversation.completeSubmission(scope);
      admissions.push({ scope, sequence: admission.sequence });
    }
    const [control, mismatch] = admissions;
    if (!control || !mismatch) throw new Error("expected both completed admissions");
    const key = [
      mismatch.scope.identity.runtimeId,
      mismatch.scope.identity.historyId,
      mismatch.scope.identity.sessionId,
      mismatch.scope.clientId,
      mismatch.scope.submissionId,
    ];
    const markerQuery = `SELECT * FROM conversation_submissions_v1
      WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ? AND submission_id = ?`;
    const marker = database.prepare(markerQuery).get(...key);
    expect(marker).toMatchObject({ admission_sequence: mismatch.sequence, completed: 1 });
    expect(
      database
        .prepare(`UPDATE conversation_submissions_v1 SET admission_sequence = ?
          WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ? AND submission_id = ?`)
        .run(control.sequence, ...key).changes,
    ).toBe(1);
    expect(database.prepare(markerQuery).get(...key)).toEqual({
      ...marker,
      admission_sequence: control.sequence,
    });
    const tables = database
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all() as { name: string }[];
    const snapshot = () =>
      tables.map(({ name }) => ({
        name,
        rows: database.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all(),
      }));
    const before = snapshot();
    expect(await f.peer.pageRecordedSummaries?.()).toEqual({
      summaries: admissions.map(({ scope, sequence }, index) => ({
        identity: scope.identity,
        submissionId: scope.submissionId,
        admissionSequence: sequence,
        completion: index === 0 ? "completed" : "unavailable",
      })),
      nextCursor: null,
      truncated: false,
      metadataTiming: "current-records",
    });
    expect(snapshot()).toEqual(before);
  } finally {
    database.close();
    await f.close();
  }
});
