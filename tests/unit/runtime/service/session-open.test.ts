import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { sessionIdentity } from "../../../../packages/runtime/src/service/application/session-state.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { field, withState } from "./stored-runtime-fixtures.ts";

it("a new session is its own record: the profile list is untouched and opening answers per session", async () => {
  await withState(async ({ start }) => {
    const runtime = await start();
    try {
      const opened = await runtime.rpc("client.runtime.open");
      const profileId = field(opened["profile"], "id");
      const firstSession = field(opened["session"], "id");
      expect(field(opened["session"], "homeProfileId")).toBe(profileId);
      const profileCount = (opened["profiles"] as unknown[]).length;

      const created = await runtime.rpc("client.session.create", { profileId, whileIdle: true });
      const secondSession = field(created["session"], "id");
      expect(secondSession).not.toBe(firstSession);
      expect(field(created["session"], "homeProfileId")).toBe(profileId);
      expect(field(created["profile"], "id")).toBe(profileId);
      expect((created["profiles"] as unknown[]).length).toBe(profileCount);

      const back = await runtime.rpc("client.session.open", { sessionId: firstSession });
      expect(field(back["session"], "id")).toBe(firstSession);
      expect((back["profiles"] as unknown[]).length).toBe(profileCount);
      // A session the runtime never held is refused, where the control above is permitted.
      expect(await runtime.fail("client.session.open", { sessionId: randomUUID() })).toBe(-32004);
      expect(await runtime.fail("client.session.create", { profileId: randomUUID() })).toBe(-32004);
      // A legacy session carries its profile's id and still opens under that profile.
      const legacy = await runtime.rpc("client.session.open", { sessionId: profileId });
      expect(field(legacy["session"], "id")).toBe(profileId);
      expect(field(legacy["session"], "homeProfileId")).toBe(profileId);
    } finally {
      await runtime.close();
    }
  });
});

it("a restart resumes the session its profile worked in last, and starts one where there is none", async () => {
  await withState(async ({ start, stateDirectory }) => {
    let runtime = await start();
    const opened = await runtime.rpc("client.runtime.open");
    const profileId = field(opened["profile"], "id");
    const created = await runtime.rpc("client.profile.create", { displayName: "Second" });
    const secondProfile = field((created["result"] as ControlObject)["profile"], "id");
    await runtime.close();

    const worked = randomUUID();
    const identity = sessionIdentity(stateDirectory, worked);
    const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    try {
      await journal.recordSessionHome(identity, profileId);
      await journal.admit({
        scope: { identity, clientId: "private-user", submissionId: "worked" },
        payload: { text: "worked" },
      });
    } finally {
      await journal.close();
    }

    runtime = await start();
    try {
      const reopened = await runtime.rpc("client.runtime.open");
      expect(field(reopened["session"], "id")).toBe(worked);
      expect(field(reopened["session"], "homeProfileId")).toBe(profileId);
      // The other profile has no history: it gets a session of its own, not the first one's.
      const other = await runtime.rpc("client.profile.select", { profileId: secondProfile });
      expect(field(other["session"], "id")).not.toBe(worked);
      expect(field(other["session"], "homeProfileId")).toBe(secondProfile);
      const home = await runtime.rpc("client.profile.select", { profileId });
      expect(field(home["session"], "id")).toBe(worked);
    } finally {
      await runtime.close();
    }
  });
});
