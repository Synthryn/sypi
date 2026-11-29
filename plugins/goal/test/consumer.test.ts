import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { t } from "tar";
import { declarations, handlers } from "../host/declarations.ts";
import { ProcessPluginHost } from "../../../packages/runtime/src/plugins/process-host.ts";
import { PluginHostReservationModel } from "../../../packages/runtime/src/plugins/host-state.ts";
import {
  PluginEffectLedger,
  PrivateEffectState,
} from "../../../packages/runtime/src/plugins/effects.ts";
import {
  PluginCommandDispatcher,
  PluginPresentationBackend,
  pluginConsentPreparation,
} from "../../../packages/runtime/src/plugins/dispatch.ts";
import { ContributionRegistry } from "../../../packages/runtime/src/plugins/contribution-registry.ts";
import { PluginGenerationRegistry } from "../../../packages/runtime/src/plugins/generations.ts";
import {
  PluginEventPublisher,
  type CommittedPluginEvent,
} from "../../../packages/runtime/src/plugins/hooks.ts";
import { activateLocalGraph } from "../../../packages/runtime/src/plugins/activation.ts";
import { InstallReceiptStore } from "../../../packages/runtime/src/plugins/install-receipts.ts";
import { PluginRemovalController } from "../../../packages/runtime/src/plugins/removal.ts";
import { makePluginFixtureWritable } from "../../../tests/helpers/plugin-activation.ts";
import { notification } from "../../../tests/helpers/service-provider-rpc.ts";
import type { ContributionMode } from "sypi/sdk/contributions";
import type { PluginManifest } from "../../../packages/protocol/src/schemas/plugin-manifest.ts";
import { startPrivateRuntimeApplication } from "../../../packages/runtime/src/service/application.ts";
import { connectPrivateLocalService } from "../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../packages/client/src/remote-profile-peer.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../packages/protocol/src/session-contract.ts";
import { openPrivateProfileStore } from "../../../packages/runtime/src/profiles/private-store.ts";
import type { GrantEnforcement } from "../../../packages/runtime/src/service/grants.ts";

const packageRoot = resolve(import.meta.dirname, "..");
const mode: ContributionMode = {
  protocol: { major: 1, minor: 1 },
  features: ["contribution.registry.v1", "contribution.portable.v1"],
  interactions: ["text"],
  limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
};
const capabilities = [
  "child.await",
  "child.cancel",
  "child.roles",
  "child.start",
  "child.status",
  "presentation.publish",
  "state.read",
  "state.write",
] as const;

it("installed goal uses application commands and consented model checkpoints across restart and removal without changing core continuity", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-goal-")));
  const workspace = join(root, "workspace");
  const stateDirectory = join(root, "application");
  mkdirSync(workspace);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const manifest = JSON.parse(
    readFileSync(join(packageRoot, "sypi-plugin.json"), "utf8"),
  ) as PluginManifest;
  const artifactPath = join(packageRoot, "sypi-goal-0.1.0.tgz");
  const sha256 = `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`;
  const review = { manifest, sha256 };
  const store = new InstallReceiptStore({
    stateDirectory: join(root, "receipts"),
    workspaceDirectory: workspace,
  });
  const profileStore = openPrivateProfileStore({ stateDirectory, workspaceDirectory: workspace });
  expect(
    profileStore.create(
      {
        id: "profile",
        displayName: "Goal user",
        revision: "saved",
        sections: {
          authReferences: { local: { credentialReference: "credential", modelReference: "model" } },
          pluginConfiguration: {
            local: {
              hostSelections: {
                loop: { kind: "core" },
                tools: [
                  {
                    origin: manifest.identity.origin,
                    packageId: "goal",
                    contributionId: "goal-checkpoint",
                  },
                ],
              },
            },
          },
        },
      },
      [],
    ),
  ).toEqual([]);
  const requests: ControlObject[] = [];
  let checkpoint: { progressNote: string; outcome: "checkpoint" | "unknown" } | undefined;
  let toolSent = false;
  let serial = 0;
  const start = async () => {
    const registry = new ContributionRegistry(`goal-${++serial}`, mode);
    const generations = new PluginGenerationRegistry();
    const initial = { revision: "initial", packages: [] };
    generations.commit(initial, [], () => initial);
    const events = new PluginEventPublisher();
    const dispatcher = new PluginCommandDispatcher(registry, generations);
    const presentation = new PluginPresentationBackend(registry, mode, () => true);
    let admitted: CommittedPluginEvent | undefined;
    const unlisten = events.listen((event) => {
      if (event.event.phase === "run.admitted") admitted = event;
    });
    let grants!: GrantEnforcement;
    let request!: Parameters<PluginCommandDispatcher["bindToolConsent"]>[1];
    const app = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory: workspace,
      pluginRoute: {
        dispatcher,
        events,
        contributions: { presentation, mode },
        authenticateAttachment: (_connection, attachment) => attachment === "goal-user",
        permissions: () => capabilities,
        bindConsent(g, r) {
          grants = g;
          request = r;
        },
      },
      provider: {
        kind: "messages",
        label: "Offline goal",
        credentialReference: "credential",
        modelReference: "model",
        selection: { accountId: "account", apiKey: "synthetic-key", model: "synthetic" },
        maxOutputTokens: 32,
        fetcher: async (_url, init) => {
          if (typeof init?.body !== "string") throw new Error("missing model body");
          const body = JSON.parse(init.body) as ControlObject;
          requests.push(body);
          const tool = checkpoint && !toolSent;
          const selected = (body["tools"] as ControlObject[] | undefined)?.find((entry) =>
            JSON.stringify(entry).includes("Persist a progress note"),
          );
          if (tool && !selected) throw new Error("selected checkpoint tool missing");
          if (tool) toolSent = true;
          const frames = [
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
            ...(tool
              ? [
                  {
                    type: "content_block_start",
                    index: 0,
                    content_block: {
                      type: "tool_use",
                      id: `call-${serial}`,
                      name: selected?.["name"],
                      input: {},
                    },
                  },
                  {
                    type: "content_block_delta",
                    index: 0,
                    delta: { type: "input_json_delta", partial_json: JSON.stringify(checkpoint) },
                  },
                  { type: "content_block_stop", index: 0 },
                ]
              : []),
            {
              type: "message_delta",
              delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null },
              usage: { output_tokens: 1 },
            },
            { type: "message_stop" },
          ];
          return new Response(
            frames
              .map((value) => `event: ${value.type}\ndata: ${JSON.stringify(value)}\n\n`)
              .join(""),
            { headers: { "content-type": "text/event-stream" } },
          );
        },
      },
    });
    const client = await connectPrivateLocalService({
      socketPath: app.socketPath,
      credentialPath: app.credentialPaths.user,
      clientInstanceId: "goal-user",
    });
    const peer = createRemoteProfilePeer(client);
    const approvals: string[] = [];
    const decisions: Promise<unknown>[] = [];
    const detachApproval = peer.onPluginApproval((approval) => {
      approvals.push(approval.selector.capability);
      decisions.push(peer.decidePluginApproval(approval, "allow-once"));
    });
    const rpc = async (method: string, params: ControlObject) => {
      const response = parseRpcEnvelope(
        await client.sendFrame(encodeRpcRequest(method, `rpc-${++serial}`, params)),
      );
      if (response.kind !== "response" || "error" in response)
        throw new Error(JSON.stringify(response));
      return response.result as ControlObject;
    };
    const submit = async (text: string) => {
      const opened = await rpc("client.runtime.open", {});
      const terminal = notification(client, "runtime.session.terminal");
      const submission = await rpc("client.session.submit", {
        sequenceId: `submit-${++serial}`,
        selectionRevision: opened["selectionRevision"],
        payload: { text },
      });
      expect(submission).toMatchObject({ status: "admitted" });
      const result = await terminal;
      const outcome = result.params as ControlObject;
      if (outcome["status"] !== "completed")
        throw new Error(
          `${text}: ${JSON.stringify({ status: outcome["status"], text: outcome["text"] })}; profile=${JSON.stringify(await rpc("client.profile.open", { profileId: "profile" }))}`,
        );
      await Promise.all(decisions);
    };
    await submit("Core continuity before goal installation");
    unlisten();
    if (!admitted || admitted.event.context.kind !== "operation")
      throw new Error("Missing core admission");
    const scope = admitted.event.context.scope;
    const instance = {
      runtimeId: scope.runtimeId,
      instanceId: `goal-${serial}`,
      profileId: scope.profileId,
      configRevision: scope.configRevision,
      generation: "pending",
      stateNamespace: "goal",
      package: {
        origin: manifest.identity.origin,
        id: "goal",
        version: { major: 0, minor: 1, patch: 0 },
        digest: sha256,
      },
    };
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
        const installed = graph.packages[0];
        if (!installed) throw new Error("Goal package missing");
        directory = installed.directory;
        instance.generation = graph.revision;
      },
      generations: { registry: generations, bindings: () => [{ instance, handlers, config: {} }] },
    });
    const state = new PrivateEffectState(join(root, "state"), workspace);
    const ledger = new PluginEffectLedger(
      {
        prepare: (effect, context, epoch) =>
          pluginConsentPreparation(grants, request)(effect, context, epoch),
        current: () => ({ epoch: 0, allowed: true }),
      },
      {
        "state.read": state,
        "state.compare-exchange": state,
        "presentation.publish": presentation,
      },
      undefined,
      mode,
    );
    const host = await ProcessPluginHost.start({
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
      childWork: true,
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
    });
    await host.ready;
    await host.registered;
    dispatcher.bind({ host, instance, eligible: () => true });
    const calls = vi.spyOn(host, "invoke");
    const command = async (text: string) => {
      const record = dispatcher
        .discover(scope.profileId)
        .find(({ descriptor }) => descriptor.kind === "command");
      if (!record) throw new Error("Goal command missing");
      await rpc("client.command.invoke", {
        attachmentId: "goal-user",
        command: { registrationId: record.registrationId, expectedRevision: record.revision },
        submissionId: `command-${++serial}`,
        profileId: scope.profileId,
        expectedConfigRevision: scope.configRevision,
        arguments: { text },
      });
      return calls.mock.results.at(-1)?.value;
    };
    return {
      app,
      client,
      host,
      dispatcher,
      presentation,
      generations,
      scope,
      instance,
      approvals,
      calls,
      command,
      submit,
      close: async () => {
        detachApproval();
        await client.close();
        await app.close();
        expect((await host.shutdown()).cleanup.status).toBe("complete");
      },
    };
  };
  let current: Awaited<ReturnType<typeof start>> | undefined;
  try {
    current = await start();
    expect(JSON.stringify(requests)).not.toContain("goal-checkpoint");
    const callsBefore = requests.length;
    expect(await current.command("Build a safe release")).toMatchObject({
      status: "completed",
      output: { status: "started", goalText: "Build a safe release" },
    });
    expect(requests).toHaveLength(callsBefore);
    checkpoint = { progressNote: "Build is complete; review remains", outcome: "checkpoint" };
    toolSent = false;
    await current.submit("Save this progress checkpoint");
    expect(await current.calls.mock.results.at(-1)?.value).toMatchObject({
      status: "completed",
      output: { status: "checkpointed" },
    });
    // Declared nested effects retain their separate installation permission ceiling.
    expect(current.approvals).toEqual(["tool.invoke"]);
    expect(JSON.stringify(current.presentation.snapshot())).toContain(
      "Build is complete; review remains",
    );
    expect(JSON.stringify(current.presentation.snapshot())).toContain(
      "Workflow: running\\nStep: 0\\n",
    );
    checkpoint = undefined;
    const sessionId = current.scope.sessionId;
    await current.close();
    current = undefined;
    current = await start();
    expect(current.scope.sessionId).toBe(sessionId);
    expect(await current.command("resume")).toMatchObject({
      status: "completed",
      output: {
        status: "resumed",
        goalText: "Build a safe release",
        progressNote: "Build is complete; review remains",
      },
    });
    checkpoint = { progressNote: "Deployment outcome unknown", outcome: "unknown" };
    toolSent = false;
    await current.submit("Record uncertain external result");
    const beforeResume = requests.length;
    expect(await current.command("resume")).toMatchObject({
      status: "unknown",
      effects: "unknown",
      reason: expect.any(String),
    });
    expect(requests).toHaveLength(beforeResume);
    expect(JSON.stringify(current.presentation.snapshot())).toContain("Deployment outcome unknown");
    checkpoint = undefined;
    const removal = new PluginRemovalController(store, current.generations);
    removal.bind({ host: current.host, instance: current.instance });
    expect(await removal.remove({ review, mode: "drain", uninstall: true })).toMatchObject({
      status: "removed",
    });
    expect(current.dispatcher.discover(current.scope.profileId)).toEqual([]);
    const beforeCore = requests.length;
    await current.submit("Continue core work without goal");
    expect(requests.length).toBeGreaterThan(beforeCore);
    expect(JSON.stringify(requests.slice(beforeCore).map((body) => body["tools"]))).not.toContain(
      "Persist a progress note",
    );
    const opened = parseRpcEnvelope(
      await current.client.sendFrame(encodeRpcRequest("client.runtime.open", "final", {})),
    );
    expect(JSON.stringify(opened)).toContain("Continue core work without goal");
  } finally {
    await current?.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
}, 20000);

it("core packed archive contains no goal code or package metadata", () => {
  const entries: string[] = [];
  t({
    sync: true,
    file: resolve(packageRoot, "../../.cache/package/sypi-0.5.0.tgz"),
    onReadEntry: (entry) => {
      entries.push(entry.path);
    },
  });
  expect(entries).toContain("package/dist/packages/runtime/src/main.js");
  expect(entries.filter((entry) => /(?:^|\/)goal(?:\/|\.js$)/u.test(entry))).toEqual([]);
});
