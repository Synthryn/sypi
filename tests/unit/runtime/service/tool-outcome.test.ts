import { expect, it } from "vitest";
import { recordedServiceFixture } from "../../../helpers/recorded-service.ts";
import { openSessionViewStore } from "../../../../packages/runtime/src/storage/session-views.ts";

it("saved tool effects distinguish unknown outcomes from confirmed failure", async () => {
  const f = await recordedServiceFixture("tool-outcome", "client.profile.select");
  try {
    const workspace = await f.peer.openWorkspace();
    const profileId = workspace.runtime.profile.id;
    const scope = { identity: f.identity, clientId: "private-user", submissionId: "outcomes" };
    const admitted = await f.journal.admit({
      scope,
      payload: { message: "inspect saved outcomes" },
    });
    await f.journal.recordIntent(scope, "unknown-tool", { operation: "unknown" });
    await f.journal.recordIntent(scope, "failed-tool", { operation: "failure" });
    const result = await f.journal.recordResult(scope, "failed-tool", "failed");
    const views = openSessionViewStore(f);
    expect(
      views.saveSessionView({
        ...scope,
        profileId,
        sequence: admitted.sequence,
        status: "provider-failed",
        journal: result.submission,
      }),
    ).toBe("saved");
    const snapshot = await f.peer.selectProfile(profileId);
    expect(snapshot.runtime.transcript).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "tool",
          title: "unknown-tool",
          status: "unknown",
          content: "Tool result · outcome unknown",
        }),
        expect.objectContaining({
          kind: "tool",
          title: "failed-tool",
          status: "failed",
          content: "Tool result · failed",
        }),
      ]),
    );
  } finally {
    await f.close();
  }
});

it("saved tool rows follow the order the agent ran them, not the effect IDs", async () => {
  const f = await recordedServiceFixture("tool-order", "client.profile.select");
  try {
    const workspace = await f.peer.openWorkspace();
    const profileId = workspace.runtime.profile.id;
    const scope = { identity: f.identity, clientId: "private-user", submissionId: "ordered" };
    const admitted = await f.journal.admit({ scope, payload: { message: "read then edit" } });
    await f.journal.recordIntent(scope, "z-read", { operation: "read" });
    await f.journal.recordResult(scope, "z-read", "completed");
    await f.journal.recordIntent(scope, "a-edit", { operation: "edit" });
    const result = await f.journal.recordResult(scope, "a-edit", "completed");
    const saved = openSessionViewStore(f).saveSessionView({
      ...scope,
      profileId,
      sequence: admitted.sequence,
      status: "provider-failed",
      journal: result.submission,
    });
    expect(saved).toBe("saved");
    const snapshot = await f.peer.selectProfile(profileId);
    expect(
      snapshot.runtime.transcript.filter((row) => row.kind === "tool").map((row) => row.title),
    ).toEqual(["z-read", "a-edit"]);
  } finally {
    await f.close();
  }
});
