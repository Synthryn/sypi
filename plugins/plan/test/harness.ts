import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, vi } from "vitest";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeSnapshot } from "../../../packages/runtime/src/service/application/types.ts";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../packages/client/src/local-connection.ts";
import { createPluginClient } from "../../../packages/client/src/plugin-client.ts";
import { createRemoteProfilePeer } from "../../../packages/client/src/remote-profile-peer.ts";
import { portableContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";
import { ProcessPluginHost } from "../../../packages/runtime/src/plugins/process-host.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../packages/protocol/src/rpc-envelope.ts";
import { replayEventProjection } from "../../../packages/protocol/src/event-projection.ts";
import type { ControlObject } from "../../../packages/protocol/src/session-contract.ts";
import { openPrivateProfileStore } from "../../../packages/runtime/src/profiles/private-store.ts";
import { makePluginFixtureWritable } from "../../../tests/helpers/plugin-activation.ts";
import { notification } from "../../../tests/helpers/service-provider-rpc.ts";
import { makeRepo } from "../../../tests/helpers/git-repo.ts";

const ORIGIN = "local:sypi-plan";
const PANEL = "plan-panel";

/** One scripted assistant turn: a text answer or a single tool call. */
export function reply(block: ControlObject): Response {
  const events = [
    {
      type: "message_start",
      message: {
        id: "message",
        type: "message",
        role: "assistant",
        model: "synthetic",
        content: [],
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    },
    { type: "content_block_start", index: 0, content_block: block },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: {
        stop_reason: block["type"] === "tool_use" ? "tool_use" : "end_turn",
        stop_sequence: null,
      },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ];
  return new Response(
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

interface Body {
  tools: { name: string; description: string }[];
}
/** What the scripted agent does with each request it receives (the whole serialized body). */
export type Script = (raw: string, body: Body) => Response;

/** The submit tool's name as the provider shows it. */
export const submitTool = (body: Body): string => {
  const tool = body.tools.find((entry) => entry.description.includes("Hand the user your plan"));
  if (!tool) throw new Error("the plan submit tool was not offered to the model");
  return tool.name;
};
export const toolResults = (raw: string): number => raw.split('"type":"tool_result"').length - 1;

/** A real runtime with the packed plan package installed, its submit tool selected and a scripted agent. */
export async function planApp(agent: Script) {
  const repo = makeRepo();
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-plan-mode-")));
  const stateDirectory = join(root, "state");
  expect(
    openPrivateProfileStore({ stateDirectory, workspaceDirectory: repo.root }).create(
      {
        id: "profile",
        displayName: "Main",
        revision: "saved",
        sections: {
          authReferences: { local: { credentialReference: "main", modelReference: "main-model" } },
          pluginConfiguration: {
            local: {
              hostSelections: {
                loop: { kind: "core" },
                tools: [{ origin: ORIGIN, packageId: "plan", contributionId: "submit" }],
              },
            },
          },
        },
      },
      [],
    ),
  ).toEqual([]);
  const bodies: string[] = [];
  const calls = vi.spyOn(ProcessPluginHost.prototype, "invoke");
  let serial = 0;
  const app: PrivateRuntimeApplication = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory: repo.root,
    grants: [{ id: "fixture", directory: ".", operations: ["read", "write", "edit"] }],
    provider: {
      kind: "messages",
      label: "Main",
      credentialReference: "main",
      modelReference: "main-model",
      selection: { accountId: "offline", apiKey: "synthetic-secret-key", model: "synthetic" },
      maxOutputTokens: 256,
      fetcher: async (_url: unknown, init?: RequestInit) => {
        if (typeof init?.body !== "string") throw new Error("Expected a serialized provider body");
        bodies.push(init.body);
        return agent(init.body, JSON.parse(init.body) as Body);
      },
    },
  });
  const connection: PrivateLocalConnection = await connectPrivateLocalService({
    socketPath: app.socketPath,
    credentialPath: app.credentialPaths.user,
    clientInstanceId: "plan-mode-user",
  });
  const rpc = async (method: string, params: ControlObject = {}) => {
    const response = parseRpcEnvelope(
      await connection.sendFrame(encodeRpcRequest(method, `rpc-${++serial}`, params)),
    );
    if (response.kind !== "response" || !("result" in response))
      throw new Error(JSON.stringify(response));
    return response.result as ControlObject;
  };
  await rpc("client.profile.select", { profileId: "profile" });
  const profilePeer = createRemoteProfilePeer(connection);
  await profilePeer.openProfileEditor("profile");
  const guard = profilePeer.getProfileEditorState("profile")?.guard;
  if (!guard) throw new Error("Missing profile draft guard");
  await profilePeer.discardProfileEditor("profile", guard);
  const detachApproval = profilePeer.onPluginApproval((approval) => {
    void profilePeer.decidePluginApproval(approval, "allow-once");
  });
  /** Every file permission the agent asks for is allowed once, so what plan mode holds is its doing. */
  const detachFiles = connection.onFrame((frame) => {
    const envelope = parseRpcEnvelope(frame);
    if (envelope.kind !== "notification" || envelope.method !== "runtime.approval.pending") return;
    const approval = envelope.params as unknown as Parameters<
      typeof profilePeer.getApprovalOffers
    >[0];
    void (async () => {
      const displayed = await profilePeer.getApprovalOffers(approval);
      const offer = displayed.offers[0];
      if (!offer) throw new Error("Missing approval offer");
      await profilePeer.decideApproval(approval, "allow-once", {
        displayed,
        offerId: offer.id,
        highRiskConfirmed: offer.highRisk,
      });
    })();
  });
  const peer = createPluginClient(connection, portableContributionMode);
  let detach: (() => Promise<void>) | undefined;
  const attach = async () => {
    const opened = (await rpc("client.runtime.open")) as unknown as PrivateRuntimeSnapshot;
    const replay = replayEventProjection(new TextEncoder().encode(opened.frame), []);
    if (replay.status !== "applied") throw new Error("Invalid runtime snapshot");
    detach = await peer.subscribeContributions(
      { attachmentId: PANEL, identity: replay.projection.identity, afterCursor: "0" },
      () => {},
      (error) => {
        throw error;
      },
    );
  };
  await attach();
  const artifact = resolve(import.meta.dirname, "../sypi-plan-0.1.0.tgz");
  const review = await peer.reviewPlugin(
    artifact,
    `sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`,
  );
  await detach?.();
  detach = undefined;
  expect(
    (await rpc("client.plugins.approve", { reviewId: review.reviewId }))["packages"],
  ).toMatchObject([{ state: "active" }]);
  await attach();

  /** Sends a user message and resolves with the terminal notice of that turn. */
  async function submit(text: string) {
    const opened = await rpc("client.runtime.open");
    const sequenceId = `submit-${++serial}`;
    const terminal = notification(
      connection,
      "runtime.session.terminal",
      (notice) => (notice.params as ControlObject)["submissionId"] === sequenceId,
    );
    await rpc("client.session.submit", {
      sequenceId,
      selectionRevision: opened["selectionRevision"],
      payload: { text },
    });
    return terminal;
  }
  /** The text lines of the newest plan-mode panel. */
  async function panel(): Promise<string> {
    const { snapshot } = await peer.contributionSnapshot(PANEL);
    const views = snapshot.deliveries.flatMap(({ delivery }) =>
      delivery.kind === "panel" && delivery.view.scope.viewId === "plan-mode"
        ? [JSON.stringify(delivery.view.root)]
        : [],
    );
    return views.at(-1) ?? "";
  }
  /** Runs `/plan <text>` and resolves once the package has answered. */
  async function command(text: string) {
    const current = await peer.contributionSnapshot(PANEL);
    const record = current.snapshot.records.find(
      (entry) => entry.descriptor.kind === "command" && entry.descriptor.name === "plan",
    );
    if (!record) throw new Error("plan command missing");
    const before = calls.mock.results.length;
    expect(
      await peer.invokePluginCommand({
        attachmentId: PANEL,
        command: { registrationId: record.registrationId, expectedRevision: record.revision },
        profileId: "profile",
        expectedConfigRevision: current.snapshot.configRevision,
        submissionId: `plan-${++serial}`,
        arguments: { text },
      }),
    ).toMatchObject({ status: "admitted" });
    const pending = calls.mock.results[before]?.value;
    if (!(pending instanceof Promise)) throw new Error("Missing process invocation");
    expect(await pending).toMatchObject({ status: "completed" });
    return panel();
  }
  /** Presses a control of the newest plan-mode panel and resolves with the panel as it then stands. */
  async function press(nodeId: string, value: ControlObject = { kind: "press" }) {
    const current = await peer.contributionSnapshot(PANEL);
    const binding = current.viewBindings
      .filter((entry) => entry.scope.viewId === "plan-mode")
      .at(-1);
    const handle = binding?.actions.find((entry) => entry.nodeId === nodeId)?.handle;
    if (!binding || !handle) throw new Error(`Missing control ${nodeId}`);
    const before = calls.mock.results.length;
    expect(
      await peer.pluginViewAction({
        attachmentId: PANEL,
        target: binding.target,
        execution: binding.execution,
        scope: binding.scope,
        nodeId,
        ...handle,
        value: value as never,
      }),
    ).toMatchObject({ status: "accepted" });
    const pending = calls.mock.results[before]?.value;
    if (pending instanceof Promise) await pending;
    return panel();
  }
  return {
    repo,
    bodies,
    submit,
    command,
    press,
    panel,
    async close() {
      calls.mockRestore();
      detachApproval();
      detachFiles();
      await detach?.();
      await connection.close();
      await app.close();
      makePluginFixtureWritable(root);
      rmSync(root, { recursive: true, force: true });
      repo.remove();
    },
  };
}
