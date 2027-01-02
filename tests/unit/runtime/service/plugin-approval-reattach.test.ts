import { expect, it, vi } from "vitest";
import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";
import { withShortStateDirectory } from "../../../helpers/plugin-activation.ts";
import { notification } from "../../../helpers/service-provider-rpc.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  type PluginApproval,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import { encodeRpcRequest } from "../../../../packages/protocol/src/rpc-envelope.ts";
import { openPrivateProfileStore } from "../../../../packages/runtime/src/profiles/private-store.ts";
import { workspaceProfileSelection } from "../../../../packages/runtime/src/profiles/workspace-selection.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { HostToolRegistry } from "../../../../packages/runtime/src/host-tools/registry.ts";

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
        : [
            { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
            { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Done." } },
            { type: "content_block_stop", index: 0 },
          ]),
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

/** A saved, selected profile whose one tool is the managed package's. */
function selectPackageProfile(appState: string, workspace: string): void {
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
}

const provider = () => ({
  kind: "messages" as const,
  label: "Offline",
  credentialReference: "credential",
  modelReference: "model",
  selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
  maxOutputTokens: 32,
  fetcher: toolCallingModel("Inspect"),
});

it("a client that attaches while a package tool waits for approval is asked it again", async () => {
  await managedFixture(
    async ({ artifactPath, sha256, workspace }) => {
      await withShortStateDirectory("sypi-reattach-", async (appState) => {
        selectPackageProfile(appState, workspace);
        const app = await startPrivateRuntimeApplication({
          stateDirectory: appState,
          workspaceDirectory: workspace,
          provider: provider(),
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
      });
    },
    false,
    false,
    true,
    true,
  );
});

it("revoking a permission denies a package tool that waits, in its window and for later ones", async () => {
  await managedFixture(
    async ({ artifactPath, sha256, workspace }) => {
      await withShortStateDirectory("sypi-reattach-", async (appState) => {
        selectPackageProfile(appState, workspace);
        const app = await startPrivateRuntimeApplication({
          stateDirectory: appState,
          workspaceDirectory: workspace,
          provider: provider(),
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
          const peer = createRemoteProfilePeer(first);
          if (!peer.reviewPlugin || !peer.approvePlugin)
            throw new Error("plugin management unavailable");
          await peer.openWorkspace();
          await peer.approvePlugin((await peer.reviewPlugin(artifactPath, sha256)).reviewId);
          const waiting = new Promise<PluginApproval>((resolve) => {
            peer.onPluginApproval(resolve);
          });
          const opened = await peer.openWorkspace();
          const terminal = notification(first, "runtime.session.terminal");
          await first.sendFrame(
            encodeRpcRequest("client.session.submit", "submit", {
              sequenceId: "inspect",
              selectionRevision: opened.runtime.selectionRevision,
              payload: { text: "Use the inspect tool" },
            }),
          );
          const { approvalId, ...rest } = await waiting;
          const resolved = notification(first, "runtime.plugin.approval.resolved");
          const listed = await peer.listProfileGrants("profile");
          const grant = listed.grants.find((item) => item.status === "active");
          if (!grant) throw new Error("the package has no permission to revoke");
          await peer.revokeProfileGrant(listed, grant);
          expect(await resolved).toMatchObject({
            params: { approval: { approvalId }, decision: "denied" },
          });
          await expect(
            peer.decidePluginApproval({ approvalId, ...rest }, "allow-once"),
          ).rejects.toThrow("could not commit");
          await terminal;
          second = await connect("second");
          const secondPeer = createRemoteProfilePeer(second);
          const asked: PluginApproval[] = [];
          secondPeer.onPluginApproval((approval) => asked.push(approval));
          await secondPeer.openWorkspace();
          expect(asked).toEqual([]);
        } finally {
          await first.close();
          await second?.close();
          await app.close();
        }
      });
    },
    false,
    false,
    true,
    true,
  );
});

/** A package tool waits for approval, the only client leaves, and `check` watches the runtime. */
async function leaveWhileWaiting(
  approvalUnattendedMs: number,
  check: (ctx: {
    app: Awaited<ReturnType<typeof startPrivateRuntimeApplication>>;
    /** "idle" once the runtime has said it may exit, "alive" until then. */
    state: () => Promise<"idle" | "alive">;
    original: PluginApproval;
    connect: (id: string) => ReturnType<typeof connectPrivateLocalService>;
  }) => Promise<void>,
): Promise<void> {
  await managedFixture(
    async ({ artifactPath, sha256, workspace }) => {
      await withShortStateDirectory("sypi-reattach-", async (appState) => {
        selectPackageProfile(appState, workspace);
        const app = await startPrivateRuntimeApplication({
          stateDirectory: appState,
          workspaceDirectory: workspace,
          provider: provider(),
          idleTimeoutMs: 100,
          approvalUnattendedMs,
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
          const original = await waiting;
          const idle = app.waitForIdle().then(() => "idle" as const);
          // The idle and unattended timers run on a clock the test drives.
          vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
          const detached = new Promise<void>((resolve) => {
            const closed: (this: HostToolRegistry, connectionId: string) => void = Reflect.get(
              HostToolRegistry.prototype,
              "connectionClosed",
            );
            vi.spyOn(HostToolRegistry.prototype, "connectionClosed").mockImplementationOnce(
              function (this: HostToolRegistry, connectionId) {
                closed.call(this, connectionId);
                resolve();
              },
            );
          });
          await first.close();
          await detached;
          await check({
            app,
            state: () => Promise.race([idle, Promise.resolve("alive" as const)]),
            original,
            connect,
          });
          await app.stopActiveWork();
        } finally {
          vi.useRealTimers();
          vi.restoreAllMocks();
          await first.close();
          await app.close();
        }
      });
    },
    false,
    false,
    true,
    true,
  );
}

it("a package tool waiting for approval outlives the client and the idle timeout for the unattended window, then the runtime exits", async () => {
  await leaveWhileWaiting(1500, async ({ state }) => {
    // The idle timeout (100 ms) passes while the window (1.5 s) still holds the run.
    await vi.advanceTimersByTimeAsync(1599);
    expect(await state()).toBe("alive");
    await vi.advanceTimersByTimeAsync(1);
    expect(await state()).toBe("idle");
  });
});

it("a client that returns inside the unattended window is shown the pending approval again", async () => {
  await leaveWhileWaiting(1500, async ({ state, original, connect }) => {
    await vi.advanceTimersByTimeAsync(600);
    expect(await state()).toBe("alive");
    vi.useRealTimers();
    const second = await connect("second");
    try {
      const peer = createRemoteProfilePeer(second);
      const replayed = new Promise<PluginApproval>((resolve) => peer.onPluginApproval(resolve));
      await peer.openWorkspace();
      expect((await replayed).approvalId).toBe(original.approvalId);
    } finally {
      await second.close();
    }
  });
});

it("a window of 0 waits for the approval for ever", async () => {
  await leaveWhileWaiting(0, async ({ state }) => {
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await state()).toBe("alive");
  });
});
