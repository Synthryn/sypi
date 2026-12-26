import { builtArtifact } from "../../../tests/helpers/built-artifact.ts";
import { version } from "../../../packages/runtime/src/package-version.ts";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { startPrivateRuntimeApplication } from "../../../packages/runtime/src/service/application.ts";
import { portableContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";
import { connectPrivateLocalService } from "../../../packages/client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  type PluginApproval,
} from "../../../packages/client/src/remote-profile-peer.ts";
import { privateRuntimeCommandApproval } from "../../../packages/client/src/remote-profile-peer/approval-wire.ts";
import { createPluginClient } from "../../../packages/client/src/plugin-client.ts";
import { parseContextConsent } from "../../../packages/client/src/context.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../packages/protocol/src/session-contract.ts";
import { notification, object, result } from "../../../tests/helpers/service-provider-rpc.ts";
import { makePluginFixtureWritable } from "../../../tests/helpers/plugin-activation.ts";
import { openPrivateProfileStore } from "../../../packages/runtime/src/profiles/private-store.ts";

it("installed notifications consent to a host destination, dedup real approval publications and deliver compaction waiting", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-notification-host-")));
  mkdirSync(join(root, "workspace"));
  mkdirSync(join(root, "state"), { mode: 0o700 });
  const received: Record<string, unknown>[] = [];
  const authorizations: (string | undefined)[] = [];
  let receivedNotice: (() => void) | undefined;
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      body += chunk;
    });
    req.on("end", () => {
      authorizations.push(req.headers.authorization);
      received.push(JSON.parse(body) as Record<string, unknown>);
      res.end("ok");
      receivedNotice?.();
    });
  });
  await new Promise<void>((settle) => server.listen(0, "127.0.0.1", settle));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture listener unavailable");
  let calls = 0;
  const app = await startPrivateRuntimeApplication({
    stateDirectory: join(root, "state"),
    workspaceDirectory: join(root, "workspace"),
    commandPolicy: { grants: [] },
    provider: {
      kind: "chat-completions",
      label: "Offline",
      credentialReference: "fixture-credential",
      modelReference: "fixture-model",
      selection: { accountId: "fixture", apiKey: "synthetic-secret", model: "fixture" },
      contextLimits: {
        contextWindow: 30000,
        maxInputTokens: null,
        maxOutputTokens: null,
        source: "fixture",
      },
      fetcher: async () => {
        calls++;
        const choice =
          calls === 1
            ? {
                delta: {
                  role: "assistant",
                  tool_calls: [
                    {
                      index: 0,
                      id: "command",
                      type: "function",
                      function: {
                        name: "command",
                        arguments: JSON.stringify({
                          executable: realpathSync(process.execPath),
                          argv: ["--version"],
                          cwd: ".",
                          why: "Check version",
                        }),
                      },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              }
            : {
                // Numbered, so the turn's loop guard does not take the long reply for a repeat.
                delta: {
                  role: "assistant",
                  content: Array.from({ length: 500 }, (_, i) => `Older fact ${i}. `).join(""),
                },
                finish_reason: "stop",
              };
        return new Response(
          `data: ${JSON.stringify({ id: "reply", object: "chat.completion.chunk", created: 1, model: "fixture", choices: [{ index: 0, ...choice }] })}\n\ndata: [DONE]\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    },
  });
  const connection = await connectPrivateLocalService({
    socketPath: app.socketPath,
    credentialPath: app.credentialPaths.user,
    clientInstanceId: "notification-user",
  });
  const peer = createRemoteProfilePeer(connection);
  const plugins = createPluginClient(connection, portableContributionMode);
  let serial = 0;
  const rpc = async (method: string, params: ControlObject = {}) =>
    result(
      parseRpcEnvelope(await connection.sendFrame(encodeRpcRequest(method, ++serial, params))),
    );
  let unsubscribe: (() => Promise<void>) | undefined;
  let pendingApproval!: (approval: PluginApproval) => void;
  const detach = peer.onPluginApproval((approval) => pendingApproval(approval));
  let duplicate!: () => void;
  const duplicated = new Promise<void>((settle) => {
    duplicate = settle;
  });
  try {
    const setDestination = peer.setNetworkDestination?.bind(peer);
    if (!setDestination) throw new Error("destination methods unavailable");
    const destination = (
      await setDestination({
        id: "alerts",
        url: `http://127.0.0.1:${address.port}/alerts`,
        method: "POST",
        allowPrivateAddresses: true,
        loopbackDevelopment: true,
        credentialReference: "fixture-credential",
      })
    )[0];
    if (!destination) throw new Error("destination missing");
    await peer.openWorkspace();
    const artifact = builtArtifact(
      resolve(`plugins/notifications/sypi-notifications-${version()}.tgz`),
    );
    const review = object(
      await rpc("client.plugins.review", {
        artifactPath: artifact,
        sha256: `sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`,
      }),
    );
    if (typeof review["reviewId"] !== "string") throw new Error("review identity missing");
    await plugins.approvePlugin(review["reviewId"]);
    const opened = await peer.openWorkspace();
    const profileId = opened.runtime.profile.id;
    unsubscribe = await plugins.subscribeContributions(
      {
        attachmentId: "notifications",
        identity: opened.runtime.projection.identity,
        afterCursor: "0",
      },
      (replacement) => {
        if (JSON.stringify(replacement.snapshot.deliveries).includes("Delivery duplicate"))
          duplicate();
      },
      (error) => {
        throw error;
      },
    );
    const snapshot = await plugins.contributionSnapshot("notifications");
    const command = snapshot.snapshot.records.find(
      (record) => record.state === "eligible" && record.descriptor.kind === "command",
    );
    if (!command) throw new Error("notification command unavailable");
    await plugins.invokePluginCommand({
      attachmentId: "notifications",
      command: { registrationId: command.registrationId, expectedRevision: command.revision },
      submissionId: "preferences",
      profileId,
      expectedConfigRevision: snapshot.snapshot.configRevision,
      arguments: {
        preferences: {
          revision: "preferences",
          profileId,
          triggers: ["approval.waiting", "run.blocked", "compaction.waiting"],
          channels: ["external"],
          priority: "normal",
          quietHours: null,
          externalDestinationId: destination.id,
          destinations: [
            { id: destination.id, revision: destination.revision, adapter: "webhook" },
          ],
        },
      },
    });
    const approval = new Promise<PluginApproval>((settle) => {
      pendingApproval = settle;
    });
    const blocked = notification(connection, "runtime.command.approval.pending");
    const terminal = notification(connection, "runtime.session.terminal");
    const current = object(await rpc("client.runtime.open"));
    expect(
      await rpc("client.session.submit", {
        sequenceId: "blocked",
        selectionRevision: current["selectionRevision"],
        payload: { text: "Request the version check" },
      }),
    ).toMatchObject({ status: "admitted" });
    const commandPending = await Promise.race([
      blocked,
      terminal.then((value) => {
        throw new Error(
          `Command ended before approval; calls=${calls}; status=${JSON.stringify((value.params as ControlObject)["status"])}`,
        );
      }),
    ]);
    const externalConsent = await approval;
    expect(received).toEqual([]);
    expect(externalConsent.selector.destinationId).toBe(destination.id);
    const store = openPrivateProfileStore({
      stateDirectory: join(root, "state"),
      workspaceDirectory: join(root, "workspace"),
    });
    const originalProfile = store.listProfiles().find((profile) => profile.id === profileId);
    if (!originalProfile) throw new Error("Profile missing");
    expect(
      store.save(
        {
          ...originalProfile,
          sections: {
            ...originalProfile.sections,
            authReferences: {
              local: { credentialReference: "edited-reference", modelReference: "fixture-model" },
            },
          },
        },
        [],
      ),
    ).toEqual([]);
    await peer.decidePluginApproval(externalConsent, "allow-once");
    await duplicated;
    expect(received).toHaveLength(1);
    expect(authorizations).toEqual(["Bearer synthetic-secret"]);
    expect(store.save(originalProfile, [])).toEqual([]);
    expect(received[0]).toMatchObject({ event: "approval.waiting", priority: "high" });
    const commandRequest = privateRuntimeCommandApproval(commandPending.params);
    if (!commandRequest) throw new Error("command approval missing");
    await peer.decideCommandApproval(
      {
        approvalId: commandRequest.approvalId,
        callId: commandRequest.callId,
        execution: commandRequest.execution,
        binding: commandRequest.bindings.decision,
      },
      "deny",
    );
    await terminal;
    await peer.setContextSettings(profileId, {
      updates: { warningThreshold: 1, keepRecentTokens: 0 },
    });
    const compactionPending = notification(connection, "runtime.context.consent.pending");
    const secondTerminal = notification(connection, "runtime.session.terminal");
    const secondApproval = new Promise<PluginApproval>((settle) => {
      pendingApproval = settle;
    });
    const delivered = new Promise<void>((settle) => {
      receivedNotice = settle;
    });
    const next = object(await rpc("client.runtime.open"));
    await rpc("client.session.submit", {
      sequenceId: "compaction",
      selectionRevision: next["selectionRevision"],
      payload: { text: "Continue" },
    });
    const compaction = parseContextConsent((await compactionPending).params);
    await peer.decidePluginApproval(await secondApproval, "allow-once");
    await delivered;
    expect(received).toHaveLength(2);
    expect(received[1]).toMatchObject({
      event: "compaction.waiting",
      title: "Compaction requested",
    });
    await peer.decideContextConsent(compaction.target, "decline");
    await secondTerminal;
  } finally {
    detach();
    await unsubscribe?.();
    await connection.close();
    await app.close();
    server.closeAllConnections();
    await new Promise<void>((settle, reject) =>
      server.close((error) => {
        if (error) reject(error);
        else settle();
      }),
    );
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
});
