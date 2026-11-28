import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
  type PrivateRuntimeSnapshot,
} from "../../../packages/runtime/src/service/application.ts";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../packages/client/src/local-connection.ts";
import { createPluginClient } from "../../../packages/client/src/plugin-client.ts";
import { portableContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";
import { ProcessPluginHost } from "../../../packages/runtime/src/plugins/process-host.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../packages/protocol/src/rpc-envelope.ts";
import { replayEventProjection } from "../../../packages/protocol/src/event-contract.ts";
import { openPrivateProfileStore } from "../../../packages/runtime/src/profiles/private-store.ts";
import { loadUserThemes } from "../../../apps/sypi/src/theme/spec.ts";
import { loadIconPacks } from "../../../apps/sypi/src/theme/icons/load.ts";
import { ICON_PACKS } from "../src/icon-packs.ts";
import { ITEMS } from "../src/install.ts";
import { THEMES } from "../src/themes.ts";
import { makePluginFixtureWritable } from "../../../tests/helpers/plugin-activation.ts";

const packageRoot = resolve(import.meta.dirname, "..");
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

it("installs through the plugin manager, previews, and only after approval writes themes the client loads", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-theme-pack-")));
  const workspaceDirectory = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspaceDirectory);
  mkdirSync(stateDirectory, { mode: 0o700 });
  // What the client records: a folder that is not <home>/themes, so only the host can have told the plugin.
  const themes = join(root, "custom", "my-themes");
  writeFileSync(join(stateDirectory, "user-themes.json"), JSON.stringify({ directory: themes }));
  expect(
    openPrivateProfileStore({ stateDirectory, workspaceDirectory }).create(
      {
        id: "themes-profile",
        displayName: "Themes",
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
  const artifact = join(packageRoot, "sypi-theme-pack-0.1.0.tgz");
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
      clientInstanceId: "themes-user",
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
      { attachmentId: "themes-panel", identity: replay.projection.identity, afterCursor: "0" },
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

    let operationId: string | undefined;
    const command = async (text?: string) => {
      const current = await peer.contributionSnapshot("themes-panel");
      const record = current.snapshot.records.find(
        (entry) => entry.descriptor.kind === "command" && entry.descriptor.name === "themes",
      );
      if (!record) throw new Error("themes command missing");
      const before = calls.mock.results.length;
      const admitted = await peer.invokePluginCommand({
        attachmentId: "themes-panel",
        command: { registrationId: record.registrationId, expectedRevision: record.revision },
        profileId: snapshot.profile.id,
        expectedConfigRevision: current.snapshot.configRevision,
        submissionId: `themes-${++serial}`,
        arguments: text === undefined ? null : { text },
      });
      expect(admitted).toMatchObject({ status: "admitted" });
      operationId = admitted.operationId;
      await calls.mock.results[before]?.value;
      return JSON.stringify((await peer.contributionSnapshot("themes-panel")).snapshot);
    };
    const press = async (nodeId: string) => {
      const current = await peer.contributionSnapshot("themes-panel");
      const binding = current.viewBindings.find(
        (entry) => entry.scope.viewId === "themes" && entry.target.operationId === operationId,
      );
      const handle = binding?.actions.find((entry) => entry.nodeId === nodeId)?.handle;
      if (!binding || !handle) throw new Error(`Missing action ${nodeId}`);
      await peer.pluginViewAction({
        attachmentId: "themes-panel",
        target: binding.target,
        execution: binding.execution,
        scope: binding.scope,
        nodeId,
        ...handle,
        value: { kind: "press" },
      });
      return JSON.stringify((await peer.contributionSnapshot("themes-panel")).snapshot);
    };

    // The folder the client recorded (not one derivable from the state layout); previewed first.
    const preview = await command();
    expect(preview).toContain(
      `Ready to add ${ITEMS.length} file(s) (themes and icon packs) to ${themes}`,
    );
    expect(preview).toContain("Tokyo Night (tokyo-night, dark): will be added");
    expect(preview.indexOf("Dark themes")).toBeLessThan(preview.indexOf("Tokyo Night"));
    expect(preview.indexOf("Tokyo Night")).toBeLessThan(preview.indexOf("Light themes"));
    expect(preview.indexOf("Light themes")).toBeLessThan(preview.indexOf("Solarized Light"));
    expect(existsSync(themes)).toBe(false);

    // Discarding writes nothing.
    expect(await press("cancel")).toContain("nothing was written");
    expect(existsSync(themes)).toBe(false);

    // Approval installs files the client's own theme loader accepts.
    await command();
    expect(await press("install")).toContain(`Installed ${ITEMS.length} file(s)`);
    const loaded = await loadUserThemes(themes);
    expect(loaded.problems).toEqual([]);
    expect(loaded.specs.map((spec) => spec.id).toSorted()).toEqual(
      THEMES.map((t) => t.id).toSorted(),
    );
    // The icon packs go to <themes>/icons, where the client reads them as packs, not themes.
    const packs = await loadIconPacks(join(themes, "icons"));
    expect(packs.problems).toEqual([]);
    expect(packs.packs.map((pack) => pack.id).toSorted()).toEqual(
      ICON_PACKS.map((pack) => pack.id).toSorted(),
    );
    expect(preview).toContain("Icon packs (3)");

    // Installed themes are recognised; a user's own file is never replaced.
    writeFileSync(join(themes, "nord.json"), '{"mine":true}');
    const again = await command();
    expect(again).toContain("Nord (nord, dark): kept (your own file)");
    expect(again).toContain("GitHub Dark (github-dark, dark): already installed");
    expect(again).toContain("Nothing to install");
    expect(readFileSync(join(themes, "nord.json"), "utf8")).toBe('{"mine":true}');

    // An explicit folder wins and must be absolute.
    expect(await command("relative/dir")).toContain("Cannot tell where your themes folder is");
    expect(await command(join(root, "other"))).toContain(`Ready to add ${ITEMS.length} file(s)`);
  } finally {
    calls.mockRestore();
    await detach?.();
    await connection?.close();
    await app?.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
