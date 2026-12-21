import { version } from "../../packages/runtime/src/package-version.ts";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { connectPrivateLocalService } from "../../packages/client/src/local-connection.ts";
import { createPluginClient } from "../../packages/client/src/plugin-client.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";
import { portableContributionMode } from "../../packages/protocol/src/plugin-contribution-contract.ts";
import { openPrivateProfileStore } from "../../packages/runtime/src/profiles/private-store.ts";
import { startPrivateRuntimeApplication } from "../../packages/runtime/src/service/application.ts";
import { makePluginFixtureWritable } from "../helpers/plugin-activation.ts";
import { notification } from "../helpers/service-provider-rpc.ts";
import { createSubagentProviderFixture } from "../fixtures/subagent-provider.ts";

/**
 * The `--fixture-provider --fixture-scenario subagents` path: the scripted parent calls the real
 * subagents package's delegate tool once with three parallel tasks and each child runs through the runtime's child
 * machinery, so the client's tray and live child view are fed real queue data.
 */
it("the scripted provider spawns three children through the subagents package and joins them", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-subagent-scenario-")));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const provider = createSubagentProviderFixture({ stepMs: 20 });
  const bodies: string[] = [];
  const inner = provider.fetcher;
  const recording: typeof fetch = (input, init) => {
    bodies.push(typeof init?.body === "string" ? init.body : "");
    return inner(input, init);
  };
  openPrivateProfileStore({ stateDirectory, workspaceDirectory }).create(provider.profile, []);
  const app = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider: { ...provider, fetcher: recording },
  });
  const client = await connectPrivateLocalService({
    socketPath: app.socketPath,
    credentialPath: app.credentialPaths.user,
  });
  try {
    const peer = createRemoteProfilePeer(client);
    peer.onPluginApproval((approval) => void peer.decidePluginApproval(approval, "allow-once"));
    let serial = 0;
    const rpc = async (method: string, params: ControlObject = {}) => {
      const reply = parseRpcEnvelope(
        await client.sendFrame(encodeRpcRequest(method, `scenario-${++serial}`, params)),
      );
      if (reply.kind !== "response" || "error" in reply) throw new Error(JSON.stringify(reply));
      return reply.result as ControlObject;
    };
    await peer.openWorkspace();
    const artifact = resolve(`.cache/catalog/sypi-subagents-${version()}.tgz`);
    const plugins = createPluginClient(client, portableContributionMode);
    const digest = `sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`;
    await plugins.approvePlugin((await plugins.reviewPlugin(artifact, digest)).reviewId);
    await peer.discardDraft(provider.profile.id);
    await peer.loadDraft(provider.profile.id);

    const opened = await rpc("client.runtime.open");
    const submissionId = "scenario-turn";
    const terminal = notification(
      client,
      "runtime.session.terminal",
      (notice) => (notice.params as ControlObject)["submissionId"] === submissionId,
    );
    const admitted = await rpc("client.session.submit", {
      sequenceId: submissionId,
      selectionRevision: opened["selectionRevision"],
      payload: { text: "Split the greeting work" },
    });
    expect(admitted["status"]).toBe("admitted");
    expect((await terminal).params).toMatchObject({ status: "completed" });

    const children = (await rpc("client.queue.snapshot"))["children"] as ControlObject[];
    expect(
      children
        .map((child) => child["roleLabel"])
        .toSorted((a, b) => String(a).localeCompare(String(b))),
    ).toEqual(["Reviewer", "Scout", "Tester"]);
    expect(children).toHaveLength(3);
    expect(children.every((child) => child["outcome"] === "completed")).toBe(true);
    // Every child's answer reached the parent's last request, which is what the tray and handoffs show.
    const last = bodies.at(-1) ?? "";
    for (const answer of ["Scouting done", "Review done", "Testing notes done"]) {
      expect(last).toContain(answer);
    }
  } finally {
    await client.close();
    await app.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

/**
 * A fresh profile that only names a model gets the subagents package's default roles when the
 * package is approved for it, so the delegate tool has roles to offer without any hand editing.
 */
it("approving the subagents package gives a fresh profile default roles on its own model", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-subagent-default-")));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const provider = createSubagentProviderFixture({ stepMs: 20 });
  const { hostChildWork: _roles, ...local } = provider.profile.sections.pluginConfiguration
    .local as Record<string, unknown>;
  const bare = {
    ...provider.profile,
    sections: {
      ...provider.profile.sections,
      pluginConfiguration: {
        local: { ...local, hostSelections: { loop: { kind: "core" }, tools: [] } },
      },
    },
  };
  openPrivateProfileStore({ stateDirectory, workspaceDirectory }).create(bare, []);
  const app = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider,
  });
  const client = await connectPrivateLocalService({
    socketPath: app.socketPath,
    credentialPath: app.credentialPaths.user,
  });
  try {
    const peer = createRemoteProfilePeer(client);
    await peer.openWorkspace();
    const artifact = resolve(`.cache/catalog/sypi-subagents-${version()}.tgz`);
    const plugins = createPluginClient(client, portableContributionMode);
    const digest = `sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`;
    await plugins.approvePlugin((await plugins.reviewPlugin(artifact, digest)).reviewId);
    const saved = openPrivateProfileStore({ stateDirectory, workspaceDirectory }).loadProfile(
      provider.profile.id,
    );
    const work = (
      saved?.status === "available"
        ? saved.definition.sections.pluginConfiguration?.local?.["hostChildWork"]
        : undefined
    ) as { roles: { roleId: string; contributionId: string; modelReference: string }[] };
    expect(
      work.roles
        .filter((role) => role.contributionId === "delegate-tool")
        .map((role) => role.roleId),
    ).toEqual(["general", "reviewer"]);
    expect(work.roles.length).toBeGreaterThan(0);
    expect(work.roles.every((role) => role.modelReference === provider.modelReference)).toBe(true);
  } finally {
    await client.close();
    await app.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
