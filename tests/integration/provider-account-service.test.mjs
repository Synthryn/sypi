import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { startPrivateRuntimeApplication } from "../../packages/runtime/src/service/application.ts";
import { connectPrivateLocalService } from "../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../packages/protocol/src/rpc-envelope.ts";
import { CredentialStore } from "../../packages/runtime/src/providers/_shared/credentials.ts";
import { createServer } from "node:http";

const secret = "sentinel-profile-journal-secret-987654321";

void test("socket disconnect interrupts a pending login exchange before credential publication", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-auth-disconnect-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  let entered;
  let aborted;
  let release;
  const arrived = new Promise((resolve) => {
    entered = resolve;
  });
  const cancelled = new Promise((resolve) => {
    aborted = resolve;
  });
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const server = createServer((_request, response) => {
    entered();
    void gate.then(() =>
      response.end(
        JSON.stringify({
          access_token: secret,
          refresh_token: "refresh-disconnect-private",
          expires_in: 3600,
        }),
      ),
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const originalFetch = globalThis.fetch;
  let app;
  let connection;
  let next;
  try {
    globalThis.fetch = (url, init) => {
      assert.match(url instanceof Request ? url.url : String(url), /\/token$/);
      init.signal.addEventListener("abort", aborted, { once: true });
      return originalFetch(`http://127.0.0.1:${server.address().port}/token`, init);
    };
    app = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
    globalThis.fetch = originalFetch;
    connection = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
    });
    const peer = createRemoteProfilePeer(connection);
    await peer.openWorkspace();
    const login = await peer.providerAuth({
      action: "begin",
      account: {
        provider: "anthropic",
        accountId: "disconnect",
        model: "fixture-model",
        optionsJson: "",
      },
    });
    const state = new URL(login.challenge.url).searchParams.get("state");
    const pending = peer.providerAuth({
      action: "finish",
      loginId: login.challenge.loginId,
      code: `fixture-code#${state}`,
    });
    const refused = assert.rejects(pending);
    await arrived;
    await connection.close();
    connection = undefined;
    await cancelled;
    release();
    await refused;
    next = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
    });
    const fresh = createRemoteProfilePeer(next);
    await fresh.openWorkspace();
    assert.deepEqual((await fresh.providerAuth({ action: "list" })).accounts, []);
  } finally {
    globalThis.fetch = originalFetch;
    release();
    await next?.close();
    await connection?.close();
    await app?.close();
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
    rmSync(root, { recursive: true, force: true });
  }
});
void test("private user login persists opaque profile bindings without exporting or journaling secrets", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-auth-service-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const projections = [];
  const logs = [];
  const warning = (value) => logs.push(value.message);
  process.on("warning", warning);
  // Sign-in checks a pasted key against the provider's model listing before saving it.
  const keyChecks = [];
  const originalFetch = globalThis.fetch;
  let app;
  let connection;
  let modelConnection;
  try {
    globalThis.fetch = async (url, init) => {
      keyChecks.push({
        url: url instanceof Request ? url.url : String(url),
        authorization: new Headers(init?.headers).get("authorization"),
      });
      return Response.json({ data: [{ id: "fixture-model" }] });
    };
    app = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
    globalThis.fetch = originalFetch;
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
    // The key check comes first; the account's model listing may follow. Nothing else is fetched.
    assert.ok(keyChecks.length > 0);
    assert.equal(keyChecks[0].authorization, `Bearer ${secret}`);
    for (const check of keyChecks) assert.match(check.url, /\/models$/u);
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
        encodeRpcRequest("client.provider.auth", "unauthorized", { action: "list" }),
      ),
    );
    assert.ok("error" in denied);
    assert.equal(denied.error.code, -32001);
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
    globalThis.fetch = originalFetch;
    await modelConnection?.close();
    await connection?.close();
    await app?.close();
    process.off("warning", warning);
    rmSync(root, { recursive: true, force: true });
  }
});

for (const reflected of ["access-private-socket-7654321", "refresh-private-socket-1234567"]) {
  void test(`assembled ${reflected.startsWith("access") ? "access" : "refresh"} token never reaches socket transcript or journal`, async () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-auth-projection-"));
    const stateDirectory = join(root, "state");
    const workspaceDirectory = join(root, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    new CredentialStore(stateDirectory, workspaceDirectory).save(
      {
        provider: "anthropic",
        accountId: "projection",
        model: "fixture-model",
        kind: "messages",
        optionsJson: '{"messages":{"maxOutputTokens":64}}',
      },
      {
        type: "oauth",
        accessToken: "access-private-socket-7654321",
        refreshToken: "refresh-private-socket-1234567",
        expiresAt: Date.now() + 3600_000,
      },
    );
    let text = "permitted response";
    let sends = 0;
    const originalFetch = globalThis.fetch;
    let app;
    let connection;
    const projections = [];
    try {
      globalThis.fetch = async (url) => {
        // The account also lists its models at start; only the turns are counted.
        if (new URL(url).pathname === "/v1/messages") sends++;
        const chunks = [text.slice(0, 9), text.slice(9)];
        const events = [
          {
            type: "message_start",
            message: {
              id: "fixture",
              type: "message",
              role: "assistant",
              model: "fixture-model",
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 1, output_tokens: 0 },
            },
          },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          ...chunks.map((value) => ({
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: value },
          })),
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn", stop_sequence: null },
            usage: { output_tokens: 1 },
          },
          { type: "message_stop" },
        ];
        return new Response(
          events
            .map(
              (value) =>
                `event: ${value.type}\ndata: ${JSON.stringify(value).replaceAll("a", "\\u0061")}\n\n`,
            )
            .join(""),
          { headers: { "content-type": "text/event-stream" } },
        );
      };
      app = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
      globalThis.fetch = originalFetch;
      connection = await connectPrivateLocalService({
        socketPath: app.socketPath,
        credentialPath: app.credentialPaths.user,
      });
      connection.onFrame((frame) => projections.push(Buffer.from(frame).toString()));
      const peer = createRemoteProfilePeer(connection);
      await peer.openWorkspace();
      const created = await peer.createProfile("Projection");
      assert.equal(created.status, "created");
      const profileId = created.profile.id;
      await peer.selectProfile(profileId);
      await peer.loadDraft(profileId);
      const [binding] = await peer.listProviderBindings();
      await peer.selectProviderBinding(
        profileId,
        binding.credentialReference,
        binding.modelReference,
      );
      assert.equal((await peer.saveDraft(profileId)).status, "saved");
      await peer.selectProfile(profileId);
      for (const [sequenceId, value] of [
        ["benign", "permitted response"],
        ["reflection", reflected],
      ]) {
        text = value;
        const opened = parseRpcEnvelope(
          await connection.sendFrame(
            encodeRpcRequest("client.runtime.open", `open-${sequenceId}`, {}),
          ),
        );
        assert.ok("result" in opened, JSON.stringify(opened));
        let dispose;
        const terminal = new Promise((resolve) => {
          dispose = connection.onFrame((frame) => {
            const envelope = parseRpcEnvelope(frame);
            if (envelope.kind === "notification" && envelope.method === "runtime.session.terminal")
              resolve(envelope.params);
          });
        });
        const submitted = parseRpcEnvelope(
          await connection.sendFrame(
            encodeRpcRequest("client.session.submit", `submit-${sequenceId}`, {
              sequenceId,
              payload: { text: "Show a response." },
              selectionRevision: opened.result.selectionRevision,
            }),
          ),
        );
        assert.ok("result" in submitted, JSON.stringify(submitted));
        await terminal;
        dispose();
      }
      assert.equal(sends, 2);
      const snapshot = await peer.openWorkspace();
      projections.push(JSON.stringify(snapshot));
      assert.ok(projections.join("\n").includes("permitted response"));
      assert.ok(!projections.join("\n").includes(reflected));
      await connection.close();
      connection = undefined;
      await app.close();
      app = undefined;
      function scan(directory) {
        for (const entry of readdirSync(directory, { withFileTypes: true })) {
          const path = join(directory, entry.name);
          if (entry.isDirectory()) scan(path);
          else if (relative(stateDirectory, path) !== join("auth", "auth.json"))
            assert.ok(!readFileSync(path).includes(Buffer.from(reflected)), entry.name);
        }
      }
      scan(stateDirectory);
    } finally {
      globalThis.fetch = originalFetch;
      await connection?.close();
      await app?.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
}
