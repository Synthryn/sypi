import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { openPrivateProfileStore } from "../../../../packages/runtime/src/profiles/private-store.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { peerProfileEditor } from "../../../../apps/sypi/src/runtime/profile-editor-peer.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

/** A runtime serving one saved profile, and a way to open its editor as a separate client. */
async function world() {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-editor-moved-")));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  openPrivateProfileStore({ stateDirectory, workspaceDirectory }).create(
    { id: "profile", displayName: "Profile", revision: "saved", sections: {} },
    [],
  );
  const application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
  const connections: { close(): Promise<void> }[] = [];
  cleanups.push(async () => {
    await Promise.allSettled(connections.map((connection) => connection.close()));
    await application.close();
    rmSync(root, { recursive: true, force: true });
  });
  return async () => {
    const connection = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    connections.push(connection);
    const peer = createRemoteProfilePeer(connection);
    await peer.openWorkspace();
    await peer.selectProfile("profile");
    const editor = peerProfileEditor(peer, () => "profile");
    expect(await editor.open("profile")).toMatchObject({ ok: true });
    return editor;
  };
}

const packageIds = (packages: readonly { packageId: string }[] | undefined) =>
  packages?.map((entry) => entry.packageId).toSorted();

it("saves a package setting on top of what another client saved after this draft was read", async () => {
  const client = await world();
  const mine = await client();
  const other = await client();
  expect(await other.setPackage("profile", "o", "theirs", '{"n":1}')).toMatchObject({ ok: true });
  expect(await other.save("profile")).toMatchObject({ ok: true });

  const set = await mine.setPackage("profile", "o", "mine", '{"n":2}');
  expect(set.ok && packageIds(set.draft.packages)).toEqual(["mine", "theirs"]);
  expect(await mine.save("profile")).toMatchObject({ ok: true });
  const saved = await mine.savedPackages("profile");
  expect(saved.ok && packageIds(saved.packages)).toEqual(["mine", "theirs"]);
});

it("keeps unsaved edits and refuses the package setting when the saved profile moved", async () => {
  const client = await world();
  const mine = await client();
  const other = await client();
  expect(await mine.setInstructions("profile", "kept")).toMatchObject({ ok: true });
  expect(await other.setPackage("profile", "o", "theirs", '{"n":1}')).toMatchObject({ ok: true });
  expect(await other.save("profile")).toMatchObject({ ok: true });

  const set = await mine.setPackage("profile", "o", "mine", '{"n":2}');
  expect(set).toMatchObject({ ok: false, reason: expect.stringContaining("read back") });
  expect(await mine.open("profile")).toMatchObject({
    ok: true,
    draft: { dirty: true, instructions: "kept" },
  });
});

it("setting a package again replaces its earlier value rather than adding a second entry", async () => {
  const client = await world();
  const mine = await client();
  expect(await mine.setPackage("profile", "o", "mine", '{"n":1}')).toMatchObject({ ok: true });
  const set = await mine.setPackage("profile", "o", "mine", '{"n":2}');
  expect(set.ok && set.draft.packages).toEqual([
    { origin: "o", packageId: "mine", value: '{"n":2}' },
  ]);
  expect(await mine.save("profile")).toMatchObject({ ok: true });
  const saved = await mine.savedPackages("profile");
  expect(saved.ok && saved.packages).toEqual([
    { origin: "o", packageId: "mine", value: '{"n":2}' },
  ]);
});
