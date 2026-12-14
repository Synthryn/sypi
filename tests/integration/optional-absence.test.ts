import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import {
  portableContributionMode,
  type ContributionDescriptor,
} from "../../packages/protocol/src/plugin-contribution-contract.ts";
import type { PluginManifest } from "../../packages/protocol/src/schemas/plugin-manifest.ts";
import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../packages/protocol/src/rpc-envelope.ts";
import { connectPrivateLocalService } from "../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import { startPrivateRuntimeApplication } from "../../packages/runtime/src/service/application.ts";
import { openPrivateProfileStore } from "../../packages/runtime/src/profiles/private-store.ts";
import { ContributionRegistry } from "../../packages/runtime/src/plugins/contribution-registry.ts";
import { PluginCommandDispatcher } from "../../packages/runtime/src/plugins/dispatch.ts";
import { PluginEffectLedger } from "../../packages/runtime/src/plugins/effects.ts";
import { PluginGenerationRegistry } from "../../packages/runtime/src/plugins/generations.ts";
import { PluginEventPublisher } from "../../packages/runtime/src/plugins/hooks.ts";
import { PluginHostReservationModel } from "../../packages/runtime/src/plugins/host-reservations.ts";
import { inspectPluginInstallation } from "../../packages/runtime/src/plugins/install-plan.ts";
import { ProcessPluginHost } from "../../packages/runtime/src/plugins/process-host.ts";
import {
  activatePluginFixture,
  hostPlatform,
  makePluginFixtureWritable,
} from "../helpers/plugin-activation.ts";
import { toolSchema } from "../helpers/plugin-tools.ts";
import { notification, object, result } from "../helpers/service-provider-rpc.ts";

it("optional declarations stay absent until explicit host registration and disappear on detach", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-optional-absence-")));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const store = openPrivateProfileStore({ stateDirectory, workspaceDirectory });
  expect(
    store.create(
      {
        id: "profile",
        displayName: "Profile",
        revision: "saved",
        sections: {
          authReferences: { local: { credentialReference: "credential", modelReference: "model" } },
        },
      },
      [],
    ),
  ).toEqual([]);
  const handler = { id: "absence-command", inputContract: "json-v1", outputContract: "json-v1" };
  const command: ContributionDescriptor = {
    kind: "command",
    contributionId: "absence-command",
    name: "absence-command",
    description: "Neutral fixture command",
    placement: { surface: "command-palette", position: 0 },
    handler,
  };
  const tool: ContributionDescriptor = {
    kind: "tool",
    contributionId: "absence-tool",
    description: "absence-tool-instructions",
    handler: {
      id: "absence-tool",
      inputContract: "absence-input",
      outputContract: "absence-output",
    },
    inputSchemaRevision: "absence-input",
    outputSchemaRevision: "absence-output",
    inputSchema: toolSchema,
    outputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
    consent: { family: "plugin", capability: "tool.invoke" },
  };
  const manifest: PluginManifest = {
    manifestVersion: 1,
    identity: {
      origin: "fixture:absence",
      id: "neutral-absence",
      version: "1.0.0",
      digest: `sha256:${"a".repeat(64)}`,
    },
    hostProtocol: "1.x",
    platforms: [hostPlatform],
    dependencies: [],
    entry: { kind: "declarative" },
    runtimes: [],
    commands: [
      { id: command.contributionId, name: command.name, description: command.description },
    ],
    tools: [tool],
    hooks: [],
    ui: { portable: true, surfaces: [] },
    state: { schema: 1, concurrentGenerationWrites: true },
    requestedCapabilities: [],
    impact: {
      staticPrompt: ["absence-static-instructions"],
      conditionalPrompt: [
        { trigger: "absence-trigger", measurement: "absence-conditional-instructions" },
      ],
      modelCalls: { beforeInvocation: "none", afterInvocation: "none" },
      contextBytes: { status: "estimated", value: 0 },
      tokens: { status: "estimated", value: 0 },
    },
  };
  writeFileSync(join(root, "neutral-manifest.json"), JSON.stringify(manifest));
  const registry = new ContributionRegistry("absence", portableContributionMode);
  const generations = new PluginGenerationRegistry();
  const emptyGraph = { revision: "empty", packages: [] };
  generations.commit(emptyGraph, [], () => emptyGraph);
  const dispatcher = new PluginCommandDispatcher(registry, generations);
  const events = new PluginEventPublisher();
  const requests: string[] = [];
  const app = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    pluginRoute: { dispatcher, events, authenticateAttachment: () => false, permissions: () => [] },
    provider: {
      kind: "messages",
      label: "Offline absence",
      credentialReference: "credential",
      modelReference: "model",
      selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic-model" },
      maxOutputTokens: 32,
      fetcher: async (_url, init) => {
        if (typeof init?.body !== "string") throw new Error("Missing serialized provider request");
        requests.push(init.body);
        const response = [
          {
            type: "message_start",
            message: {
              id: "absence-response",
              type: "message",
              role: "assistant",
              model: "synthetic-model",
              content: [],
              usage: { input_tokens: 1, output_tokens: 0 },
            },
          },
          // A reply with words: an empty one is nudged (0a713cf87) and would send more requests.
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Done." } },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn", stop_sequence: null },
            usage: { output_tokens: 1 },
          },
          { type: "message_stop" },
        ];
        return new Response(
          response
            .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
            .join(""),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    },
  });
  const client = await connectPrivateLocalService({
    socketPath: app.socketPath,
    credentialPath: app.credentialPaths.user,
  });
  let host: ProcessPluginHost | undefined;
  let sequence = 0;
  const rpc = async (method: string, params: ControlObject = {}) =>
    object(
      result(
        parseRpcEnvelope(await client.sendFrame(encodeRpcRequest(method, ++sequence, params))),
      ),
    );
  const freshRequest = async () => {
    const opened = await rpc("client.runtime.open");
    const submissionId = `absence-${++sequence}`;
    const terminal = notification(
      client,
      "runtime.session.terminal",
      (notice) => object(notice.params)["submissionId"] === submissionId,
    );
    const previous = requests.length;
    expect(
      await rpc("client.session.submit", {
        sequenceId: submissionId,
        selectionRevision: opened["selectionRevision"],
        payload: { text: "Reply briefly." },
      }),
    ).toMatchObject({ status: "admitted" });
    expect(await terminal).toMatchObject({ params: { status: "completed" } });
    expect(requests).toHaveLength(previous + 1);
    const body = requests[previous];
    if (!body) throw new Error("Provider request not captured");
    expect(object(JSON.parse(body))["tools"]).toBeInstanceOf(Array);
    for (const marker of [
      manifest.identity.origin,
      manifest.identity.id,
      command.contributionId,
      tool.contributionId,
      tool.description,
      "schema-sentinel",
      ...manifest.impact.staticPrompt,
      ...manifest.impact.conditionalPrompt.flatMap(({ trigger, measurement }) => [
        trigger,
        measurement,
      ]),
    ])
      expect(body).not.toContain(marker);
  };
  try {
    const peer = createRemoteProfilePeer(client);
    await peer.openWorkspace();
    await peer.selectProfile("profile");
    expect(registry.discover()).toEqual([]);
    expect(generations.current().graph.packages).toEqual([]);
    await freshRequest();
    const configuration = store.loadProfile("profile");
    const revision = registry.revision;
    const inspected = await inspectPluginInstallation(
      {
        rootDirectory: root,
        manifestPaths: ["neutral-manifest.json"],
        requested: [manifest.identity],
      },
      [],
    );
    expect(inspected).toMatchObject({
      status: "inspection-only",
      installReady: false,
      authorizesInstallation: false,
      declared: {
        manifests: [{ identity: manifest.identity, commands: manifest.commands, tools: [tool] }],
      },
    });
    expect(registry.revision).toBe(revision);
    expect(registry.discover()).toEqual([]);
    expect(dispatcher.discover({ profileId: "profile" })).toEqual([]);
    expect(generations.current().graph.packages).toEqual([]);
    expect(store.loadProfile("profile")).toEqual(configuration);
    await freshRequest();
    const instance = {
      runtimeId: `private-${createHash("sha256").update(stateDirectory).digest("hex").slice(0, 32)}`,
      instanceId: "absence-instance",
      profileId: "profile",
      configRevision: "config",
      generation: "generation",
      stateNamespace: "absence-state",
      package: {
        origin: manifest.identity.origin,
        id: manifest.identity.id,
        digest: manifest.identity.digest,
        version: { major: 1, minor: 0, patch: 0 },
      },
    };
    // Prepare only the reviewed command binding; inspection itself never activates a package.
    await activatePluginFixture(root, instance, [command], [handler], generations);
    const scope = {
      runtimeId: instance.runtimeId,
      historyId: "history",
      sessionId: "session",
      profileId: "profile",
      configRevision: "config",
      generation: instance.generation,
      runId: "run",
      operationId: "barrier",
    };
    host = await ProcessPluginHost.start({
      executable: realpathSync(process.execPath),
      argv: [
        fileURLToPath(new URL("../fixtures/protocol-peer/live-peer.mjs", import.meta.url)),
        "route",
        JSON.stringify(instance.package),
        JSON.stringify([command]),
        JSON.stringify(portableContributionMode),
        registry.revision,
      ],
      cwd: root,
      env: {},
      stateRoot: root,
      instance,
      grants: { revision: "grants", actions: ["handler.invoke"] },
      readiness: { packageCompatible: true, currentAuthority: true, registrationValidators: true },
      handlers: [{ handler, validators: { input: () => true, output: () => true } }],
      ledger: new PluginHostReservationModel(),
      effects: new PluginEffectLedger({ current: () => ({ epoch: 0, allowed: true }) }, {}),
      events,
      generations,
      contributionMode: portableContributionMode,
      contributions: {
        registry,
        reviewed: [command],
        eligible: () => true,
        associated: () => true,
      },
      captureOccurrence: (_scope, deadline) => ({
        instance,
        operationId: null,
        runId: null,
        permissionMode: "declared",
        requestedCapabilities: [],
        permissionCeiling: [],
        deadline,
        purpose: "initialization",
        admittedConfig: {},
        registryLease: "barrier",
      }),
      captureObservation: (_params, deadline) => ({
        instance,
        operationId: null,
        runId: null,
        permissionMode: "declared",
        requestedCapabilities: [],
        permissionCeiling: [],
        deadline,
        purpose: "observation",
        admittedConfig: {},
        registryLease: "observation",
      }),
    });
    await host.ready;
    await host.invoke("barrier", scope, handler, "barrier");
    dispatcher.bind({ host, instance, eligible: () => true });
    expect(
      dispatcher.discover({ profileId: "profile" }).map(({ descriptor }) => descriptor),
    ).toEqual([command]);
    await host.shutdown("drained");
    dispatcher.unbind(instance.instanceId);
    expect(registry.discover()).toEqual([]);
    expect(dispatcher.discover({ profileId: "profile" })).toEqual([]);
    await freshRequest();
  } finally {
    await host?.shutdown("failed");
    await client.close();
    await app.waitForActiveDispatches();
    await app.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
});
