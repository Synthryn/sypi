import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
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
import { alive, reply, scratch } from "./helpers.ts";

const packageRoot = resolve(import.meta.dirname, "..");
const ORIGIN = "local:sypi-debugger";
const TOOLS = [
  "debug.launch",
  "debug.breakpoints",
  "debug.continue",
  "debug.step",
  "debug.pause",
  "debug.stack",
  "debug.variables",
  "debug.evaluate",
  "debug.stop",
];
// What each scripted user message makes the model call: a description prefix and the input.
const PLAN: Record<string, { tool: string; input: Record<string, unknown> }> = {
  "Break at add": {
    tool: "Set, clear or list breakpoints",
    input: { action: "set", file: "app.js", line: 2, condition: "b === 2" },
  },
  Launch: { tool: "Run a program under", input: { program: "app.js", args: ["hi"] } },
  Stack: { tool: "List the call stack", input: {} },
  Variables: { tool: "Read variables", input: { depth: 0 } },
  Evaluate: { tool: "Evaluate an expression", input: { expression: "a + b * 10" } },
  Step: { tool: "Step the stopped", input: { kind: "over" } },
  Continue: { tool: "Resume the stopped", input: {} },
  "Launch loop": {
    tool: "Run a program under",
    input: { program: "loop.js", stopOnEntry: true },
  },
  "Evaluate pid": { tool: "Evaluate an expression", input: { expression: "process.pid" } },
  Stop: { tool: "End the debugging session", input: {} },
};

it("debugs a program through the runtime: consent, breakpoint, stack, variables, evaluate, panel, and dies with the runtime", async () => {
  const root = scratch("app");
  const workspaceDirectory = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspaceDirectory);
  mkdirSync(stateDirectory, { mode: 0o700 });
  for (const name of ["app.js", "loop.js"])
    copyFileSync(join(packageRoot, "test/fixtures", name), join(workspaceDirectory, name));
  copyFileSync(
    join(packageRoot, "test/fixtures/package.json"),
    join(workspaceDirectory, "package.json"),
  );
  expect(
    openPrivateProfileStore({ stateDirectory, workspaceDirectory }).create(
      {
        id: "debug-profile",
        displayName: "Debug",
        revision: "saved",
        sections: {
          authReferences: {
            local: { credentialReference: "credential", modelReference: "model" },
          },
          pluginConfiguration: {
            local: {
              hostSelections: {
                loop: { kind: "core" },
                tools: TOOLS.map((contributionId) => ({
                  origin: ORIGIN,
                  packageId: "debugger",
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
  const artifact = join(packageRoot, "sypi-debugger-0.1.0.tgz");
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
          const asked = Object.keys(PLAN)
            .toSorted((a, b) => b.length - a.length)
            .find((key) => typeof latest === "string" && latest.startsWith(key));
          const step = asked ? PLAN[asked] : undefined;
          const tool = step && body.tools.find((entry) => entry.description.startsWith(step.tool));
          if (step && tool)
            return reply({ type: "tool_use", id: "call", name: tool.name, input: step.input });
          return reply({ type: "text", text: "Done" });
        },
      },
    });
    connection = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
      clientInstanceId: "debug-user",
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
      { attachmentId: "debug-panel", identity: replay.projection.identity, afterCursor: "0" },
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

    const approver = createRemoteProfilePeer(connection);
    stopConsent = approver.onPluginApproval((approval) => {
      consents.push({ operation: approval.operation });
      const refuse = [...denied].some((code) => approval.operation.includes(code));
      void approver.decidePluginApproval(approval, refuse ? "deny" : "allow-once");
    });
    let operationId: string | undefined;
    const panel = async () =>
      JSON.stringify((await peer.contributionSnapshot("debug-panel")).snapshot);
    const command = async () => {
      const current = await peer.contributionSnapshot("debug-panel");
      const record = current.snapshot.records.find(
        (entry) => entry.descriptor.kind === "command" && entry.descriptor.name === "debug",
      );
      if (!record) throw new Error("debug command missing");
      const before = calls.mock.results.length;
      const admitted = await peer.invokePluginCommand({
        attachmentId: "debug-panel",
        command: { registrationId: record.registrationId, expectedRevision: record.revision },
        profileId: snapshot.profile.id,
        expectedConfigRevision: current.snapshot.configRevision,
        submissionId: `debug-${++serial}`,
        arguments: null,
      });
      expect(admitted).toMatchObject({ status: "admitted" });
      operationId = admitted.operationId;
      await calls.mock.results[before]?.value;
      return panel();
    };
    const press = async (nodeId: string) => {
      const current = await peer.contributionSnapshot("debug-panel");
      const binding = current.viewBindings.find(
        (entry) => entry.scope.viewId === "debug" && entry.target.operationId === operationId,
      );
      const handle = binding?.actions.find((entry) => entry.nodeId === nodeId)?.handle;
      if (!binding || !handle) throw new Error(`Missing action ${nodeId}`);
      await peer.pluginViewAction({
        attachmentId: "debug-panel",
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

    // Before anything runs the panel explains the adapters and shows no program.
    expect(await command()).toContain("Nothing is being debugged");

    // A breakpoint can be set before the program exists.
    await turn("Break at add");
    expect(lastResult()).toContain("waiting for launch");

    // Launching asks every time, shows what will run, and a refusal runs nothing.
    consents.length = 0;
    denied.add("app.js");
    await turn("Launch");
    expect(consents).toHaveLength(1);
    expect(await panel()).toContain("Nothing is being debugged");
    denied.clear();
    consents.length = 0;
    await turn("Launch");
    expect(consents[0]?.operation).toContain("app.js");
    expect(lastResult()).toContain("Stopped (breakpoint) in add");
    expect(lastResult()).toContain("> 2 |   const sum = a + b;");

    // The panel follows the call: stopped, with the stack and the breakpoint.
    const stopped = await panel();
    expect(stopped).toContain("Stopped (breakpoint) in add");
    expect(stopped).toContain("Step over");

    await turn("Stack");
    expect(lastResult()).toContain("add");
    await turn("Variables");
    expect(lastResult()).toContain("b");
    await turn("Evaluate");
    expect(consents.at(-1)?.operation).toContain("a + b * 10");
    expect(lastResult()).toContain("a + b * 10 = 21");
    await turn("Step");
    expect(lastResult()).toContain("Stepped over.");

    // The Continue button runs the program to its end.
    await command();
    const ended = await press("ctl:continue");
    expect(ended).toContain("The program ended with exit code 3");
    expect(ended).toContain("total 3 hi");

    // A program stopped at entry dies with the runtime.
    await turn("Launch loop");
    await turn("Evaluate pid");
    const pid = Number(/process\.pid = (\d+)/u.exec(lastResult())?.[1]);
    expect(alive(pid)).toBe(true);
    stopConsent();
    stopConsent = undefined;
    await detach();
    detach = undefined;
    await connection.close();
    connection = undefined;
    await app.close();
    app = undefined;
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 8000 });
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
