import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { t } from "tar";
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
import { portableContributionMode } from "../../../packages/runtime/src/plugins/runtime.ts";
import { ProcessPluginHost } from "../../../packages/runtime/src/plugins/process-host.ts";
import { PluginEffectLedger } from "../../../packages/runtime/src/plugins/effects.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../packages/protocol/src/rpc-envelope.ts";
import { replayEventProjection } from "../../../packages/protocol/src/event-contract.ts";
import type { PublicParams } from "../../../packages/protocol/src/public-session-contract.ts";
import { makePluginFixtureWritable } from "../../../tests/helpers/plugin-activation.ts";

const packageRoot = resolve(import.meta.dirname, "..");
it("managed plan command, stages and actions survive restart and keep-data reinstall", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-plan-")));
  const workspaceDirectory = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspaceDirectory);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const artifact = join(packageRoot, "sypi-plan-0.1.0.tgz");
  const digest = `sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`;
  let app: PrivateRuntimeApplication | undefined;
  let connection: PrivateLocalConnection | undefined;
  let detach: (() => Promise<void>) | undefined;
  let serial = 0;
  const calls = vi.spyOn(ProcessPluginHost.prototype, "invoke");
  let refusalCount = 0;
  // oxlint-disable-next-line typescript/unbound-method -- Preserve the real admission method; every use below supplies the production ledger via .call.
  const originalAdmit = PluginEffectLedger.prototype.admit;
  const admission = vi
    .spyOn(PluginEffectLedger.prototype, "admit")
    .mockImplementation(function (this: PluginEffectLedger, params) {
      if (params.effect.kind === "state.read") {
        // Workspace writes are not a managed effect: the closed host schema refuses them.
        expect(() =>
          originalAdmit.call(this, {
            ...params,
            effect: {
              kind: "file.write",
              path: join(workspaceDirectory, "forbidden.txt"),
              text: "not written",
            },
          } as unknown as Parameters<PluginEffectLedger["admit"]>[0]),
        ).toThrow("invalid plugin host frame");
        expect(() =>
          originalAdmit.call(this, {
            ...params,
            effect: {
              kind: "network.request",
              destinationId: "forbidden",
              destinationRevision: "1",
              method: "POST",
              headers: {},
              body: "not sent",
            },
          }),
        ).toThrow("not-authorized");
        refusalCount++;
      }
      return originalAdmit.call(this, params);
    });
  async function connect() {
    app = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
    connection = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
      clientInstanceId: "plan-user",
    });
    const opened = parseRpcEnvelope(
      await connection.sendFrame(encodeRpcRequest("client.runtime.open", `open-${++serial}`, {})),
    );
    if (opened.kind !== "response" || !("result" in opened))
      throw new Error(JSON.stringify(opened));
    const snapshot = opened.result as unknown as PrivateRuntimeSnapshot;
    const replay = replayEventProjection(new TextEncoder().encode(snapshot.frame), []);
    if (replay.status !== "applied") throw new Error("Invalid runtime snapshot");
    const peer = createPluginClient(connection, portableContributionMode);
    detach = await peer.subscribeContributions(
      { attachmentId: "plan-panel", identity: replay.projection.identity, afterCursor: "0" },
      () => {},
      (error) => {
        throw error;
      },
    );
    let operationId: string | undefined;
    const command = async (text?: string) => {
      const current = await peer.contributionSnapshot("plan-panel");
      const record = current.snapshot.records.find(
        (entry) => entry.descriptor.kind === "command" && entry.descriptor.name === "plan",
      );
      if (!record) throw new Error("Plan command missing");
      const before = calls.mock.results.length;
      const admitted = await peer.invokePluginCommand({
        attachmentId: "plan-panel",
        command: { registrationId: record.registrationId, expectedRevision: record.revision },
        profileId: snapshot.profile.id,
        expectedConfigRevision: current.snapshot.configRevision,
        submissionId: `plan-${++serial}`,
        arguments: text === undefined ? null : { text },
      });
      expect(admitted).toMatchObject({ status: "admitted" });
      operationId = admitted.operationId;
      expect(calls.mock.results.length).toBe(before + 1);
      const result: unknown = await calls.mock.results[before]?.value;
      expect(result).toMatchObject({ status: "completed" });
      return result;
    };
    const action = async (
      nodeId: string,
      value: PublicParams<"client.view.action">["value"] = { kind: "press" },
      targetOperation = operationId,
    ) => {
      const current = await peer.contributionSnapshot("plan-panel");
      const binding = current.viewBindings.find(
        (entry) => entry.scope.viewId === "plan" && entry.target.operationId === targetOperation,
      );
      const handle = binding?.actions.find((entry) => entry.nodeId === nodeId)?.handle;
      if (!binding || !handle) throw new Error(`Missing action ${nodeId}`);
      expect(
        await peer.pluginViewAction({
          attachmentId: "plan-panel",
          target: binding.target,
          execution: binding.execution,
          scope: binding.scope,
          nodeId,
          ...handle,
          value,
        }),
      ).toMatchObject({ status: "accepted" });
    };
    return { peer, command, action };
  }
  async function close() {
    await detach?.();
    detach = undefined;
    await connection?.close();
    connection = undefined;
    await app?.close();
    app = undefined;
  }
  try {
    let route = await connect();
    expect(await route.peer.listPluginCommands("plan-panel")).toEqual([]);
    const review = await route.peer.reviewPlugin(artifact, digest);
    expect(review.binding.manifest.requestedCapabilities).toEqual([
      "state.read",
      "state.write",
      "presentation.publish",
    ]);
    expect((await route.peer.approvePlugin(review.reviewId)).packages[0]).toMatchObject({
      state: "active",
    });
    expect(await route.command("Inspect the migration before editing")).toMatchObject({
      output: {
        state: {
          plans: [{ text: "Inspect the migration before editing", completed: 0, done: false }],
        },
      },
    });
    await route.action("advance");
    expect(
      JSON.stringify((await route.peer.contributionSnapshot("plan-panel")).snapshot),
    ).toContain("[x] Outline");
    await route.action("stages", { kind: "input", text: '["Inspect", "Check risks"]' });
    await route.action("save");
    const oldOperation = (await route.peer.contributionSnapshot("plan-panel")).viewBindings.find(
      (entry) => entry.scope.viewId === "plan",
    )?.target.operationId;
    if (!oldOperation) throw new Error("Missing original plan view");
    expect(await route.command("Second plan")).toMatchObject({
      output: {
        state: {
          stages: ["Inspect", "Check risks"],
          plans: [
            { stages: ["Outline", "Review", "Verify"], completed: 1 },
            { text: "Second plan", stages: ["Inspect", "Check risks"] },
          ],
        },
      },
    });
    await route.action("advance", { kind: "press" }, oldOperation);
    expect(
      JSON.stringify((await route.peer.contributionSnapshot("plan-panel")).snapshot),
    ).toContain("revision-conflict");
    await route.action("done");
    expect(await route.command()).toMatchObject({
      output: {
        state: {
          plans: [
            { completed: 1, done: false },
            { completed: 2, done: true },
          ],
        },
      },
    });
    await close();
    route = await connect();
    expect(await route.command()).toMatchObject({
      output: {
        state: {
          stages: ["Inspect", "Check risks"],
          plans: [
            { text: "Inspect the migration before editing", completed: 1 },
            { text: "Second plan", done: true },
          ],
        },
      },
    });
    expect(await route.peer.removePlugin("local:sypi-plan", "plan", "drain", true)).toMatchObject({
      status: "removed",
    });
    expect(await route.peer.listPluginCommands("plan-panel")).toEqual([]);
    const reinstall = await route.peer.reviewPlugin(artifact, digest);
    await route.peer.approvePlugin(reinstall.reviewId);
    expect(await route.command()).toMatchObject({
      output: {
        state: {
          stages: ["Inspect", "Check risks"],
          plans: [{ completed: 1 }, { text: "Second plan", done: true }],
        },
      },
    });
    await route.action("previous");
    expect(
      JSON.stringify((await route.peer.contributionSnapshot("plan-panel")).snapshot),
    ).toContain("Inspect the migration before editing");
    expect(refusalCount).toBeGreaterThan(0);
    expect(existsSync(join(workspaceDirectory, "forbidden.txt"))).toBe(false);
  } finally {
    admission.mockRestore();
    calls.mockRestore();
    await close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
}, 20000);

it("packed core excludes the optional plan package", () => {
  const entries: string[] = [];
  t({
    sync: true,
    file: resolve(packageRoot, "../../.cache/package/sypi-0.5.0.tgz"),
    onReadEntry: (entry) => {
      entries.push(entry.path);
    },
  });
  expect(entries).toContain("package/dist/packages/runtime/src/main.js");
  expect(entries.filter((entry) => /(?:^|\/)plan(?:\/|\.js$)/u.test(entry))).toEqual([]);
});
