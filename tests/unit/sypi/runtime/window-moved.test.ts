import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { connectRuntime } from "../../../../apps/sypi/src/runtime/connect.ts";
import { eventually } from "../../../helpers/eventually.ts";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).toReversed()) await step();
});

it("a window whose profile another window deletes follows the runtime to the fallback", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-window-moved-"));
  const stateDirectory = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspace);
  const app = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory: workspace,
    provider: {
      kind: "messages",
      label: "Offline moved",
      credentialReference: "moved-credential",
      modelReference: "moved-model",
      selection: { accountId: "moved-account", apiKey: "synthetic-key", model: "synthetic-model" },
      maxOutputTokens: 32,
      fetcher: () => Promise.reject(new Error("no model call expected")),
    },
  });
  const endpoint = { socketPath: app.socketPath, userCredentialPath: app.credentialPaths.user };
  const session = await connectRuntime(
    endpoint,
    workspace,
    createClientStore({ schedule: () => () => undefined }),
  );
  const other = await connectPrivateLocalService({
    socketPath: endpoint.socketPath,
    credentialPath: endpoint.userCredentialPath,
  });
  cleanup.push(async () => {
    await other.close();
    await session.close();
    await app.waitForActiveDispatches();
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const editor = session.admin.editor;
  const made = await editor.create("Doomed");
  if (!made.ok) throw new Error(made.reason);
  expect(await editor.activate(made.profile.id)).toEqual({ ok: true });
  expect(await editor.list()).toMatchObject({ active: made.profile.id });

  // Another window deletes the profile this window shows; nothing else tells this one.
  const reply = parseRpcEnvelope(
    await other.sendFrame(
      encodeRpcRequest("client.profile.delete", "delete", { profileId: made.profile.id }),
    ),
  );
  expect(reply).toMatchObject({ kind: "response", result: { deleted: true } });
  await eventually(async () => {
    const after = await editor.list();
    if (!after.ok) throw new Error(after.reason);
    expect(after.active).not.toBe(made.profile.id);
    expect(after.profiles.map((profile) => profile.id)).toContain(after.active);
  });
});
