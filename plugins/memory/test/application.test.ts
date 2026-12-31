import { builtArtifact } from "../../../tests/helpers/built-artifact.ts";
import { version } from "../../../packages/runtime/src/package-version.ts";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { startPrivateRuntimeApplication } from "../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeSnapshot } from "../../../packages/runtime/src/service/application/types.ts";
import { connectPrivateLocalService } from "../../../packages/client/src/local-connection.ts";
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
import { reply } from "../../../tests/helpers/messages-reply.ts";

const ORIGIN = "local:sypi-memory";
const PANEL = "memory-panel";
const SUMMARY = "Reflection sentinel: the user prefers tabs and a 100 column limit.";
const FACTS: [string, string][] = [
  ["style-tabs", "The user prefers tabs for indentation in style guides"],
  ["style-width", "The user wants a 100 column limit in style guides"],
  ["db-port", "The database listens on port 5432"],
];
const results = (raw: string) => raw.split('"type":"tool_result"').length - 1;
const bodyOf = (init?: RequestInit) => (typeof init?.body === "string" ? init.body : "");

/** A real runtime with the packed memory package: a scripted main agent and a scripted reflection model. */
async function memoryApp() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-memory-recall-")));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const selector = (contributionId: string) => ({
    origin: ORIGIN,
    packageId: "memory",
    contributionId,
  });
  expect(
    openPrivateProfileStore({ stateDirectory, workspaceDirectory }).create(
      {
        id: "profile",
        displayName: "Main",
        revision: "saved",
        sections: {
          authReferences: { local: { credentialReference: "main", modelReference: "main-model" } },
          pluginConfiguration: {
            local: {
              hostSelections: { loop: { kind: "core" }, tools: [selector("memory.write")] },
              hostSettings: [
                {
                  origin: ORIGIN,
                  packageId: "memory",
                  value: { autoRecall: true, autoRetain: false },
                },
              ],
              hostChildWork: {
                roles: ["memory.reflect", "memory-reflect"].map((contributionId) => ({
                  ...selector(contributionId),
                  roleId: "reflect",
                  revision: "role-1",
                  label: "Reflection",
                  credentialReference: "reflector",
                  modelReference: "reflector-model",
                  effort: null,
                  instructions: "Consolidate.",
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
  const mainBodies: string[] = [];
  const reflectBodies: string[] = [];
  const provider = {
    kind: "messages" as const,
    label: "Main",
    credentialReference: "main",
    modelReference: "main-model",
    selection: { accountId: "offline", apiKey: "synthetic-secret-key", model: "synthetic" },
    maxOutputTokens: 256,
    fetcher: async (_url: unknown, init?: RequestInit) => {
      const raw = bodyOf(init);
      mainBodies.push(raw);
      const body = JSON.parse(raw) as { tools: { name: string; description: string }[] };
      const fact = raw.includes("Remember the facts") ? FACTS[results(raw)] : undefined;
      const write = body.tools.find((tool) => tool.description.includes("Store or replace"));
      return fact && write
        ? reply({
            type: "tool_use",
            id: `write-${fact[0]}`,
            name: write.name,
            input: { id: fact[0], text: fact[1], source: "chat" },
          })
        : reply({ type: "text", text: "Done" });
    },
  };
  const calls = vi.spyOn(ProcessPluginHost.prototype, "invoke");
  const app = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider,
    additionalProviders: [
      {
        ...provider,
        label: "Reflector",
        credentialReference: "reflector",
        modelReference: "reflector-model",
        fetcher: async (_url: unknown, init?: RequestInit) => {
          reflectBodies.push(bodyOf(init));
          return reply({ type: "text", text: SUMMARY });
        },
      },
    ],
  });
  const connection = await connectPrivateLocalService({
    socketPath: app.socketPath,
    credentialPath: app.credentialPaths.user,
    clientInstanceId: "memory-user",
  });
  let serial = 0;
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
  const artifact = builtArtifact(resolve(import.meta.dirname, `../sypi-memory-${version()}.tgz`));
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

  const submit = async (text: string) => {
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
  };
  const snapshot = async () => JSON.stringify((await peer.contributionSnapshot(PANEL)).snapshot);
  const command = async (name: string, text?: string) => {
    const current = await peer.contributionSnapshot(PANEL);
    const record = current.snapshot.records.find(
      (entry) => entry.descriptor.kind === "command" && entry.descriptor.name === name,
    );
    if (!record) throw new Error(`${name} command missing`);
    const admitted = await peer.invokePluginCommand({
      attachmentId: PANEL,
      command: { registrationId: record.registrationId, expectedRevision: record.revision },
      profileId: "profile",
      expectedConfigRevision: current.snapshot.configRevision,
      submissionId: `memory-${++serial}`,
      arguments: text === undefined ? null : { text },
    });
    expect(admitted).toMatchObject({ status: "admitted" });
    // Observer invocations of the finished run share the spy; take the command's own by its id.
    const at = calls.mock.calls.findIndex(([id]) => id === admitted.invocationId);
    const pending = calls.mock.results[at]?.value;
    if (!(pending instanceof Promise)) throw new Error("Missing process invocation");
    const settled = await pending;
    expect(settled).toMatchObject({ status: "completed" });
    return snapshot();
  };
  return {
    mainBodies,
    reflectBodies,
    submit,
    command,
    snapshot,
    async close() {
      calls.mockRestore();
      detachApproval();
      await detach?.();
      await connection.close();
      await app.close();
      makePluginFixtureWritable(root);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

it("auto-recall puts the matching memory in the model's request and shows a chip; reflect waits for approval", async () => {
  const app = await memoryApp();
  try {
    expect(await app.submit("Remember the facts")).toMatchObject({
      params: { status: "completed" },
    });
    app.mainBodies.length = 0;
    await app.submit("Which port does the database listen on?");
    const sent = app.mainBodies.at(-1) ?? "";
    expect(sent).toContain("- [db-port]");
    expect(sent).toContain("5432");
    // Only the matching memory is injected; the others are in the history as the writes that saved them.
    expect(sent).not.toContain("- [style-");
    expect(await app.snapshot()).toMatch(/● Recalled 1 memory \(~\d+ tokens\)/u);

    // /memory-reflect asks the bound model about the related notes and only proposes.
    const proposed = await app.command("memory-reflect", "style guides");
    expect(app.reflectBodies.join("\n")).toContain("100 column limit");
    expect(app.reflectBodies.join("\n")).not.toContain("5432");
    // Auto-recall adds nothing to the reflection's own request.
    expect(app.reflectBodies.join("\n")).not.toContain("Memories recalled");
    expect(proposed).toContain("Proposed summary (not saved)");
    // The list panel shows it as pending, not as a saved memory.
    const pendingList = await app.command("memory-list");
    expect(pendingList).toContain('"nodeId":"pending"');
    expect(pendingList).not.toContain('"nodeId":"record-3"');
    // Approving saves it as a memory beside its sources.
    const id = /"label":"(summary-[^"]+)"/u.exec(pendingList)?.[1];
    await app.command("memory-reflect-apply", id);
    const listed = await app.command("memory-list");
    expect(listed).toContain('"label":"summary-');
    expect(listed).toContain("style-tabs");
  } finally {
    await app.close();
  }
});
