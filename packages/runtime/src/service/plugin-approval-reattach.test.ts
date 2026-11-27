import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { managedFixture } from "../../../../tests/helpers/plugin-management-fixture.ts";
import { notification } from "../../../../tests/helpers/service-provider-rpc.ts";
import { connectPrivateLocalService } from "../../../client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  type PluginApproval,
} from "../../../client/src/remote-profile-peer.ts";
import { encodeRpcRequest } from "../../../protocol/src/rpc-envelope.ts";
import { openPrivateProfileStore } from "../profiles/private-store.ts";
import { workspaceProfileSelection } from "../profiles/workspace-selection.ts";
import { startPrivateRuntimeApplication } from "./application.ts";

/** A model that calls the package tool once, then ends its turn. */
function toolCallingModel(toolDescription: string): typeof fetch {
  let requests = 0;
  return async (_url, init) => {
    const body = JSON.parse(init?.body as string) as {
      tools: { name: string; description: string }[];
    };
    const tool = body.tools.find((item) => item.description === toolDescription);
    const calls = ++requests % 2 === 1;
    const events = [
      {
        type: "message_start",
        message: {
          id: "message",
          type: "message",
          role: "assistant",
          model: "synthetic-model",
          content: [],
          usage: { input_tokens: 1, output_tokens: 0 },
        },
      },
      ...(calls
        ? [
            {
              type: "content_block_start",
              index: 0,
              content_block: { type: "tool_use", id: "call", name: tool?.name, input: {} },
            },
            {
              type: "content_block_delta",
              index: 0,
              delta: { type: "input_json_delta", partial_json: "{}" },
            },
            { type: "content_block_stop", index: 0 },
          ]
        : []),
      {
        type: "message_delta",
        delta: { stop_reason: calls ? "tool_use" : "end_turn", stop_sequence: null },
        usage: { output_tokens: 1 },
      },
      { type: "message_stop" },
    ];
    return new Response(
      events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
      { headers: { "content-type": "text/event-stream" } },
    );
  };
}

it("a client that attaches while a package tool waits for approval is asked it again", async () => {
  await managedFixture(
    async ({ artifactPath, sha256, workspace, stateDirectory }) => {
      const appState = join(stateDirectory, "reattach-runtime");
      mkdirSync(appState, { mode: 0o700 });
      const store = openPrivateProfileStore({
        stateDirectory: appState,
        workspaceDirectory: workspace,
      });
      expect(
        store.create(
          {
            id: "profile",
            displayName: "profile",
            revision: "saved",
            sections: {
              authReferences: {
                local: { credentialReference: "credential", modelReference: "model" },
              },
              pluginConfiguration: {
                local: {
                  hostPackages: [{ origin: "fixture", packageId: "managed", enabled: true }],
                  hostSelections: {
                    loop: { kind: "core" },
                    tools: [{ origin: "fixture", packageId: "managed", contributionId: "inspect" }],
                  },
                },
              },
            },
          },
          [],
        ),
      ).toEqual([]);
      workspaceProfileSelection(appState, workspace).remember("profile");
      const app = await startPrivateRuntimeApplication({
        stateDirectory: appState,
        workspaceDirectory: workspace,
        provider: {
          kind: "messages",
          label: "Offline",
          credentialReference: "credential",
          modelReference: "model",
          selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
          maxOutputTokens: 32,
          fetcher: toolCallingModel("Inspect"),
        },
      });
      const connect = (clientInstanceId: string) =>
        connectPrivateLocalService({
          socketPath: app.socketPath,
          credentialPath: app.credentialPaths.user,
          clientInstanceId,
        });
      const first = await connect("first");
      let second: Awaited<ReturnType<typeof connect>> | undefined;
      try {
        const firstPeer = createRemoteProfilePeer(first);
        if (!firstPeer.reviewPlugin || !firstPeer.approvePlugin)
          throw new Error("plugin management unavailable");
        await firstPeer.openWorkspace();
        await firstPeer.approvePlugin(
          (await firstPeer.reviewPlugin(artifactPath, sha256)).reviewId,
        );
        const waiting = new Promise<PluginApproval>((resolve) => {
          firstPeer.onPluginApproval(resolve);
        });
        const opened = await firstPeer.openWorkspace();
        const terminal = notification(first, "runtime.session.terminal");
        await first.sendFrame(
          encodeRpcRequest("client.session.submit", "submit", {
            sequenceId: "inspect",
            selectionRevision: opened.runtime.selectionRevision,
            payload: { text: "Use the inspect tool" },
          }),
        );
        const original = await waiting;

        // The first client never answers; a second one attaches afterwards and must be shown it.
        second = await connect("second");
        const secondPeer = createRemoteProfilePeer(second);
        const replayed = new Promise<PluginApproval>((resolve) => {
          secondPeer.onPluginApproval(resolve);
        });
        await secondPeer.openWorkspace();
        const again = await replayed;
        expect(again.approvalId).toBe(original.approvalId);
        await secondPeer.decidePluginApproval(again, "allow-once");
        expect(await terminal).toMatchObject({ params: { status: "completed" } });
      } finally {
        await first.close();
        await second?.close();
        await app.close();
      }
    },
    false,
    false,
    true,
    true,
  );
}, 60000);

it("a runtime whose last client leaves a package tool waiting for approval exits on its idle timeout", async () => {
  await managedFixture(
    async ({ artifactPath, sha256, workspace, stateDirectory }) => {
      const appState = join(stateDirectory, "reattach-runtime");
      mkdirSync(appState, { mode: 0o700 });
      const store = openPrivateProfileStore({
        stateDirectory: appState,
        workspaceDirectory: workspace,
      });
      expect(
        store.create(
          {
            id: "profile",
            displayName: "profile",
            revision: "saved",
            sections: {
              authReferences: {
                local: { credentialReference: "credential", modelReference: "model" },
              },
              pluginConfiguration: {
                local: {
                  hostPackages: [{ origin: "fixture", packageId: "managed", enabled: true }],
                  hostSelections: {
                    loop: { kind: "core" },
                    tools: [{ origin: "fixture", packageId: "managed", contributionId: "inspect" }],
                  },
                },
              },
            },
          },
          [],
        ),
      ).toEqual([]);
      workspaceProfileSelection(appState, workspace).remember("profile");
      const app = await startPrivateRuntimeApplication({
        stateDirectory: appState,
        workspaceDirectory: workspace,
        provider: {
          kind: "messages",
          label: "Offline",
          credentialReference: "credential",
          modelReference: "model",
          selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
          maxOutputTokens: 32,
          fetcher: toolCallingModel("Inspect"),
        },
        idleTimeoutMs: 100,
      });
      const connect = (clientInstanceId: string) =>
        connectPrivateLocalService({
          socketPath: app.socketPath,
          credentialPath: app.credentialPaths.user,
          clientInstanceId,
        });
      const first = await connect("first");
      try {
        const firstPeer = createRemoteProfilePeer(first);
        if (!firstPeer.reviewPlugin || !firstPeer.approvePlugin)
          throw new Error("plugin management unavailable");
        await firstPeer.openWorkspace();
        await firstPeer.approvePlugin(
          (await firstPeer.reviewPlugin(artifactPath, sha256)).reviewId,
        );
        const waiting = new Promise<PluginApproval>((resolve) => {
          firstPeer.onPluginApproval(resolve);
        });
        const opened = await firstPeer.openWorkspace();
        await first.sendFrame(
          encodeRpcRequest("client.session.submit", "submit", {
            sequenceId: "inspect",
            selectionRevision: opened.runtime.selectionRevision,
            payload: { text: "Use the inspect tool" },
          }),
        );
        await waiting;
        const idle = app.waitForIdle().then(() => "idle" as const);
        await first.close();
        const outcome = await Promise.race([
          idle,
          new Promise<"alive">((resolve) => setTimeout(() => resolve("alive"), 5000)),
        ]);
        // The package host is running and its call waits for a person who left.
        expect(outcome).toBe("idle");
        await app.stopActiveWork();
      } finally {
        await first.close();
        await app.close();
      }
    },
    false,
    false,
    true,
    true,
  );
}, 60000);
