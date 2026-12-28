import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { extract } from "tar";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createPluginClient } from "../../../../packages/client/src/plugin-client.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { portableContributionMode } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import { notification } from "../../../helpers/service-provider-rpc.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { makePluginFixtureWritable } from "../../../helpers/plugin-activation.ts";
import { peerExtensions } from "../../../../apps/sypi/src/runtime/extensions-peer.ts";
import { packageArchive } from "./extensions-fixture.ts";
import { promptControl } from "../../../../apps/sypi/src/runtime/prompts.ts";
import { openPluginSurface } from "../../../../apps/sypi/src/runtime/plugins.ts";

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
    content: [{ type: "output_text", text: "Done." }],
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
        text: "Done.",
      }) +
      frame("response.output_item.done", { response_id: "r", output_index: 0, item }) +
      frame("response.completed", {
        response_id: "r",
        response: { id: "r", status: "completed", output: [item] },
      }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
};

async function world() {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-ext-select-")));
  mkdirSync(join(root, "workspace"));
  mkdirSync(join(root, "state"), { mode: 0o700 });
  const application = await startPrivateRuntimeApplication({
    stateDirectory: join(root, "state"),
    workspaceDirectory: join(root, "workspace"),
    provider: {
      label: "Synthetic",
      credentialReference: "fixture-credential",
      modelReference: "fixture-model",
      selection: { accountId: "fixture-account", apiKey: "synthetic-key-0123456789", model: "m" },
      fetcher: async () => answer(),
    },
  });
  const connection = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
    clientInstanceId: "extensions-selection",
  });
  cleanups.push(async () => {
    await connection.close();
    await application.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  });
  const peer = createRemoteProfilePeer(connection);
  const first = await peer.openWorkspace();
  const copy = await peer.saveDraftAsCopy(first.runtime.profile.id, "second");
  if (copy.status === "conflict" || copy.status === "invalid") throw new Error("copy failed");
  const opened = await peer.selectProfile(copy.profile.id, { whileIdle: true });
  const profileId = opened.runtime.profile.id;
  await peer.loadDraft(profileId);
  const plugins = createPluginClient(connection, portableContributionMode);
  const surface = await openPluginSurface(
    plugins,
    opened.runtime.projection.identity,
    () => profileId,
  );
  cleanups.push(() => surface.close());
  const control = promptControl({
    connection,
    peer,
    profileId: () => profileId,
    sessionId: () => "",
    live: () => undefined,
    client: { withdraw: () => undefined },
    reread: async () => {},
  });
  /** A message sent as the composer sends it; resolves once the reply landed. */
  const send = async () => {
    const done = notification(connection, "runtime.session.terminal");
    const result = await control.send("hello");
    if (result.ok) await done;
    else done.catch(() => undefined);
    return result;
  };
  const archive = packageArchive(root, "1.0.0");
  return { root, peer, profileId, plugins, surface, send, archive };
}

it("a session keeps sending after a package is installed or removed through the manager", async () => {
  const { plugins, surface, peer, profileId, send, archive } = await world();
  const source = peerExtensions({
    plugins,
    contributions: surface.contributions,
    checkout: undefined,
    policy: () => ({ enableScope: "profile", settleMode: "drain", purgeOnRemove: false }),
    // The same refresh the connection hands the manager.
    refresh: async () => {
      await peer.discardDraft(profileId);
      await peer.loadDraft(profileId);
    },
  });
  expect(await send()).toEqual({ ok: true, submissionId: expect.any(String) });
  const reviewed = await source.review({ kind: "path", path: archive });
  if (!reviewed.ok) throw new Error(reviewed.reason);
  expect(await source.install(reviewed.review.token)).toEqual({ ok: true });
  expect(await send()).toEqual({ ok: true, submissionId: expect.any(String) });
  expect(await source.remove("clock")).toEqual({ ok: true });
  expect(await send()).toEqual({ ok: true, submissionId: expect.any(String) });
});

it("a send after a package changed behind the client's back reads the selection again and goes", async () => {
  const { plugins, send, archive } = await world();
  expect(await send()).toEqual({ ok: true, submissionId: expect.any(String) });
  // The package arrives by a route that never told this client (another window, a plugin command).
  const sha256 = `sha256:${createHash("sha256").update(readFileSync(archive)).digest("hex")}`;
  const reviewed = await plugins.reviewPlugin(archive, sha256);
  await plugins.approvePlugin(reviewed.reviewId);
  expect(await send()).toEqual({ ok: true, submissionId: expect.any(String) });
});

it("a plugin folder is packed, reviewed and installed", async () => {
  const { root, plugins, surface, archive } = await world();
  const folder = join(root, "plugin-folder");
  mkdirSync(folder);
  await extract({ file: archive, cwd: folder });
  renameSync(join(folder, "plugin-manifest.json"), join(folder, "sypi-plugin.json"));
  writeFileSync(
    join(folder, "package.json"),
    JSON.stringify({ type: "module", files: readdirSync(folder) }),
  );
  const source = peerExtensions({
    plugins,
    contributions: surface.contributions,
    checkout: undefined,
    policy: () => ({ enableScope: "profile", settleMode: "drain", purgeOnRemove: false }),
    refresh: async () => {},
  });
  const reviewed = await source.review({ kind: "path", path: folder });
  if (!reviewed.ok) throw new Error(reviewed.reason);
  expect(await source.install(reviewed.review.token)).toEqual({ ok: true });
});
