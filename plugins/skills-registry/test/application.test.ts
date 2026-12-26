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
import { gitRepository, skillFile } from "./harness.ts";

const packageRoot = resolve(import.meta.dirname, "..");

it("installs the packaged plugin, reviews a git skill and writes it only after confirmation", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-skills-app-")));
  const workspaceDirectory = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspaceDirectory);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const repo = gitRepository(root, {
    "skills/review/SKILL.md": skillFile("review", "Review a change before merging"),
    "skills/review/checklist.md": "- tests\n",
  });
  expect(
    openPrivateProfileStore({ stateDirectory, workspaceDirectory }).create(
      {
        id: "skills-profile",
        displayName: "Skills",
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
  const artifact = builtArtifact(join(packageRoot, `sypi-skills-registry-${version()}.tgz`));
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
        fetcher: async () => new Response("", { status: 500 }),
      },
    });
    connection = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
      clientInstanceId: "skills-user",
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
    const snapshot = (await rpc("client.runtime.open", {})) as unknown as PrivateRuntimeSnapshot;
    const replay = replayEventProjection(new TextEncoder().encode(snapshot.frame), []);
    if (replay.status !== "applied") throw new Error("Invalid runtime snapshot");
    const peer = createPluginClient(connection, portableContributionMode);
    detach = await peer.subscribeContributions(
      { attachmentId: "skills-panel", identity: replay.projection.identity, afterCursor: "0" },
      () => {},
      (error) => {
        throw error;
      },
    );
    const review = await peer.reviewPlugin(artifact, digest);
    expect(review.binding.manifest.requestedCapabilities).toEqual([
      "network.request",
      "presentation.publish",
    ]);
    expect((await peer.approvePlugin(review.reviewId)).packages[0]).toMatchObject({
      state: "active",
    });

    let operationId: string | undefined;
    const command = async (text: string) => {
      const current = await peer.contributionSnapshot("skills-panel");
      const record = current.snapshot.records.find(
        (entry) => entry.descriptor.kind === "command" && entry.descriptor.name === "skills",
      );
      if (!record) throw new Error("skills command missing");
      const before = calls.mock.results.length;
      const admitted = await peer.invokePluginCommand({
        attachmentId: "skills-panel",
        command: { registrationId: record.registrationId, expectedRevision: record.revision },
        profileId: snapshot.profile.id,
        expectedConfigRevision: current.snapshot.configRevision,
        submissionId: `skills-${++serial}`,
        arguments: { text },
      });
      expect(admitted).toMatchObject({ status: "admitted" });
      operationId = admitted.operationId;
      await calls.mock.results[before]?.value;
      return JSON.stringify((await peer.contributionSnapshot("skills-panel")).snapshot);
    };
    const press = async (nodeId: string) => {
      const current = await peer.contributionSnapshot("skills-panel");
      const binding = current.viewBindings.find(
        (entry) => entry.scope.viewId === "skills" && entry.target.operationId === operationId,
      );
      const handle = binding?.actions.find((entry) => entry.nodeId === nodeId)?.handle;
      if (!binding || !handle) throw new Error(`Missing action ${nodeId}`);
      await peer.pluginViewAction({
        attachmentId: "skills-panel",
        target: binding.target,
        execution: binding.execution,
        scope: binding.scope,
        nodeId,
        ...handle,
        value: { kind: "press" },
      });
      return JSON.stringify((await peer.contributionSnapshot("skills-panel")).snapshot);
    };

    const skill = join(workspaceDirectory, ".agents/skills/review/SKILL.md");
    const sheet = await command(`install ${repo.url} review`);
    expect(sheet).toContain("Review before installing");
    expect(sheet).toContain("checklist.md");
    expect(sheet).toMatch(/sha256:[0-9a-f]{12}/u);
    expect(existsSync(skill)).toBe(false);
    const written = await press(/"nodeId":"(review-\d+-accept)"/u.exec(sheet)?.[1] ?? "none");
    expect(written).toContain("Installed review");
    expect(readFileSync(skill, "utf8")).toContain("name: review");
    expect(
      readFileSync(join(workspaceDirectory, ".agents/skills/review/checklist.md"), "utf8"),
    ).toBe("- tests\n");
  } finally {
    calls.mockRestore();
    await detach?.();
    await connection?.close();
    await app?.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
});
