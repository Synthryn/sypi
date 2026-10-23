import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { startPrivateRuntimeApplication } from "../../packages/runtime/src/service/application.ts";
import { connectPrivateLocalService } from "../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../packages/protocol/src/rpc-envelope.ts";

const secret = "sentinel-profile-journal-secret-987654321";
test("private user login persists opaque profile bindings without exporting or journaling secrets", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-auth-service-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const projections = [];
  const logs = [];
  const warning = (value) => logs.push(value.message);
  process.on("warning", warning);
  let app;
  let connection;
  let modelConnection;
  try {
    app = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
    connection = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
    });
    const peer = createRemoteProfilePeer({
      ...connection,
      async sendFrame(frame) {
        const response = await connection.sendFrame(frame);
        projections.push(Buffer.from(response).toString("utf8"));
        return response;
      },
    });
    await peer.openWorkspace();
    const profile = await peer.createProfile("Login fixture");
    assert.equal(profile.status, "created");
    const profileId = profile.profile.id;
    await peer.selectProfile(profileId);
    await peer.loadDraft(profileId);
    assert.deepEqual(await peer.listProviderBindings(), []);
    const account = {
      provider: "responses",
      accountId: "fixture-account",
      model: "fixture-model",
      optionsJson: "",
    };
    const result = await peer.providerAuth({ action: "api-key", account, apiKey: secret });
    assert.equal(result.accounts.length, 1);
    assert.equal(result.accounts[0].billing, "API billing");
    const [binding] = await peer.listProviderBindings();
    assert.match(binding.credentialReference, /^credential-[a-f0-9-]{36}$/u);
    await peer.selectProviderBinding(
      profileId,
      binding.credentialReference,
      binding.modelReference,
    );
    assert.equal((await peer.saveDraft(profileId)).status, "saved");
    const exported = await peer.exportProfile(profileId);
    assert.ok(!JSON.stringify(exported).includes(secret));
    assert.ok(!JSON.stringify(exported).includes(binding.credentialReference));
    const selected = await peer.selectProfile(profileId);
    assert.equal(selected.nextDestination.status, "configured");
    // Model principals cannot read account status or inject a key through the user route.
    modelConnection = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.model,
    });
    const denied = parseRpcEnvelope(
      await modelConnection.sendFrame(
        encodeRpcRequest("unauthorized", "client.provider.auth", { action: "list" }),
      ),
    );
    assert.ok("error" in denied);
    assert.ok(!JSON.stringify(denied).includes(secret));
    await peer.providerAuth({ action: "logout", credentialId: binding.credentialReference });
    assert.deepEqual(await peer.listProviderBindings(), []);
    const afterLogout = await peer.selectProfile(profileId);
    assert.equal(afterLogout.nextDestination.status, "unavailable");
    assert.ok(!projections.join("\n").includes(secret));
    await modelConnection.close();
    modelConnection = undefined;
    await connection.close();
    connection = undefined;
    await app.close();
    app = undefined;
    function scan(directory) {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) scan(path);
        else if (relative(stateDirectory, path) !== join("auth", "auth.json"))
          assert.ok(
            !readFileSync(path).includes(Buffer.from(secret)),
            `secret escaped auth file into ${entry.name}`,
          );
      }
    }
    scan(stateDirectory);
    assert.ok(!logs.join("\n").includes(secret));
    // Reopening does not recover a logged-out credential or borrow another account.
    app = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
    connection = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
    });
    const reopened = createRemoteProfilePeer(connection);
    await reopened.openWorkspace();
    assert.deepEqual(await reopened.listProviderBindings(), []);
    assert.equal((await reopened.selectProfile(profileId)).nextDestination.status, "unavailable");
  } finally {
    await modelConnection?.close();
    await connection?.close();
    await app?.close();
    process.off("warning", warning);
    rmSync(root, { recursive: true, force: true });
  }
});
