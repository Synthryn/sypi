import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { t, c, x } from "tar";
import { startPrivateRuntimeApplication } from "../../../packages/runtime/src/service/application.ts";
import { connectPrivateLocalService } from "../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../packages/client/src/remote-profile-peer.ts";
import { createPluginClient } from "../../../packages/client/src/plugin-client.ts";
import { portableContributionMode } from "../../../packages/runtime/src/plugins/runtime.ts";
import { openPrivateProfileStore } from "../../../packages/runtime/src/profiles/private-store.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../packages/protocol/src/rpc-envelope.ts";
import { notification } from "../../../tests/helpers/service-provider-rpc.ts";
import { makePluginFixtureWritable } from "../../../tests/helpers/plugin-activation.ts";
import type { ControlObject } from "../../../packages/protocol/src/session-contract.ts";
import { tools } from "../host/consumer.ts";
import { replayEventProjection } from "../../../packages/protocol/src/event-contract.ts";

const packageRoot = resolve(import.meta.dirname, "..");
const artifactPath = join(packageRoot, "sypi-memory-0.1.0.tgz");
const digest = (path: string) =>
  `sha256:${createHash("sha256").update(readFileSync(path)).digest("hex")}`;

it("packed core excludes optional memory code, schemas and dependencies", () => {
  const names: string[] = [];
  t({
    sync: true,
    file: resolve(packageRoot, "../../.cache/package/sypi-0.5.0.tgz"),
    onReadEntry: (entry) => {
      names.push(entry.path);
    },
  });
  expect(names.some((name) => /(?:plugins\/memory|sypi-memory|@sypi\/memory)/u.test(name))).toBe(
    false,
  );
  expect(names.some((name) => name.endsWith("agent/messages-file-turn.js"))).toBe(true);
  const manifest = JSON.parse(readFileSync(join(packageRoot, "sypi-plugin.json"), "utf8"));
  expect(manifest.tools).toEqual(tools);
  expect(manifest.dependencies).toEqual([]);
  expect(manifest.requestedCapabilities).toEqual([
    "state.read",
    "state.write",
    "presentation.publish",
  ]);
});

it("installed memory tools traverse application consent, isolate profiles and retain data on restart/update/removal", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-memory-app-")));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  for (const profileId of ["a", "b", "unselected"])
    expect(
      store.create(
        {
          id: profileId,
          displayName: profileId,
          revision: "initial",
          sections: {
            authReferences: {
              local: { credentialReference: "credential", modelReference: "model" },
            },
            pluginConfiguration: {
              local: {
                hostSelections: {
                  loop: { kind: "core" },
                  tools:
                    profileId === "unselected"
                      ? []
                      : tools.map((tool) => ({
                          origin: "local:sypi-memory",
                          packageId: "memory",
                          contributionId: tool.contributionId,
                        })),
                },
              },
            },
          },
        },
        [],
      ),
    ).toEqual([]);
  let next: { name: string; input: unknown } | undefined;
  let round = 0;
  const bodies: ControlObject[] = [];
  const options = {
    stateDirectory,
    workspaceDirectory,
    provider: {
      kind: "messages" as const,
      label: "Offline memory",
      credentialReference: "credential",
      modelReference: "model",
      selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
      maxOutputTokens: 64,
      fetcher: async (_url: unknown, init?: RequestInit) => {
        const body = JSON.parse(init?.body as string) as ControlObject;
        bodies.push(body);
        const selected = (body["tools"] as ControlObject[]).find(
          (tool) =>
            tool["description"] ===
            tools.find((entry) => entry.contributionId === next?.name)?.description,
        );
        const call = next && round++ === 0;
        if (call && !selected) throw new Error(`Missing selected memory tool ${next?.name}`);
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
          ...(call
            ? [
                {
                  type: "content_block_start",
                  index: 0,
                  content_block: {
                    type: "tool_use",
                    id: "memory-call",
                    name: selected?.["name"],
                    input: {},
                  },
                },
                {
                  type: "content_block_delta",
                  index: 0,
                  delta: { type: "input_json_delta", partial_json: JSON.stringify(next?.input) },
                },
                { type: "content_block_stop", index: 0 },
              ]
            : []),
          {
            type: "message_delta",
            delta: { stop_reason: call ? "tool_use" : "end_turn", stop_sequence: null },
            usage: { output_tokens: 1 },
          },
          { type: "message_stop" },
        ];
        return new Response(
          events
            .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
            .join(""),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    },
  };
  let app = await startPrivateRuntimeApplication(options);
  let client = await connectPrivateLocalService({
    socketPath: app.socketPath,
    credentialPath: app.credentialPaths.user,
  });
  let peer = createRemoteProfilePeer(client);
  let plugins = createPluginClient(client, portableContributionMode);
  let serial = 0;
  const approvals: string[] = [];
  let deny = false;
  const listen = () =>
    peer.onPluginApproval((approval) => {
      approvals.push(approval.selector.targetId);
      void peer.decidePluginApproval(approval, deny ? "deny" : "allow-once");
    });
  let detach = listen();
  const rpc = async (method: string, params: ControlObject) => {
    const result = parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest(method, `rpc-${++serial}`, params)),
    );
    if (result.kind !== "response" || "error" in result) throw new Error(JSON.stringify(result));
    return result.result as ControlObject;
  };
  const turn = async (name?: string, input?: unknown) => {
    next = name ? { name, input } : undefined;
    round = 0;
    bodies.length = 0;
    const opened = await rpc("client.runtime.open", {});
    const terminal = notification(client, "runtime.session.terminal");
    await rpc("client.session.submit", {
      sequenceId: `turn-${++serial}`,
      selectionRevision: opened["selectionRevision"],
      payload: { text: "Use the requested memory tool" },
    });
    expect(await terminal).toMatchObject({ params: { status: "completed" } });
    if (!name) return undefined;
    const messages = bodies.at(-1)?.["messages"] as ControlObject[];
    const blocks = messages.flatMap((message) =>
      Array.isArray(message["content"]) ? message["content"] : [],
    ) as ControlObject[];
    const result = blocks.findLast(
      (block) => block["type"] === "tool_result" && block["tool_use_id"] === "memory-call",
    );
    if (!result) throw new Error(`Missing tool result: ${JSON.stringify(bodies)}`);
    const output = JSON.parse(result["content"] as string);
    expect(result["is_error"] === true, JSON.stringify(output)).toBe(deny);
    if (deny) return undefined;
    return JSON.parse(output.value.result);
  };
  const install = async (path = artifactPath) => {
    const review = await rpc("client.plugins.review", { artifactPath: path, sha256: digest(path) });
    await rpc("client.plugins.approve", { reviewId: review["reviewId"] });
  };
  try {
    await peer.openWorkspace();
    await peer.selectProfile("a");
    await turn();
    expect(JSON.stringify(bodies)).not.toContain("Store or replace profile memory");
    await install();
    await peer.selectProfile("unselected");
    await turn();
    expect(JSON.stringify(bodies)).not.toContain("Store or replace profile memory");
    await peer.selectProfile("a");
    deny = true;
    await turn("memory.write", { id: "favorite", text: "denied", source: "source" });
    deny = false;
    expect(await turn("memory.read", { id: "favorite" })).toMatchObject({
      value: { record: null },
    });
    expect(
      await turn("memory.write", { id: "favorite", text: "green tea", source: "preference" }),
    ).toMatchObject({ kind: "written", id: "favorite" });
    const read = await turn("memory.read", { id: "favorite" });
    expect(read.value.record).toMatchObject({
      text: "green tea",
      source: { label: "preference" },
      writtenBy: { packageDigest: digest(artifactPath) },
    });
    const opened = await rpc("client.runtime.open", {});
    const replay = replayEventProjection(new TextEncoder().encode(opened["frame"] as string), []);
    if (replay.status !== "applied") throw new Error("Invalid application snapshot");
    // The root TypeScript target does not include Promise.withResolvers.
    let loaded!: () => void;
    const panel = new Promise<void>((settle) => {
      loaded = settle;
    });
    const unsubscribe = await plugins.subscribeContributions(
      { attachmentId: "memory-panel", identity: replay.projection.identity, afterCursor: "0" },
      (replacement) => {
        if (
          replacement.snapshot.deliveries.some(({ delivery }) =>
            JSON.stringify(delivery).includes("green tea"),
          )
        )
          loaded();
      },
      (error) => {
        throw error;
      },
    );
    try {
      const snapshot = await plugins.contributionSnapshot("memory-panel");
      const list = snapshot.snapshot.records.find(
        ({ descriptor }) => descriptor.contributionId === "memory-list",
      );
      if (!list) throw new Error("Memory list command missing");
      expect(
        await plugins.invokePluginCommand({
          attachmentId: "memory-panel",
          command: { registrationId: list.registrationId, expectedRevision: list.revision },
          profileId: "a",
          expectedConfigRevision: snapshot.snapshot.configRevision,
          submissionId: "memory-list",
          arguments: null,
        }),
      ).toMatchObject({ status: "admitted" });
      await panel;
      expect(
        JSON.stringify((await plugins.contributionSnapshot("memory-panel")).snapshot.deliveries),
      ).toContain("Written by:");
      expect(
        await turn("memory.write", { id: "temporary", text: "discard", source: "command test" }),
      ).toMatchObject({ kind: "written" });
      const remove = snapshot.snapshot.records.find(
        ({ descriptor }) => descriptor.contributionId === "memory-delete",
      );
      if (!remove) throw new Error("Memory delete command missing");
      expect(
        await plugins.invokePluginCommand({
          attachmentId: "memory-panel",
          command: { registrationId: remove.registrationId, expectedRevision: remove.revision },
          profileId: "a",
          expectedConfigRevision: snapshot.snapshot.configRevision,
          submissionId: "memory-delete",
          arguments: { text: "temporary" },
        }),
      ).toMatchObject({ status: "admitted" });
      expect(await turn("memory.read", { id: "temporary" })).toMatchObject({
        value: { record: null },
      });
    } finally {
      await unsubscribe();
    }
    expect(await turn("memory.search", { query: "tea", limit: 8 })).toMatchObject({
      value: { records: [{ id: "favorite" }] },
    });
    expect(new Set(approvals)).toEqual(new Set(["memory.write", "memory.read", "memory.search"]));
    for (const id of ["large-a", "large-b", "large-c"])
      expect(
        await turn("memory.write", { id, text: "x".repeat(6000), source: "large search" }),
      ).toMatchObject({ kind: "written", id });
    const large = await turn("memory.search", { query: "large search", limit: 32 });
    expect(large.value.more).toBe(true);
    expect(large.value.records.map((record: { id: string }) => record.id)).toEqual([
      "large-a",
      "large-b",
    ]);
    expect(
      large.value.records.every((record: { text: string }) => record.text === "x".repeat(6000)),
    ).toBe(true);
    // A valid bounded result must not fence the process or lose the remaining record.
    expect(await turn("memory.read", { id: "large-c" })).toMatchObject({
      value: { record: { text: "x".repeat(6000) } },
    });
    detach();
    await client.close();
    await app.close();
    app = await startPrivateRuntimeApplication(options);
    client = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
    });
    peer = createRemoteProfilePeer(client);
    plugins = createPluginClient(client, portableContributionMode);
    detach = listen();
    await peer.openWorkspace();
    await peer.selectProfile("a");
    expect(await turn("memory.read", { id: "favorite" })).toMatchObject({
      value: { record: { text: "green tea" } },
    });
    expect(await plugins.removePlugin("local:sypi-memory", "memory", "drain", true)).toMatchObject({
      status: "removed",
    });
    await peer.selectProfile("b");
    await install();
    expect(await turn("memory.read", { id: "favorite" })).toMatchObject({
      value: { record: null },
    });
    expect(
      await turn("memory.write", { id: "favorite", text: "coffee", source: "other profile" }),
    ).toMatchObject({ kind: "written" });
    await peer.selectProfile("a");
    const updateDir = join(root, "update");
    mkdirSync(updateDir);
    x({ file: artifactPath, cwd: updateDir, sync: true });
    writeFileSync(join(updateDir, "README.md"), "Memory package update\n");
    const updated = join(root, "updated.tgz");
    c({ file: updated, cwd: updateDir, portable: true, gzip: true, sync: true }, [
      "package.json",
      "sypi-plugin.json",
      "plugin-manifest.json",
      "README.md",
      "dist/main.js",
    ]);
    await install(updated);
    expect(await turn("memory.read", { id: "favorite" })).toMatchObject({
      value: { record: { text: "green tea" } },
    });
    expect(await plugins.removePlugin("local:sypi-memory", "memory", "drain", true)).toMatchObject({
      status: "removed",
    });
    await turn();
    expect(JSON.stringify(bodies)).not.toContain("Store or replace profile memory");
    await install(updated);
    expect(await turn("memory.read", { id: "favorite" })).toMatchObject({
      value: { record: { text: "green tea" } },
    });
    expect(await turn("memory.delete", { id: "favorite" })).toMatchObject({
      kind: "deleted",
      existed: true,
    });
    expect(await turn("memory.read", { id: "favorite" })).toMatchObject({
      value: { record: null },
    });
    expect(approvals).toContain("memory.delete");
    expect(
      await turn("memory.write", { id: "purge", text: "remove this data", source: "purge test" }),
    ).toMatchObject({ kind: "written" });
    expect(
      await plugins.removePlugin("local:sypi-memory", "memory", "drain", true, true),
    ).toMatchObject({ status: "removed" });
    await install(updated);
    expect(await turn("memory.read", { id: "purge" })).toMatchObject({
      value: { record: null },
    });
    expect(await plugins.removePlugin("local:sypi-memory", "memory", "drain", true)).toMatchObject({
      status: "removed",
    });
    await peer.selectProfile("b");
    await install(updated);
    expect(await turn("memory.read", { id: "favorite" })).toMatchObject({
      value: { record: null },
    });
  } finally {
    detach();
    await client.close();
    await app.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
}, 90000);
