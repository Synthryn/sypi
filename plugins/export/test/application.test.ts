import { builtArtifact } from "../../../tests/helpers/built-artifact.ts";
import { version } from "../../../packages/runtime/src/package-version.ts";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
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
import { portableContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";
import { ProcessPluginHost } from "../../../packages/runtime/src/plugins/process-host.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../packages/protocol/src/rpc-envelope.ts";
import { replayEventProjection } from "../../../packages/protocol/src/event-projection.ts";
import { openPrivateProfileStore } from "../../../packages/runtime/src/profiles/private-store.ts";
import { makePluginFixtureWritable } from "../../../tests/helpers/plugin-activation.ts";

const packageRoot = resolve(import.meta.dirname, "..");
const SECRET = "sk-abcdefghijklmnopqrstuvwx0123";
const REPLY =
  "Here is the helper:\n\n```ts\nconst answer: number = 42; // <script>x</script>\n```\n\nDone.";

function sse(text: string): Response {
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
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ];
  return new Response(
    events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

it("installs, previews and, only after approval, writes redacted Markdown and HTML inside the workspace", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-export-")));
  const workspaceDirectory = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspaceDirectory);
  mkdirSync(stateDirectory, { mode: 0o700 });
  expect(
    openPrivateProfileStore({ stateDirectory, workspaceDirectory }).create(
      {
        id: "export-profile",
        displayName: "Export",
        revision: "saved",
        sections: {
          authReferences: {
            local: { credentialReference: "credential", modelReference: "model" },
          },
          pluginConfiguration: {
            local: { hostSelections: { loop: { kind: "core" }, tools: [] } },
          },
        },
      },
      [],
    ),
  ).toEqual([]);
  const artifact = builtArtifact(join(packageRoot, `sypi-export-${version()}.tgz`));
  const digest = `sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`;
  const calls = vi.spyOn(ProcessPluginHost.prototype, "invoke");
  let app: PrivateRuntimeApplication | undefined;
  let connection: PrivateLocalConnection | undefined;
  let detach: (() => Promise<void>) | undefined;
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
        fetcher: async () => sse(REPLY),
      },
    });
    connection = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
      clientInstanceId: "export-user",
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
      { attachmentId: "export-panel", identity: replay.projection.identity, afterCursor: "0" },
      () => {},
      (error) => {
        throw error;
      },
    );
    const review = await peer.reviewPlugin(artifact, digest);
    expect(review.binding.manifest.requestedCapabilities).toEqual(["presentation.publish"]);
    expect((await peer.approvePlugin(review.reviewId)).packages[0]).toMatchObject({
      state: "active",
    });

    const finished = new Promise<void>((done) => {
      const stop = active.onFrame((frame) => {
        const envelope = parseRpcEnvelope(frame);
        if (envelope.kind === "notification" && envelope.method === "runtime.session.terminal") {
          stop();
          done();
        }
      });
    });
    // Installing the package changed the configuration revision, so read the selection again.
    const reopened = await rpc("client.runtime.open", {});
    await rpc("client.session.submit", {
      sequenceId: "talk",
      selectionRevision: reopened["selectionRevision"] as string,
      payload: { text: `Write a helper. My key is ${SECRET}` },
    });
    await finished;

    let operationId: string | undefined;
    const command = async (text?: string) => {
      const current = await peer.contributionSnapshot("export-panel");
      const record = current.snapshot.records.find(
        (entry) => entry.descriptor.kind === "command" && entry.descriptor.name === "export",
      );
      if (!record) throw new Error("export command missing");
      const before = calls.mock.results.length;
      const admitted = await peer.invokePluginCommand({
        attachmentId: "export-panel",
        command: { registrationId: record.registrationId, expectedRevision: record.revision },
        profileId: snapshot.profile.id,
        expectedConfigRevision: current.snapshot.configRevision,
        submissionId: `export-${++serial}`,
        arguments: text === undefined ? null : { text },
      });
      expect(admitted).toMatchObject({ status: "admitted" });
      operationId = admitted.operationId;
      await calls.mock.results[before]?.value;
      return JSON.stringify((await peer.contributionSnapshot("export-panel")).snapshot);
    };
    const press = async (nodeId: string) => {
      const current = await peer.contributionSnapshot("export-panel");
      const binding = current.viewBindings.find(
        (entry) => entry.scope.viewId === "export" && entry.target.operationId === operationId,
      );
      const handle = binding?.actions.find((entry) => entry.nodeId === nodeId)?.handle;
      if (!binding || !handle) throw new Error(`Missing action ${nodeId}`);
      await peer.pluginViewAction({
        attachmentId: "export-panel",
        target: binding.target,
        execution: binding.execution,
        scope: binding.scope,
        nodeId,
        ...handle,
        value: { kind: "press" },
      });
      return JSON.stringify((await peer.contributionSnapshot("export-panel")).snapshot);
    };

    // As it stands inside the JSON the helpers return.
    const shown = JSON.stringify(join("notes", "chat.md")).slice(1, -1);
    const preview = await command("notes/chat.md");
    expect(preview).toContain(`Ready to write ${shown}`);
    expect(preview).toContain("You: Write a helper.");
    expect(preview).not.toContain(SECRET);
    expect(existsSync(join(workspaceDirectory, "notes/chat.md"))).toBe(false);
    expect(await press("write")).toContain(`Wrote ${shown}`);
    const markdown = readFileSync(join(workspaceDirectory, "notes/chat.md"), "utf8");
    expect(markdown).toContain("## Assistant");
    expect(markdown).toContain("const answer: number = 42;");
    expect(markdown).not.toContain(SECRET);

    await command("notes/discarded.md");
    expect(await press("cancel")).toContain("discarded");
    expect(existsSync(join(workspaceDirectory, "notes/discarded.md"))).toBe(false);

    await command("page.html");
    await press("write");
    const html = readFileSync(join(workspaceDirectory, "page.html"), "utf8");
    expect(html).toContain("prefers-color-scheme:dark");
    expect(html).toContain('<span class="t-keyword">const</span>');
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(html).not.toMatch(/<script|src=|href="https?:|@import|url\(/u);
    expect(html).not.toContain(SECRET);

    expect(await command("--format md")).toContain(
      `Ready to write ${JSON.stringify(join("sypi-exports", "session-")).slice(1, -1)}`,
    );
    await press("write");
    expect(await command("../escape.md")).toContain("must stay inside the workspace");
    expect(existsSync(join(root, "escape.md"))).toBe(false);
    expect(await command("page.html")).toContain("page.html already exists");
    expect(await command("a.md --format html")).toContain("--format is html");
  } finally {
    calls.mockRestore();
    await detach?.();
    await connection?.close();
    await app?.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
});
