import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  type RemoteWorkspaceSnapshot,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import { parseRpcEnvelope } from "../../../../packages/protocol/src/rpc-envelope.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { peerProfileEditor } from "../../../../apps/sypi/src/runtime/profile-editor-peer.ts";
import { adoptingSelection } from "../../../../apps/sypi/src/runtime/session-switch.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { gate } from "../features/onboarding/harness.tsx";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

/**
 * A real runtime whose `client.profile.select` replies wait for `release`: a call issued meanwhile
 * supersedes the select. `methods` lists every request the app sent, in order.
 */
async function world() {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-use-stale-")));
  mkdirSync(join(root, "workspace"));
  mkdirSync(join(root, "state"), { mode: 0o700 });
  const application = await startPrivateRuntimeApplication({
    stateDirectory: join(root, "state"),
    workspaceDirectory: join(root, "workspace"),
  });
  const real = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
    clientInstanceId: "profile-use-stale",
  });
  cleanups.push(async () => {
    await real.close();
    await application.close();
    rmSync(root, { recursive: true, force: true });
  });
  const methods: string[] = [];
  const held = gate();
  const selectSent = gate();
  const connection: PrivateLocalConnection = {
    ...real,
    async sendFrame(frame) {
      const envelope = parseRpcEnvelope(frame);
      const method = envelope.kind === "request" ? envelope.method : "";
      methods.push(method);
      const reply = await real.sendFrame(frame);
      if (method === "client.profile.select" && methods.indexOf(method) === methods.length - 1) {
        selectSent.resolve();
        await held.promise;
      }
      return reply;
    },
  };
  const peer = createRemoteProfilePeer(connection);
  let served: RemoteWorkspaceSnapshot = await peer.openWorkspace();
  const adopt = async (arrival: RemoteWorkspaceSnapshot): Promise<void> => {
    served = arrival;
  };
  const store = createClientStore();
  const app = adoptingSelection(peer, adopt, store);
  const editor = peerProfileEditor(app, () => served.runtime.profile.id);
  const made = await editor.create("Bound");
  if (!made.ok) throw new Error(made.reason);
  return {
    peer,
    editor,
    bound: made.profile.id,
    boot: served.runtime.profile.id,
    served: () => served.runtime.profile.id,
    held: async () => (await peer.openWorkspace()).runtime,
    shown: () => store.get().activeSessionId,
    selects: () => methods.filter((method) => method === "client.profile.select").length,
    selectSent: selectSent.promise,
    release: held.resolve,
  };
}

it("a Use whose reply an editor open superseded is not sent again and serves the profile", async () => {
  const w = await world();
  const use = w.editor.activate(w.bound);
  await w.selectSent;
  await w.editor.open(w.bound);
  w.release();
  await expect(use).resolves.toEqual({ ok: true });
  expect(w.selects()).toBe(1);
  expect(w.served()).toBe(w.bound);
});

it("a Use the runtime did not keep says so in plain words and shows what it serves", async () => {
  const w = await world();
  const use = w.editor.activate(w.bound);
  await w.selectSent;
  // Another client switches back before this Use is answered: the runtime serves the boot profile.
  await w.peer.selectProfile(w.boot);
  w.release();
  await expect(use).resolves.toEqual({
    ok: false,
    reason: "the profile kept changing while it was switched; press Use again",
  });
  const held = await w.held();
  expect(held.profile.id).toBe(w.boot);
  expect(w.served()).toBe(held.profile.id);
  expect(w.shown()).toBe(held.projection.identity.sessionId);
});
