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
import { makeRepo, write } from "../../git/test/repo.ts";

const ORIGIN = "local:sypi-advisor";
const PANEL = "advisor-panel";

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

const bodyText = (init?: RequestInit): string => {
  if (typeof init?.body !== "string") throw new Error("Expected a serialized provider body");
  return init.body;
};

interface Body {
  tools: { name: string; description: string }[];
}
/** What the scripted main agent does with each request it receives (the whole serialized body). */
export type Script = (raw: string, body: Body) => Response;

export interface Options {
  /** Package settings for the advisor; `undefined` leaves the defaults. */
  readonly settings?: ControlObject;
  readonly parent: Script;
  readonly advice?: string;
}

/** A real runtime with the packed advisor installed, a scripted main agent and a scripted advisor model. */
export async function advisorApp(options: Options) {
  const repo = makeRepo();
  write(repo.root, "a.txt", "one\nTWO\nthree\n");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-advisor-app-")));
  const stateDirectory = join(root, "state");
  const selector = { origin: ORIGIN, packageId: "advisor", contributionId: "consult" };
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
              hostSelections: { loop: { kind: "core" }, tools: [selector] },
              ...(options.settings
                ? {
                    hostSettings: [
                      { origin: ORIGIN, packageId: "advisor", value: options.settings },
                    ],
                  }
                : {}),
              hostChildWork: {
                roles: ["consult", "advisor"].map((contributionId) => ({
                  ...selector,
                  contributionId,
                  roleId: "advisor",
                  revision: "role-1",
                  label: "Second opinion",
                  credentialReference: "advisor",
                  modelReference: "advisor-model",
                  effort: null,
                  instructions: "Advise only.",
                  tools: [],
                  fileGrantIds: [],
                })),
                limits: { providerRequests: 2, active: 2, queued: 8, total: 16 },
              },
            },
          },
        },
      },
      [],
    ),
  ).toEqual([]);
  const parentBodies: string[] = [];
  const adviceBodies: string[] = [];
  const provider = {
    kind: "messages" as const,
    label: "Main",
    credentialReference: "main",
    modelReference: "main-model",
    selection: { accountId: "offline", apiKey: "synthetic-secret-key", model: "synthetic" },
    maxOutputTokens: 256,
    fetcher: async (_url: unknown, init?: RequestInit) => {
      const raw = bodyText(init);
      parentBodies.push(raw);
      return options.parent(raw, JSON.parse(raw) as Body);
    },
  };
  const calls = vi.spyOn(ProcessPluginHost.prototype, "invoke");
  const approvals: unknown[] = [];
  let app: PrivateRuntimeApplication | undefined;
  let connection: PrivateLocalConnection | undefined;
  let detach: (() => Promise<void>) | undefined;
  let detachApproval: (() => void) | undefined;
  let serial = 0;
  app = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory: repo.root,
    provider,
    additionalProviders: [
      {
        ...provider,
        label: "Advisor",
        credentialReference: "advisor",
        modelReference: "advisor-model",
        fetcher: async (_url: unknown, init?: RequestInit) => {
          adviceBodies.push(bodyText(init));
          return reply({
            type: "text",
            text: options.advice ?? "Advisor sentinel: split the change.",
          });
        },
      },
    ],
  });
  connection = await connectPrivateLocalService({
    socketPath: app.socketPath,
    credentialPath: app.credentialPaths.user,
    clientInstanceId: "advisor-user",
  });
  const active = connection;
  const rpc = async (method: string, params: ControlObject = {}) => {
    const response = parseRpcEnvelope(
      await active.sendFrame(encodeRpcRequest(method, `rpc-${++serial}`, params)),
    );
    if (response.kind !== "response" || !("result" in response))
      throw new Error(JSON.stringify(response));
    return response.result as ControlObject;
  };
  await rpc("client.profile.select", { profileId: "profile" });
  const profilePeer = createRemoteProfilePeer(active);
  await profilePeer.openProfileEditor("profile");
  const guard = profilePeer.getProfileEditorState("profile")?.guard;
  if (!guard) throw new Error("Missing profile draft guard");
  await profilePeer.discardProfileEditor("profile", guard);
  detachApproval = profilePeer.onPluginApproval((approval) => {
    approvals.push(approval);
    void profilePeer.decidePluginApproval(approval, "allow-once");
  });
  const peer = createPluginClient(active, portableContributionMode);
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
  const artifact = resolve(import.meta.dirname, "../sypi-advisor-0.1.0.tgz");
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
      active,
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
  const snapshot = async () => JSON.stringify((await peer.contributionSnapshot(PANEL)).snapshot);
  /** Runs `/advisor <text>` and resolves with the panel as it stands afterwards. */
  async function command(text: string) {
    const current = await peer.contributionSnapshot(PANEL);
    const record = current.snapshot.records.find(
      (entry) => entry.descriptor.kind === "command" && entry.descriptor.name === "advisor",
    );
    if (!record) throw new Error("advisor command missing");
    const before = calls.mock.results.length;
    expect(
      await peer.invokePluginCommand({
        attachmentId: PANEL,
        command: { registrationId: record.registrationId, expectedRevision: record.revision },
        profileId: "profile",
        expectedConfigRevision: current.snapshot.configRevision,
        submissionId: `advisor-${++serial}`,
        arguments: { text },
      }),
    ).toMatchObject({ status: "admitted" });
    const pending = calls.mock.results[before]?.value;
    if (!(pending instanceof Promise)) throw new Error("Missing process invocation");
    expect(await pending).toMatchObject({ status: "completed" });
    return snapshot();
  }
  return {
    repo,
    parentBodies,
    adviceBodies,
    approvals,
    submit,
    command,
    snapshot,
    async close() {
      calls.mockRestore();
      detachApproval?.();
      await detach?.();
      await connection?.close();
      await app?.close();
      makePluginFixtureWritable(root);
      rmSync(root, { recursive: true, force: true });
      repo.remove();
    },
  };
}
