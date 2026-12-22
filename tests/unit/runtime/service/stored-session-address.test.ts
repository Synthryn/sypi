import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { sessionIdentity } from "../../../../packages/runtime/src/service/application/session-state.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { field, withState } from "./stored-runtime-fixtures.ts";

const TOKEN = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";

async function seed(
  stateDirectory: string,
  homeProfileId: string,
  sessionId: string,
  texts: readonly string[],
  priv = false,
) {
  const identity = sessionIdentity(stateDirectory, sessionId);
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  try {
    await journal.recordSessionHome(identity, homeProfileId);
    if (priv)
      await journal.writeSessionState(
        identity,
        homeProfileId,
        JSON.stringify({ version: 1, private: true }),
      );
    const scope = { identity, clientId: "private-user", submissionId: `s-${sessionId}` };
    await journal.admit({ scope, payload: { text: texts[0] ?? "" } });
    const turn = { ...scope, profileId: homeProfileId };
    for (const [index, text] of texts.entries())
      await journal.conversation.appendRecord({
        ...turn,
        recordId: `r-${sessionId}-${index}`,
        kind: index % 2 === 0 ? "user-message" : "assistant-message",
        content: { text },
        ...(index % 2 === 0
          ? {}
          : { provider: { providerId: "provider", accountBindingId: "account" } }),
      });
    await journal.conversation.completeSubmission(turn);
  } finally {
    await journal.close();
  }
}

it("opens a stored session of the profile by id after a restart, never another profile's or a private one, and masks it", async () => {
  await withState(async ({ start, stateDirectory }) => {
    let runtime = await start();
    const opened = await runtime.rpc("client.runtime.open");
    const profileId = field(opened["profile"], "id");
    const created = await runtime.rpc("client.profile.create", { displayName: "Second" });
    const otherProfile = field((created["result"] as ControlObject)["profile"], "id");
    await runtime.close();

    const mine = randomUUID();
    const theirs = randomUUID();
    const hidden = randomUUID();
    await seed(stateDirectory, profileId, hidden, ["zebra in private", "ok"], true);
    await seed(stateDirectory, otherProfile, theirs, ["zebra elsewhere", "ok"]);
    // The newest session is the one the restart reopens; the others are only stored.
    await seed(stateDirectory, profileId, mine, [`ordinary zebra note ${TOKEN}`, "noted"]);
    await seed(stateDirectory, profileId, randomUUID(), ["newest", "ok"]);

    runtime = await start();
    try {
      const read = async (address: string) =>
        (await runtime.rpc("client.address.read", { address }))["text"] as string;
      const text = await read(`@session/${mine}`);
      expect(text).toContain("ordinary zebra note");
      expect(text).not.toContain(TOKEN);
      for (const id of [theirs, hidden])
        expect(await runtime.fail("client.address.read", { address: `@session/${id}` })).toBe(
          -32008,
        );
      const found = await read("@session?query=zebra");
      expect(found).toContain(mine);
      expect(found).not.toContain(theirs);
      expect(found).not.toContain(hidden);
      // A probe for the hidden token finds nothing, where an ordinary word finds the message.
      expect(await read(`@session?query=${TOKEN}`)).not.toContain(mine);
      expect(await read("@session?query=ordinary")).toContain(mine);
    } finally {
      await runtime.close();
    }
  });
});
