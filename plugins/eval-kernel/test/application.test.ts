import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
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
import { alive, PYTHON_PLOT, reply, scratch } from "./helpers.ts";

const packageRoot = resolve(import.meta.dirname, "..");
const ORIGIN = "local:sypi-eval-kernel";
const TABLE = "rows = [{'name': 'ada', 'score': 3}, {'name': 'bob', 'score': 5}]\nrows";

const CELLS: Record<string, { language: string; code: string }> = {
  "Run table": { language: "python", code: TABLE },
  "Run plot": { language: "python", code: PYTHON_PLOT },
  "Run again": { language: "python", code: "len(rows)" },
};

it("installs, asks consent showing the code, keeps state, returns a table and an image, resets and dies with the runtime", async () => {
  const root = scratch("app");
  const workspaceDirectory = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspaceDirectory);
  mkdirSync(stateDirectory, { mode: 0o700 });
  expect(
    openPrivateProfileStore({ stateDirectory, workspaceDirectory }).create(
      {
        id: "eval-profile",
        displayName: "Eval",
        revision: "saved",
        sections: {
          authReferences: {
            local: { credentialReference: "credential", modelReference: "model" },
          },
          pluginConfiguration: {
            local: {
              hostSelections: {
                loop: { kind: "core" },
                tools: ["eval.run", "eval.reset"].map((contributionId) => ({
                  origin: ORIGIN,
                  packageId: "eval-kernel",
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
  const artifact = join(packageRoot, "sypi-eval-kernel-0.1.0.tgz");
  const digest = `sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`;
  const calls = vi.spyOn(ProcessPluginHost.prototype, "invoke");
  const requests: { messages: unknown; tools: { name: string; description: string }[] }[] = [];
  const consents: { operation: string }[] = [];
  const denied = new Set<string>();
  let app: PrivateRuntimeApplication | undefined;
  let connection: PrivateLocalConnection | undefined;
  let detach: (() => Promise<void>) | undefined;
  let stopConsent: (() => void) | undefined;
  let serial = 0;
  let kernelPid = 0;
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
          const latest = (body.messages as { content: unknown }[]).at(-1)?.content;
          const run = body.tools.find((entry) => entry.description.startsWith("Run one cell"));
          const stop = body.tools.find((entry) => entry.description.startsWith("Stop the Python"));
          const asked = Object.keys(CELLS).find(
            (key) => typeof latest === "string" && latest.startsWith(key),
          );
          if (run && asked)
            return reply({ type: "tool_use", id: "call", name: run.name, input: CELLS[asked] });
          if (stop && typeof latest === "string" && latest.startsWith("Reset"))
            return reply({ type: "tool_use", id: "reset", name: stop.name, input: {} });
          return reply({ type: "text", text: "Done" });
        },
      },
    });
    connection = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
      clientInstanceId: "eval-user",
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
      { attachmentId: "eval-panel", identity: replay.projection.identity, afterCursor: "0" },
      () => {},
      (error) => {
        throw error;
      },
    );
    const review = await peer.reviewPlugin(artifact, digest);
    // Cells reach tools, agents and models (86128a3d7) and register jobs, so review shows each grant.
    expect(review.binding.manifest.requestedCapabilities).toEqual([
      "presentation.publish",
      "job.register",
      "tool.catalog",
      "tool.nested",
      "model.background",
      "child.roles",
      "child.start",
      "child.await",
      "child.status",
      "child.cancel",
    ]);
    expect((await peer.approvePlugin(review.reviewId)).packages[0]).toMatchObject({
      state: "active",
    });

    // The user answers every consent prompt the host raises for a tool call.
    const approver = createRemoteProfilePeer(connection);
    stopConsent = approver.onPluginApproval((approval) => {
      consents.push({ operation: approval.operation });
      const refuse = [...denied].some((code) => approval.operation.includes(code));
      void approver.decidePluginApproval(approval, refuse ? "deny" : "allow-once");
    });
    let operationId: string | undefined;
    const panel = async () =>
      JSON.stringify((await peer.contributionSnapshot("eval-panel")).snapshot);
    // Panels of earlier calls stay in the snapshot, so the newest one is the last.
    const newestPid = async () => Number([...(await panel()).matchAll(/pid (\d+)/gu)].at(-1)?.[1]);
    const command = async () => {
      const current = await peer.contributionSnapshot("eval-panel");
      const record = current.snapshot.records.find(
        (entry) => entry.descriptor.kind === "command" && entry.descriptor.name === "eval",
      );
      if (!record) throw new Error("eval command missing");
      const before = calls.mock.results.length;
      const admitted = await peer.invokePluginCommand({
        attachmentId: "eval-panel",
        command: { registrationId: record.registrationId, expectedRevision: record.revision },
        profileId: snapshot.profile.id,
        expectedConfigRevision: current.snapshot.configRevision,
        submissionId: `eval-${++serial}`,
        arguments: null,
      });
      expect(admitted).toMatchObject({ status: "admitted" });
      operationId = admitted.operationId;
      await calls.mock.results[before]?.value;
      return panel();
    };
    const press = async (nodeId: string) => {
      const current = await peer.contributionSnapshot("eval-panel");
      const binding = current.viewBindings.find(
        (entry) => entry.scope.viewId === "eval" && entry.target.operationId === operationId,
      );
      const handle = binding?.actions.find((entry) => entry.nodeId === nodeId)?.handle;
      if (!binding || !handle) throw new Error(`Missing action ${nodeId}`);
      await peer.pluginViewAction({
        attachmentId: "eval-panel",
        target: binding.target,
        execution: binding.execution,
        scope: binding.scope,
        nodeId,
        ...handle,
        value: { kind: "press" },
      });
      return panel();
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

    // The panel shows both kernels off before any cell has run.
    expect(await command()).toContain("not running");

    // A denied call runs nothing: no kernel starts.
    denied.add("rows = [");
    await turn("Run table");
    expect(consents).toHaveLength(1);
    expect(await panel()).not.toContain("pid ");
    expect(lastResult()).not.toContain('\\"ok\\":true');
    denied.clear();

    // The approval carries the language and the whole code, and the cell returns a table.
    consents.length = 0;
    await turn("Run table");
    expect(consents).toHaveLength(1);
    expect(consents[0]?.operation).toContain("python");
    expect(consents[0]?.operation).toContain("rows = [{");
    expect(lastResult()).toContain("ada");
    expect(lastResult()).toContain("score");

    // The panel follows the call, and a later cell sees the variable from the first.
    const running = await panel();
    expect(running).toContain("idle");
    expect(running).toMatch(/pid (\d+)/u);
    kernelPid = Number(/pid (\d+)/u.exec(running)?.[1]);
    expect(alive(kernelPid)).toBe(true);
    await turn("Run again");
    expect(lastResult()).toContain("2");
    expect(await panel()).toContain("2 cells");

    // A picture is saved in the workspace and its path returned for the inline image.
    await turn("Run plot");
    const saved = readdirSync(join(workspaceDirectory, ".sypi", "eval"));
    expect(saved).toHaveLength(1);
    const name = saved[0] ?? "";
    expect(
      readFileSync(join(workspaceDirectory, ".sypi", "eval", name))
        .subarray(1, 4)
        .toString(),
    ).toBe("PNG");
    expect(lastResult()).toContain(`.sypi/eval/${name}`);

    // Reset from the panel stops the kernel; the next cell starts empty.
    await command();
    expect(await press("reset:python")).toContain("not running");
    await vi.waitFor(() => expect(alive(kernelPid)).toBe(false));
    await turn("Run again");
    expect(lastResult()).toContain("NameError");
    kernelPid = await newestPid();
    expect(alive(kernelPid)).toBe(true);

    // The model can reset too.
    await turn("Reset");
    expect(lastResult()).toContain("Reset Python");
    await vi.waitFor(() => expect(alive(kernelPid)).toBe(false));

    // A kernel running when the runtime closes does not outlive it.
    await turn("Run table");
    kernelPid = await newestPid();
    expect(alive(kernelPid)).toBe(true);
    stopConsent();
    stopConsent = undefined;
    await detach();
    detach = undefined;
    await connection.close();
    connection = undefined;
    await app.close();
    app = undefined;
    await vi.waitFor(() => expect(alive(kernelPid)).toBe(false), { timeout: 8000 });
    expect(existsSync(join(workspaceDirectory, ".sypi", "eval"))).toBe(true);
  } finally {
    calls.mockRestore();
    stopConsent?.();
    await detach?.();
    await connection?.close();
    await app?.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
}, 90000);
