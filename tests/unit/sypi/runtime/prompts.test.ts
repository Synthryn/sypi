import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeProvider } from "../../../../packages/runtime/src/service/application/types.ts";
import { promptControl } from "../../../../apps/sypi/src/runtime/prompts.ts";
import { notification } from "../../../helpers/service-provider-rpc.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

const frame = (type: string, data: object) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
const answer = (): Response => {
  const item = {
    id: "item",
    type: "message",
    status: "completed",
    role: "assistant",
    content: [{ type: "output_text", text: "pong" }],
  };
  return new Response(
    frame("response.output_item.added", {
      response_id: "r",
      output_index: 0,
      item: { ...item, content: [] },
    }) +
      frame("response.output_text.done", {
        response_id: "r",
        output_index: 0,
        content_index: 0,
        item_id: "item",
        text: "pong",
      }) +
      frame("response.output_item.done", { response_id: "r", output_index: 0, item }) +
      frame("response.completed", {
        response_id: "r",
        response: { id: "r", status: "completed", output: [item] },
      }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
};

const binding = (
  account: string,
  name: string,
  requests: string[],
  reference = name,
): PrivateRuntimeProvider => ({
  label: `Synthetic ${account} ${name}`,
  credentialReference: `credential-${account}`,
  modelReference: `model-${reference}`,
  selection: { accountId: `account-${name}`, apiKey: "synthetic-key-0123456789", model: name },
  fetcher: async () => {
    requests.push(name);
    return answer();
  },
});

async function open(
  root: string,
  provider: PrivateRuntimeProvider | undefined,
  more: PrivateRuntimeProvider[],
) {
  const application = await startPrivateRuntimeApplication({
    stateDirectory: join(root, "state"),
    workspaceDirectory: join(root, "workspace"),
    ...(provider === undefined ? {} : { provider }),
    additionalProviders: more,
  });
  const connection = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
    clientInstanceId: "prompts",
  });
  const close = async () => {
    await connection.close();
    await application.close();
  };
  const endpoint = {
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  };
  return { connection, peer: createRemoteProfilePeer(connection), close, endpoint };
}

it("a session with its own model sends after its profile's default model went away", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-prompts-")));
  mkdirSync(join(root, "workspace"));
  mkdirSync(join(root, "state"), { mode: 0o700 });
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const requests: string[] = [];

  // The profile defaults to account a's model; the session picks account b's for itself.
  const first = await open(root, binding("a", "old", requests, "shared"), [
    binding("b", "kept", requests),
  ]);
  const workspace = await first.peer.openWorkspace();
  const profileId = workspace.runtime.profile.id;
  await first.peer.selectSessionModel(workspace.runtime.session.id, "credential-b", "model-kept");
  await first.close();

  // Restarted after account a re-listed its models: the profile's saved pair names a model that
  // account a no longer offers, so the profile itself has no destination.
  const second = await open(root, binding("a", "new", requests), [
    binding("b", "kept", requests),
    binding("c", "other", requests, "shared"),
  ]);
  cleanups.push(second.close);
  await second.peer.openWorkspace();
  await second.peer.loadDraft(profileId);
  expect(second.peer.getNextDestination(profileId)?.status).toBe("unavailable");

  const control = promptControl({
    connection: second.connection,
    peer: second.peer,
    profileId: () => profileId,
    sessionId: () => "s",
    live: (turn) => shown.push(`+${turn.submissionId}:${turn.user}`),
    client: { withdraw: (_session, id) => shown.push(`-${id.replace(/^user-/u, "")}`) },
    reread: async () => {},
  });
  const shown: string[] = [];
  const done = notification(second.connection, "runtime.session.terminal");
  const sent = control.send("Reply with exactly the word pong.");
  // On screen before the runtime has answered.
  expect(shown).toEqual([expect.stringMatching(/^\+.+:Reply with exactly the word pong\.$/u)]);
  expect(await sent).toEqual({ ok: true, submissionId: expect.any(String) });
  await done;
  expect(requests).toEqual(["kept"]);
  expect(shown).toHaveLength(1);

  // A message the runtime does not take leaves again.
  shown.length = 0;
  await second.connection.close();
  const refused = await control.send("lost");
  expect(refused.ok).toBe(false);
  const id = shown[0]?.slice(1).split(":")[0];
  expect(shown).toEqual([`+${id}:lost`, `-${id}`]);
});

it("a send after another window switched the profile says so and names the profile", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-prompts-")));
  mkdirSync(join(root, "workspace"));
  mkdirSync(join(root, "state"), { mode: 0o700 });
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const requests: string[] = [];
  const first = await open(root, binding("a", "model", requests), []);
  cleanups.push(first.close);
  const opened = await first.peer.openWorkspace();
  let profileId = opened.runtime.profile.id;
  await first.peer.loadDraft(profileId);

  // A second window on the same runtime makes another profile and deletes this window's, which
  // moves this window over to it; selecting a profile in one window never moves another.
  const other = await connectPrivateLocalService({
    ...first.endpoint,
    clientInstanceId: "other-window",
  });
  cleanups.push(() => other.close());
  const otherPeer = createRemoteProfilePeer(other);
  await otherPeer.openWorkspace();
  const created = await otherPeer.createProfile("Review");
  if (created.status !== "created") throw new Error(created.error);
  await otherPeer.selectProfile(created.profile.id);
  await otherPeer.deleteProfile(profileId);
  const fallback = otherPeer.listProfiles().find(({ label }) => label === "Choose a profile");

  const shown: string[] = [];
  const control = promptControl({
    connection: first.connection,
    peer: first.peer,
    profileId: () => profileId,
    sessionId: () => "s",
    live: (turn) => shown.push(`+${turn.submissionId}:${turn.user}`),
    client: { withdraw: (_session, id) => shown.push(`-${id.replace(/^user-/u, "")}`) },
    reread: async () => {
      profileId = (await first.peer.openWorkspace()).runtime.profile.id;
    },
  });
  expect(await control.send("stale")).toEqual({
    ok: false,
    reason:
      "Another SyPi window switched this workspace to Choose a profile; your message wasn't sent. Use /profile to choose one.",
  });
  // The deleted profile is not retried under it; its one bubble is withdrawn.
  const id = shown[0]?.slice(1, -":stale".length);
  expect(shown).toEqual([`+${id}:stale`, `-${id}`]);
  expect(profileId).toBe(fallback?.id);
  expect(requests).toEqual([]);
});

it("sends a long paste and a 500 KB diff, and refuses a longer prompt with both sizes", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-prompts-")));
  mkdirSync(join(root, "workspace"));
  mkdirSync(join(root, "state"), { mode: 0o700 });
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const requests: string[] = [];
  const app = await open(root, binding("a", "model", requests), []);
  cleanups.push(app.close);
  const opened = await app.peer.openWorkspace();
  const profileId = opened.runtime.profile.id;
  await app.peer.loadDraft(profileId);
  const control = promptControl({
    connection: app.connection,
    peer: app.peer,
    profileId: () => profileId,
    sessionId: () => "s",
    live: () => {},
    client: { withdraw: () => {} },
    reread: async () => {},
  });
  const answered = async (text: string) => {
    const done = notification(app.connection, "runtime.session.terminal");
    expect(await control.send(text)).toEqual({ ok: true, submissionId: expect.any(String) });
    await done;
  };
  await answered("p".repeat(5_000));
  // Quotes and line feeds take two bytes each on the wire.
  expect(await control.send('"\n'.repeat(200_000))).toEqual({
    ok: false,
    reason: "the message is 800000 bytes long; the limit is 786432",
  });
  await answered(`+ const a = "b";\n`.repeat(30_000));
  expect(requests).toEqual(["model", "model"]);
});

it.each([
  { connected: true, fix: "model.pick" },
  { connected: false, fix: "provider.login" },
])("a refused send offers $fix when a provider is connected: $connected", async (row) => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-prompts-")));
  mkdirSync(join(root, "workspace"));
  mkdirSync(join(root, "state"), { mode: 0o700 });
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const app = await open(root, row.connected ? binding("a", "model", []) : undefined, []);
  cleanups.push(app.close);
  await app.peer.openWorkspace();
  // A profile nobody gave a default model.
  const created = await app.peer.createProfile("Review");
  if (created.status !== "created") throw new Error(created.error);
  await app.peer.selectProfile(created.profile.id);
  await app.peer.loadDraft(created.profile.id);
  const control = promptControl({
    connection: app.connection,
    peer: app.peer,
    profileId: () => created.profile.id,
    sessionId: () => "s",
    live: () => {},
    client: { withdraw: () => {} },
    reread: async () => {},
  });
  expect(await control.send("hello")).toMatchObject({ ok: false, fix: row.fix });
});

it("a message whose reply was lost is sent again under the same ID and runs once", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-prompts-")));
  mkdirSync(join(root, "workspace"));
  mkdirSync(join(root, "state"), { mode: 0o700 });
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const requests: string[] = [];
  const app = await open(root, binding("a", "model", requests), []);
  cleanups.push(app.close);
  const profileId = (await app.peer.openWorkspace()).runtime.profile.id;
  await app.peer.loadDraft(profileId);
  const done = notification(app.connection, "runtime.session.terminal");
  let lose = true;
  const sent: string[] = [];
  const control = promptControl({
    connection: {
      ...app.connection,
      sendFrame: async (bytes) => {
        const reply = await app.connection.sendFrame(bytes);
        if (lose) {
          lose = false;
          throw new Error("private runtime connection closed");
        }
        return reply;
      },
    },
    peer: app.peer,
    profileId: () => profileId,
    sessionId: () => "s",
    live: (turn) => sent.push(turn.submissionId),
    client: { withdraw: () => undefined },
    reread: async () => {},
  });
  expect((await control.send("once")).ok).toBe(false);
  await done;
  expect(await control.send("once")).toEqual({ ok: true, submissionId: expect.any(String) });
  // Runs are served in order, so a second copy of "once" would reach the model before "next".
  const next = notification(
    app.connection,
    "runtime.session.terminal",
    (notice) => (notice.params as { submissionId?: string }).submissionId === sent[1],
  );
  expect(await control.send("next")).toEqual({ ok: true, submissionId: expect.any(String) });
  await next;
  expect(requests).toHaveLength(2);

  // The same words once the first message is settled are a new message, not another copy of it.
  const again = notification(
    app.connection,
    "runtime.session.terminal",
    (notice) => (notice.params as { submissionId?: string }).submissionId === sent[2],
  );
  expect(await control.send("once")).toEqual({ ok: true, submissionId: expect.any(String) });
  expect(sent[2]).not.toBe(sent[0]);
  await again;
  expect(requests).toHaveLength(3);
});
