import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { sessionIdentity } from "../../../../packages/runtime/src/service/application/session-state.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";

async function withState(
  run: (state: {
    stateDirectory: string;
    start: () => Promise<{
      rpc: (method: string, params?: ControlObject) => Promise<ControlObject>;
      fail: (method: string, params?: ControlObject) => Promise<number>;
      close: () => Promise<void>;
    }>;
  }) => Promise<void>,
): Promise<void> {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-session-open-")));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  try {
    await run({
      stateDirectory,
      async start() {
        const application = await startPrivateRuntimeApplication({
          stateDirectory,
          workspaceDirectory,
        });
        const client: PrivateLocalConnection = await connectPrivateLocalService({
          socketPath: application.socketPath,
          credentialPath: application.credentialPaths.user,
        });
        let serial = 0;
        const call = async (method: string, params: ControlObject = {}) =>
          parseRpcEnvelope(
            await client.sendFrame(encodeRpcRequest(method, `s-${++serial}`, params)),
          );
        return {
          async rpc(method, params) {
            const reply = await call(method, params);
            if (reply.kind !== "response" || "error" in reply)
              throw new Error(JSON.stringify(reply));
            return reply.result as ControlObject;
          },
          async fail(method, params) {
            const reply = await call(method, params);
            if (reply.kind !== "response" || !("error" in reply))
              throw new Error(`expected a refusal: ${JSON.stringify(reply)}`);
            return reply.error.code;
          },
          async close() {
            await client.close();
            await application.close();
          },
        };
      },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const field = (value: unknown, key: string): string =>
  (value as Record<string, string>)[key] as string;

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
      // The search lists the same session, without the other profile's or the private one.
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
