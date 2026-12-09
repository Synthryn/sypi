import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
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
import { openPrivateProfileStore } from "../../../packages/runtime/src/profiles/private-store.ts";
import { makePluginFixtureWritable } from "../../../tests/helpers/plugin-activation.ts";
import { fakeSsh, scratch } from "./helpers.ts";

const packageRoot = resolve(import.meta.dirname, "..");
const TOOLS = ["ssh.hosts", "ssh.exec", "ssh.read", "ssh.ls"];

function reply(content: Record<string, unknown>): Response {
  const events = [
    {
      type: "message_start",
      message: {
        id: "m",
        type: "message",
        role: "assistant",
        model: "fixture",
        content: [],
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block:
        content["type"] === "tool_use" ? { ...content, input: {} } : { type: "text", text: "" },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta:
        content["type"] === "tool_use"
          ? { type: "input_json_delta", partial_json: JSON.stringify(content["input"]) }
          : { type: "text_delta", text: content["text"] },
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: {
        stop_reason: content["type"] === "tool_use" ? "tool_use" : "end_turn",
        stop_sequence: null,
      },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ];
  return new Response(
    events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

it("installs, stays closed until the user approves a host in /ssh, then the model's command runs", async () => {
  const root = scratch("app");
  const workspaceDirectory = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspaceDirectory);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const fake = fakeSsh(join(root, "bin"));
  const configFile = join(root, "ssh_config");
  writeFileSync(configFile, "Host web\n  HostName web.example.com\n  User deploy\n");
  expect(
    openPrivateProfileStore({ stateDirectory, workspaceDirectory }).create(
      {
        id: "ssh-profile",
        displayName: "SSH",
        revision: "saved",
        sections: {
          authReferences: {
            local: { credentialReference: "credential", modelReference: "model" },
          },
          pluginConfiguration: {
            local: {
              hostSelections: {
                loop: { kind: "core" },
                tools: TOOLS.slice(0, Number(process.env["NTOOLS"] ?? 4)).map((contributionId) => ({
                  origin: "local:sypi-ssh-hosts",
                  packageId: "ssh-hosts",
                  contributionId,
                })),
              },
            },
          },
        },
      },
      [],
    ),
  ).toEqual([]);
  const artifact = join(packageRoot, "sypi-ssh-hosts-0.1.0.tgz");
  const digest = `sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`;
  const calls = vi.spyOn(ProcessPluginHost.prototype, "invoke");
  const requests: { messages: unknown; tools: { name: string; description: string }[] }[] = [];
  const consents: string[] = [];
  let app: PrivateRuntimeApplication | undefined;
  let connection: PrivateLocalConnection | undefined;
  let detach: (() => Promise<void>) | undefined;
  let stopConsent: (() => void) | undefined;
  let serial = 0;
  try {
    app = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider: {
        kind: "messages",
        label: "Fixture",
        credentialReference: "credential",
        modelReference: "model",
        selection: { accountId: "fixture", apiKey: "synthetic", model: "fixture" },
        maxOutputTokens: 512,
        fetcher: async (_url: unknown, init?: RequestInit) => {
          const body = JSON.parse(init?.body as string) as (typeof requests)[number];
          requests.push(body);
          const tool = body.tools.find((entry) => entry.description.startsWith("Run one command"));
          const latest = (body.messages as { content: unknown }[]).at(-1)?.content;
          if (tool && typeof latest === "string" && latest.startsWith("Run on web"))
            return reply({
              type: "tool_use",
              id: "ssh-call",
              name: tool.name,
              input: { host: "web", command: "echo hello; exit 2" },
            });
          return reply({ type: "text", text: "Done" });
        },
      },
    });
    connection = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
      clientInstanceId: "ssh-user",
    });
    const active = connection;
    const rpc = async (method: string, params: Parameters<typeof encodeRpcRequest>[2]) => {
      const response = parseRpcEnvelope(
        await active.sendFrame(encodeRpcRequest(method, `rpc-${++serial}`, params)),
      );
      if (response.kind !== "response" || !("result" in response))
        throw new Error(JSON.stringify(response));
      return response.result as Record<string, unknown>;
    };
    const opened = await rpc("client.runtime.open", {});
    const snapshot = opened as unknown as PrivateRuntimeSnapshot;
    const replay = replayEventProjection(new TextEncoder().encode(snapshot.frame), []);
    if (replay.status !== "applied") throw new Error("Invalid runtime snapshot");
    const peer = createPluginClient(connection, portableContributionMode);
    detach = await peer.subscribeContributions(
      { attachmentId: "ssh-panel", identity: replay.projection.identity, afterCursor: "0" },
      () => {},
      (error) => {
        throw error;
      },
    );
    const review = await peer.reviewPlugin(artifact, digest);
    expect(review.binding.manifest.requestedCapabilities).toEqual([
      "state.read",
      "state.write",
      "presentation.publish",
      "dialog.ask",
    ]);
    expect((await peer.approvePlugin(review.reviewId)).packages[0]).toMatchObject({
      state: "active",
    });

    // The user answers every consent prompt the host raises for a tool call.
    const approver = createRemoteProfilePeer(connection);
    stopConsent = approver.onPluginApproval((approval) => {
      consents.push(JSON.stringify(approval));
      void approver.decidePluginApproval(approval, "allow-once");
    });
    let operationId: string | undefined;
    const command = async (text?: string) => {
      const current = await peer.contributionSnapshot("ssh-panel");
      const record = current.snapshot.records.find(
        (entry) => entry.descriptor.kind === "command" && entry.descriptor.name === "ssh",
      );
      if (!record) throw new Error("ssh command missing");
      const before = calls.mock.results.length;
      const admitted = await peer.invokePluginCommand({
        attachmentId: "ssh-panel",
        command: { registrationId: record.registrationId, expectedRevision: record.revision },
        profileId: snapshot.profile.id,
        expectedConfigRevision: current.snapshot.configRevision,
        submissionId: `ssh-${++serial}`,
        arguments: text === undefined ? null : { text },
      });
      expect(admitted).toMatchObject({ status: "admitted" });
      operationId = admitted.operationId;
      await calls.mock.results[before]?.value;
      return JSON.stringify((await peer.contributionSnapshot("ssh-panel")).snapshot);
    };
    const act = async (
      nodeId: string,
      value: { kind: "press" } | { kind: "input"; text: string },
    ) => {
      const current = await peer.contributionSnapshot("ssh-panel");
      const binding = current.viewBindings.find(
        (entry) => entry.scope.viewId === "ssh" && entry.target.operationId === operationId,
      );
      const handle = binding?.actions.find((entry) => entry.nodeId === nodeId)?.handle;
      if (!binding || !handle) throw new Error(`Missing action ${nodeId}`);
      await peer.pluginViewAction({
        attachmentId: "ssh-panel",
        target: binding.target,
        execution: binding.execution,
        scope: binding.scope,
        nodeId,
        ...handle,
        value,
      });
      return JSON.stringify((await peer.contributionSnapshot("ssh-panel")).snapshot);
    };
    const turn = async (text: string) => {
      const finished = new Promise<void>((done) => {
        const stop = active.onFrame((frame) => {
          const envelope = parseRpcEnvelope(frame);
          if (envelope.kind === "notification" && envelope.method === "runtime.session.terminal") {
            stop();
            done();
          }
        });
      });
      const reopened = await rpc("client.runtime.open", {});
      await rpc("client.session.submit", {
        sequenceId: `turn-${++serial}`,
        selectionRevision: reopened["selectionRevision"] as string,
        payload: { text },
      });
      await finished;
    };
    const lastResult = () => JSON.stringify(requests.at(-1)?.messages);

    // The panel lists the ssh config host as not approved; point the plugin at the fake ssh.
    await command();
    await act("set", { kind: "input", text: `sshPath ${fake.path}` });
    await act("set", { kind: "input", text: `configPath ${configFile}` });
    const listed = await command();
    expect(listed).toContain("deploy@web.example.com");
    expect(listed).toContain("Not approved");

    // The model asks; nothing runs and the model is told how to proceed.
    await turn("Run on web");
    expect(fake.calls()).toHaveLength(0);
    expect(lastResult()).toContain("is not approved");
    expect(consents.length).toBeGreaterThan(0);
    // The request also reaches the panel, so the user sees what is waiting for approval.
    expect(JSON.stringify((await peer.contributionSnapshot("ssh-panel")).snapshot)).toContain(
      "web wants to run: echo hello; exit 2",
    );

    // The user approves in /ssh; the same request now runs and returns structured output.
    await command();
    expect(await act("approve:web", { kind: "press" })).toContain("Revoke web");
    requests.length = 0;
    await turn("Run on web");
    expect(fake.calls()).toHaveLength(1);
    expect(fake.calls()[0]).toEqual(expect.arrayContaining(["BatchMode=yes", "--", "web"]));
    expect(lastResult()).toContain("exitCode");
    expect(lastResult()).toContain("hello");

    // The run shows up as a card in the panel.
    expect(await command()).toMatch(
      /web {2}·  ssh\.exec {2}·  echo hello; exit 2 {2}·  \d+ ms {2}·  exit 2/u,
    );
    expect(await act("add", { kind: "input", text: "nas root@10.0.0.9:2222" })).toContain("nas");
    expect(await act("check:nas", { kind: "press" })).toContain("nas");
  } finally {
    calls.mockRestore();
    stopConsent?.();
    await detach?.();
    await connection?.close();
    await app?.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);
