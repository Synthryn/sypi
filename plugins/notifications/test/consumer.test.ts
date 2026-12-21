import { version } from "../../../packages/runtime/src/package-version.ts";
import { createHash } from "node:crypto";
import {
  chmodSync,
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
import { listSync } from "tar";
import { declarations, handlers } from "../host/declarations.ts";
import { ProcessPluginHost } from "../../../packages/runtime/src/plugins/process-host.ts";
import { PluginHostReservationModel } from "../../../packages/runtime/src/plugins/host-reservations.ts";
import {
  PluginEffectLedger,
  PrivateEffectState,
  type EffectOccurrenceInput,
} from "../../../packages/runtime/src/plugins/effects.ts";
import { createDesktopBackend } from "../../../packages/runtime/src/plugins/backends/desktop.ts";
import { PluginCommandDispatcher } from "../../../packages/runtime/src/plugins/dispatch.ts";
import { PluginPresentationBackend } from "../../../packages/runtime/src/plugins/dispatch-presentation.ts";
import { ContributionRegistry } from "../../../packages/runtime/src/plugins/contribution-registry.ts";
import { PluginGenerationRegistry } from "../../../packages/runtime/src/plugins/generations.ts";
import {
  PluginEventPublisher,
  type CommittedPluginEvent,
} from "../../../packages/runtime/src/plugins/hooks.ts";
import { activateLocalGraph } from "../../../packages/runtime/src/plugins/activation.ts";
import { InstallReceiptStore } from "../../../packages/runtime/src/plugins/install-receipts.ts";
import { makePluginFixtureWritable } from "../../../tests/helpers/plugin-activation.ts";
import type { ContributionMode } from "@synthryn/sypi/sdk/contributions";
import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { PluginManifest } from "../../../packages/protocol/src/schemas/plugin-manifest.ts";
import { startPrivateRuntimeApplication } from "../../../packages/runtime/src/service/application.ts";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../packages/client/src/local-connection.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../packages/protocol/src/rpc-envelope.ts";
import type {
  ControlObject,
  ControlValue,
} from "../../../packages/protocol/src/session-contract.ts";
import type { PublicResult } from "../../../packages/protocol/src/public-session-methods.ts";

const packageRoot = resolve(import.meta.dirname, "..");
const mode: ContributionMode = {
  protocol: { major: 1, minor: 1 },
  features: [
    "contribution.registry.v1",
    "contribution.portable.v1",
    "contribution.observers.v1",
    "contribution.hooks.v1",
  ],
  interactions: ["text", "group", "input", "button"],
  limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
};
async function fixture(
  check: (f: {
    host: ProcessPluginHost;
    scope: PluginHostScope;
    presentation: PluginPresentationBackend;
    observe(
      this: void,
      phase:
        | "run.settled"
        | "run.blocked"
        | "approval.waiting"
        | "approval.resolved"
        | "session.attached",
      eventId: string,
      relatedId?: string,
    ): Promise<unknown>;
    command(this: void, preferences?: unknown): Promise<unknown>;
    delivered(this: void): string[];
    deny(this: void, value: boolean): void;
    advanceGraph(this: void): string;
    client: PrivateLocalConnection;
    rpc(this: void, method: string, params: ControlObject): Promise<ControlObject>;
  }) => Promise<void>,
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-notifications-")));
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  mkdirSync(join(root, "application"), { mode: 0o700 });
  const output = join(root, "desktop.log");
  const executable = join(root, "osascript");
  writeFileSync(executable, `#!/bin/sh\nprintf '%s\\n' "$4" >> '${output}'\n`);
  chmodSync(executable, 0o700);
  const registry = new ContributionRegistry("notifications", mode);
  const generations = new PluginGenerationRegistry();
  const events = new PluginEventPublisher();
  const initial = { revision: "initial", packages: [] };
  generations.commit(initial, [], () => initial);
  const dispatcher = new PluginCommandDispatcher(registry, generations);
  const presentation = new PluginPresentationBackend(registry, mode, () => true);
  let admitted: CommittedPluginEvent | undefined;
  const unlisten = events.listen((value) => {
    if (value.event.phase === "run.admitted") admitted = value;
  });
  let modelCalls = 0;
  const application = await startPrivateRuntimeApplication({
    stateDirectory: join(root, "application"),
    workspaceDirectory: workspace,
    pluginRoute: {
      dispatcher,
      events,
      contributions: { presentation, mode },
      authenticateAttachment: (_connection, attachment) => attachment === "notifications",
      permissions: () => ["desktop.submit", "presentation.publish", "state.read", "state.write"],
    },
    provider: {
      kind: "messages",
      label: "Offline notifications",
      credentialReference: "credential",
      modelReference: "model",
      selection: { accountId: "account", apiKey: "synthetic", model: "synthetic" },
      maxOutputTokens: 32,
      fetcher: async () => {
        modelCalls++;
        return new Response(
          [
            {
              type: "message_start",
              message: {
                id: "message",
                type: "message",
                role: "assistant",
                model: "synthetic",
                content: [],
                usage: { input_tokens: 1, output_tokens: 0 },
              },
            },
            {
              type: "message_delta",
              delta: { stop_reason: "end_turn", stop_sequence: null },
              usage: { output_tokens: 0 },
            },
            { type: "message_stop" },
          ]
            .map((value) => `event: ${value.type}\ndata: ${JSON.stringify(value)}\n\n`)
            .join(""),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    },
  });
  const client = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
    clientInstanceId: "notifications-user",
  });
  let rpcSerial = 0;
  const rpc = async (method: string, params: ControlObject) => {
    const response = parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest(method, `rpc-${++rpcSerial}`, params)),
    );
    if (response.kind !== "response" || "error" in response)
      throw new Error(JSON.stringify(response));
    return response.result as ControlObject;
  };
  const opened = await rpc("client.runtime.open", {});
  // The repository targets ES2022, which lacks Promise.withResolvers.
  let finish!: () => void;
  const terminal = new Promise<void>((settle) => {
    finish = settle;
  });
  const detach = client.onFrame((frame) => {
    const notice = parseRpcEnvelope(frame);
    if (notice.kind === "notification" && notice.method === "runtime.session.terminal") finish();
  });
  const selectionRevision = opened["selectionRevision"];
  if (typeof selectionRevision !== "string") throw new Error("missing selection revision");
  await rpc("client.session.submit", {
    sequenceId: "warmup",
    selectionRevision,
    payload: { text: "capture configuration" },
  });
  await terminal;
  detach();
  unlisten();
  if (!admitted || admitted.event.context.kind !== "operation")
    throw new Error("missing application admission");
  const originalScope = admitted.event.context.scope;
  const baselineModelCalls = modelCalls;
  const manifest = JSON.parse(
    readFileSync(join(packageRoot, "sypi-plugin.json"), "utf8"),
  ) as PluginManifest;
  const artifactPath = join(packageRoot, "sypi-notifications-0.1.0.tgz");
  const sha256 = `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`;
  const instance = {
    runtimeId: originalScope.runtimeId,
    instanceId: "notifications",
    profileId: originalScope.profileId,
    configRevision: originalScope.configRevision,
    generation: "pending",
    stateNamespace: "notifications",
    package: {
      origin: manifest.identity.origin,
      id: manifest.identity.id,
      version: { major: 0, minor: 1, patch: 0 },
      digest: sha256,
    },
  };
  const store = new InstallReceiptStore({
    stateDirectory: join(root, "receipts"),
    workspaceDirectory: workspace,
  });
  const review = { manifest, sha256 };
  let directory = "";
  await activateLocalGraph(store, {
    packages: [{ artifactPath, review, approvalReceipt: store.approve(review, "test-user") }],
    requested: [manifest.identity],
    qualification: {
      hostProtocol: "1.1.0",
      platform: `${process.platform}-${process.arch}`,
      runtimes: { node: "22.23.2" },
    },
    ready: async (graph) => {
      const selected = graph.packages[0];
      if (!selected) throw new Error("Installed notification package missing");
      directory = selected.directory;
      instance.generation = graph.revision;
    },
    generations: { registry: generations, bindings: () => [{ instance, handlers, config: {} }] },
  });
  const scope = {
    runtimeId: originalScope.runtimeId,
    historyId: originalScope.historyId,
    sessionId: originalScope.sessionId,
    profileId: originalScope.profileId,
    configRevision: originalScope.configRevision,
    generation: instance.generation,
    runId: "run",
    operationId: "operation",
  };
  const state = new PrivateEffectState(join(root, "state"), workspace);
  let denied = false;
  const capabilities = [
    "desktop.submit",
    "presentation.publish",
    "state.read",
    "state.write",
    "network.request",
  ] as const;
  const ledger = new PluginEffectLedger(
    {
      current: (_owner, capability) => ({
        epoch: 0,
        allowed: capability.kind !== "desktop.submit" || !denied,
      }),
    },
    {
      "state.read": state,
      "state.compare-exchange": state,
      "presentation.publish": presentation,
      "desktop.submit": createDesktopBackend({ platform: "darwin", osascriptPath: executable }),
      "network.request": {
        capMs: 1000,
        async prepare() {
          return {
            async dispatch() {
              return { statusCode: 503 };
            },
            release() {},
          };
        },
      },
    },
    undefined,
    mode,
  );
  const capture = (operation: PluginHostScope, deadline: number): EffectOccurrenceInput => ({
    instance,
    identity: {
      runtimeId: operation.runtimeId,
      historyId: operation.historyId,
      sessionId: operation.sessionId,
    },
    operationId: operation.operationId,
    runId: operation.runId,
    permissionMode: "declared",
    requestedCapabilities: capabilities,
    permissionCeiling: capabilities,
    deadline,
    purpose: "invocation",
    admittedConfig: {},
    registryLease: "notifications",
  });
  let host: ProcessPluginHost | undefined;
  let serial = 0;
  try {
    host = await ProcessPluginHost.start({
      executable: realpathSync(process.execPath),
      argv: [join(directory, "dist/main.js")],
      cwd: directory,
      env: {
        SYPI_PLUGIN_PACKAGE: JSON.stringify(instance.package),
        SYPI_PLUGIN_REGISTRY_REVISION: registry.revision,
      },
      stateRoot: root,
      instance,
      ledger: new PluginHostReservationModel(),
      grants: { revision: "grants", actions: ["handler.invoke", "operation.cancel-own"] },
      readiness: { packageCompatible: true, currentAuthority: true, registrationValidators: true },
      handlers: handlers.map((handler) => ({
        handler,
        validators: { input: () => true, output: () => true },
      })),
      effects: ledger,
      events,
      generations,
      contributionMode: mode,
      contributions: {
        registry,
        reviewed: declarations,
        eligible: () => true,
        associated: () => true,
      },
      captureOccurrence: (s, deadline) =>
        dispatcher.captureOccurrence(instance, s, deadline, {
          permissionMode: "declared",
          requestedCapabilities: capabilities,
        }),
      captureObservation: (p, deadline) => ({
        ...capture(p.event.context.kind === "operation" ? p.event.context.scope : scope, deadline),
        ...(p.event.context.kind === "session"
          ? {
              identity: p.event.context,
              operationId: null,
              runId: null,
            }
          : {}),
        purpose: "observation",
      }),
    });
    await host.ready;
    await host.registered;
    const peer = host;
    dispatcher.bind({ host: peer, instance, eligible: () => true });
    const calls = vi.spyOn(peer, "invoke");
    const command = async (preferences?: unknown) => {
      const record = dispatcher
        .discover({ profileId: scope.profileId })
        .find(({ descriptor }) => descriptor.kind === "command");
      if (!record) throw new Error("notification command unavailable");
      await rpc("client.command.invoke", {
        attachmentId: "notifications",
        command: { registrationId: record.registrationId, expectedRevision: record.revision },
        submissionId: `command-${++serial}`,
        profileId: scope.profileId,
        expectedConfigRevision: scope.configRevision,
        arguments: preferences === undefined ? {} : { preferences: preferences as ControlValue },
      });
      return calls.mock.results.at(-1)?.value;
    };
    expect(await command()).toMatchObject({ status: "completed", output: { status: "Ready" } });
    await check({
      host,
      scope,
      presentation,
      command,
      advanceGraph: () => {
        const current = generations.current();
        const graph = { ...current.graph, revision: `${current.graph.revision}-unrelated` };
        generations.commit(graph, current.bindings, () => graph);
        scope.generation = graph.revision;
        return instance.generation;
      },
      client,
      rpc,
      deny: (value) => {
        denied = value;
      },
      delivered: () => {
        try {
          return readFileSync(output, "utf8").trim().split("\n");
        } catch {
          return [];
        }
      },
      observe: async (phase, eventId, relatedId = "approval") => {
        let complete!: (value: unknown) => void;
        let fail!: (error: unknown) => void;
        const delivered = new Promise<unknown>((settle, reject) => {
          complete = settle;
          fail = reject;
        });
        const observe = peer.observe.bind(peer);
        const observation = vi.spyOn(peer, "observe").mockImplementation(async (params) => {
          try {
            const result = await observe(params);
            complete(result);
            return result;
          } catch (error) {
            fail(error);
            throw error;
          }
        });
        try {
          events.publish({
            origin: {
              profileId: scope.profileId,
              configRevision: scope.configRevision,
              submissionId: phase === "session.attached" ? null : "warmup",
            },
            event: {
              phase,
              context:
                phase === "session.attached"
                  ? {
                      kind: "session",
                      runtimeId: scope.runtimeId,
                      historyId: scope.historyId,
                      sessionId: scope.sessionId,
                    }
                  : { kind: "operation", scope },
              eventId,
              revision: "1",
              outcome:
                phase === "approval.waiting" || phase === "run.blocked" ? "pending" : "completed",
              relatedId,
              subject: { kind: "none" },
            },
          });
          return await delivered;
        } finally {
          observation.mockRestore();
        }
      },
    });
    expect(modelCalls).toBe(baselineModelCalls);
  } catch (error) {
    const result = await host?.shutdown("failed");
    throw new Error(`${String(error)}; stderr=${result?.stderr.toString()}`, { cause: error });
  } finally {
    await client.close();
    await application.close();
    const cleanup = host ? (await host.shutdown()).cleanup.status : "not_started";
    expect(["complete", "not_started"]).toContain(cleanup);
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
}

it("installed notification consumer handles one event without model calls and suppresses duplicate or quiet delivery", async () => {
  await fixture(async ({ observe, delivered, command, scope }) => {
    expect(await observe("run.settled", "first")).toMatchObject({ status: "observed" });
    expect(delivered()).toEqual(["Run completed"]);
    await observe("run.settled", "first");
    expect(delivered()).toHaveLength(1);
    const minute = new Date().getUTCHours() * 60 + new Date().getUTCMinutes();
    await command({
      revision: "quiet",
      profileId: scope.profileId,
      triggers: ["run.completed"],
      channels: ["native", "terminal"],
      priority: "normal",
      quietHours: { timeZone: "UTC", startMinute: minute, endMinute: (minute + 2) % 1440 },
      externalDestinationId: null,
    });
    await observe("run.settled", "quiet");
    expect(delivered()).toHaveLength(1);
  });
});
it("retained notification host acknowledges a newer graph event and publishes its owned presentation", async () => {
  await fixture(async ({ advanceGraph, scope, observe, presentation, delivered }) => {
    const hostGeneration = advanceGraph();
    expect(scope.generation).not.toBe(hostGeneration);
    expect(await observe("run.settled", "newer-graph")).toMatchObject({ status: "observed" });
    expect(delivered()).toEqual(["Run completed"]);
    expect(
      presentation.snapshot().find(({ occurrence }) => occurrence.operationId === scope.operationId)
        ?.delivery,
    ).toMatchObject({
      kind: "panel",
      view: {
        execution: { generation: hostGeneration, runId: scope.runId },
        scope: { pluginGeneration: hostGeneration },
        fallback: { text: "normal: Run completed (submitted, not proof of visibility)" },
      },
    });
    expect(scope.generation).not.toBe(hostGeneration);
  });
});
it("notification preferences persist through generic state compare exchange", async () => {
  await fixture(async ({ command, scope, rpc }) => {
    const policy = {
      revision: "saved",
      profileId: scope.profileId,
      triggers: ["approval.waiting"],
      channels: ["terminal"],
      priority: "low",
      quietHours: null,
      externalDestinationId: null,
    };
    expect(await command(policy)).toMatchObject({
      status: "completed",
      output: { status: "Preferences saved", policy },
    });
    const replacement = (await rpc("client.contributions.snapshot", {
      attachmentId: "notifications",
    })) as unknown as PublicResult<"client.contributions.snapshot">;
    const binding = replacement.viewBindings[0];
    const save = binding?.actions.find(({ nodeId }) => nodeId === "save")?.handle;
    if (!binding || !save) throw new Error("preferences save handle missing");
    await rpc("client.view.action", {
      attachmentId: "notifications",
      target: binding.target,
      execution: binding.execution,
      scope: binding.scope,
      nodeId: "save",
      ...save,
      value: { kind: "press" },
    });
    expect(await command()).toMatchObject({
      status: "completed",
      output: { status: "Preferences saved", policy },
    });
    expect(await command()).toMatchObject({ status: "completed", output: { policy } });
  });
});
it("notification preferences are edited without the profile id and refused in plain words", async () => {
  await fixture(async ({ command }) => {
    const edited = {
      triggers: ["run.failed"],
      channels: ["terminal"],
      priority: "high",
      quietHours: null,
      externalDestinationId: null,
    };
    expect(await command(edited)).toMatchObject({
      status: "completed",
      output: { status: "Preferences saved", policy: { ...edited, revision: "default" } },
    });
    expect(await command({ ...edited, priority: "urgent" })).toMatchObject({
      output: {
        status: "Preferences not saved: check the events, channels, priority and quiet hours.",
      },
    });
  });
});
it("denied desktop permission refuses delivery with a permitted control", async () => {
  await fixture(async ({ observe, delivered, deny, presentation }) => {
    deny(true);
    await observe("run.settled", "denied");
    expect(delivered()).toEqual([]);
    expect(JSON.stringify(presentation.snapshot())).toContain("not-authorized");
    deny(false);
    await observe("run.settled", "allowed");
    expect(delivered()).toEqual(["Run completed"]);
  });
});
it("session notifications publish owned terminal status, suppression and delivery failures through the host", async () => {
  await fixture(async ({ observe, delivered, command, scope, deny, presentation }) => {
    const policy = {
      revision: "session",
      profileId: scope.profileId,
      triggers: ["session.attached"],
      channels: ["terminal", "native"],
      priority: "normal",
      quietHours: null,
      externalDestinationId: null,
    };
    const status = () =>
      presentation.snapshot().find(({ delivery }) => delivery.kind === "notification")?.delivery;
    await command(policy);
    await observe("session.attached", "session-permitted");
    expect(delivered()).toEqual(["Session attached"]);
    expect(status()).toMatchObject({
      kind: "notification",
      target: {
        identity: {
          runtimeId: scope.runtimeId,
          historyId: scope.historyId,
          sessionId: scope.sessionId,
        },
        operationId: null,
      },
      execution: { profileId: scope.profileId, configRevision: scope.configRevision, runId: null },
      text: expect.stringContaining("Session attached"),
    });
    await command({ ...policy, triggers: [] });
    await observe("session.attached", "session-suppressed");
    expect(delivered()).toEqual(["Session attached"]);
    expect(status()).toMatchObject({ text: expect.stringContaining("Session attached") });
    await command(policy);
    deny(true);
    await observe("session.attached", "session-native-denied");
    expect(delivered()).toEqual(["Session attached"]);
    expect(status()).toMatchObject({ text: expect.stringContaining("native delivery failed:") });
    await command({
      ...policy,
      channels: ["terminal", "external"],
      externalDestinationId: "alerts",
      destinations: [{ id: "alerts", revision: "destination", adapter: "webhook" }],
    });
    await observe("session.attached", "session-external-failed");
    expect(status()).toMatchObject({ text: expect.stringContaining("External delivery failed") });
  });
});
it("approval waiting produces one high-priority notification and resolution clears it", async () => {
  await fixture(async ({ observe, delivered, command, presentation }) => {
    await observe("approval.waiting", "waiting");
    await observe("approval.waiting", "waiting");
    expect(delivered()).toEqual(["Approval requested"]);
    expect(JSON.stringify(presentation.snapshot())).toContain("high: Approval requested");
    expect(await command()).toMatchObject({ output: { pendingApprovals: 1 } });
    await observe("approval.resolved", "resolved");
    expect(
      presentation.snapshot().find(({ occurrence }) => occurrence.operationId === "operation")
        ?.delivery,
    ).toMatchObject({
      kind: "panel",
      view: {
        root: {
          children: expect.arrayContaining([
            expect.objectContaining({
              nodeId: "status",
              text: "Approval resolved; pending approvals: 0",
            }),
          ]),
        },
      },
    });
    expect(await command()).toMatchObject({ output: { pendingApprovals: 0 } });
    expect(delivered()).toHaveLength(1);
  });
});

it("installed consumer coalesces approval publications without suppressing unrelated blocked alerts", async () => {
  await fixture(async ({ observe, delivered, presentation, command, scope }) => {
    await observe("approval.waiting", "approval-waiting", "approval");
    const approvalPresentation = presentation.snapshot();
    await observe("run.blocked", "approval-blocked", "approval");
    expect(delivered()).toEqual(["Approval requested"]);
    expect(presentation.snapshot()).toEqual(approvalPresentation);

    await observe("run.blocked", "unrelated-blocked", "other-blocker");
    expect(delivered()).toEqual(["Approval requested", "Run blocked"]);

    await command({
      revision: "blocked-only",
      profileId: scope.profileId,
      triggers: ["run.blocked"],
      channels: ["terminal", "native"],
      priority: "normal",
      quietHours: null,
      externalDestinationId: null,
    });
    await observe("approval.waiting", "disabled-waiting", "second-approval");
    await observe("run.blocked", "enabled-blocked", "second-approval");
    expect(delivered()).toEqual(["Approval requested", "Run blocked", "Run blocked"]);
  });
});

it("contribution notices outlive the authenticated subscription request", async () => {
  await fixture(async ({ command, scope, rpc, client }) => {
    const identity = {
      runtimeId: scope.runtimeId,
      historyId: scope.historyId,
      sessionId: scope.sessionId,
    };
    await rpc("client.session.subscribe", {
      attachmentId: "notifications",
      identity,
      afterCursor: "0",
    });
    // This completed round trip proves the subscription request scope has ended.
    await rpc("client.contributions.snapshot", { attachmentId: "notifications" });
    let settleNotice!: () => void;
    // ES2022 does not expose Promise.withResolvers.
    const notice = new Promise<void>((settle) => {
      settleNotice = settle;
    });
    const unlisten = client.onFrame((frame) => {
      const decoded = parseRpcEnvelope(frame);
      if (decoded.kind === "notification" && decoded.method === "runtime.contributions.changed")
        settleNotice();
    });
    try {
      await command();
      await expect(notice).resolves.toBeUndefined();
    } finally {
      unlisten();
    }
  });
});

it("core packed archive contains no notifications code", () => {
  const entries: string[] = [];
  listSync({
    file: resolve(packageRoot, `../../.cache/package/synthryn-sypi-${version()}.tgz`),
    onEntry: (entry) => {
      entries.push(entry.path);
    },
  });
  expect(entries).toContain("package/dist/packages/runtime/src/main.js");
  expect(entries.filter((entry) => /(?:^|\/)notifications(?:\/|\.js$)/u.test(entry))).toEqual([]);
});
