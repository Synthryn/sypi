import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openJournal } from "./journal.ts";
import { openSessionViewStore } from "./session-views.ts";

it("direct recorded view reads preserve scope and existing records", async () => {
  const root = mkdtempSync(join(tmpdir(), "sypi-direct-view-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  try {
    const store = openSessionViewStore({ stateDirectory, workspaceDirectory });
    const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
    const scope = { identity, clientId: "private-user", submissionId: "request" };
    await journal.admit({ scope, payload: { text: "request" } });
    const submission = await journal.readSubmission(scope);
    if (!submission) throw new Error("missing admission");
    expect(
      store.saveSessionView({
        ...scope,
        profileId: "stored-profile",
        sequence: submission.admissionSequence,
        status: "completed",
        text: "legacy text",
        journal: submission,
      }),
    ).toBe("saved");
    const directory = join(stateDirectory, "session-views");
    const file = readdirSync(directory).find((name) => name.endsWith(".json"));
    if (!file) throw new Error("missing saved view");
    const path = join(directory, file);
    const original = readFileSync(path, "utf8");
    expect(store.readSessionView(identity, scope.clientId, scope.submissionId)).toMatchObject({
      profileId: "stored-profile",
      sequence: submission.admissionSequence,
    });
    expect(
      store.readSessionView(
        { ...identity, sessionId: "other" },
        scope.clientId,
        scope.submissionId,
      ),
    ).toBeUndefined();
    expect(store.readSessionView(identity, "other-client", scope.submissionId)).toBeUndefined();
    expect(store.readSessionView(identity, scope.clientId, "other-request")).toBeUndefined();
    expect(readFileSync(path, "utf8")).toBe(original);
    for (const changed of [
      { ...JSON.parse(original), clientId: "foreign" },
      { ...JSON.parse(original), submissionId: "foreign" },
      { ...JSON.parse(original), identity: { ...identity, historyId: "foreign" } },
      { ...JSON.parse(original), profileId: "" },
    ]) {
      writeFileSync(path, JSON.stringify(changed), { mode: 0o600 });
      expect(() => store.readSessionView(identity, scope.clientId, scope.submissionId)).toThrow(
        /saved session view/u,
      );
    }
    writeFileSync(path, "{broken", { mode: 0o600 });
    expect(() => store.readSessionView(identity, scope.clientId, scope.submissionId)).toThrow(
      /JSON/u,
    );
    writeFileSync(path, original, { mode: 0o600 });
    expect(store.loadSessionView(identity)).toEqual([
      store.readSessionView(identity, scope.clientId, scope.submissionId),
    ]);
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});
