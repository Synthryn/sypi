import { realpathSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi, type MockInstance } from "vitest";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { PluginGenerationRegistry } from "../../../../packages/runtime/src/plugins/generations.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import { PluginHostReservationModel } from "../../../../packages/runtime/src/plugins/host-reservations.ts";
import { ContributionRegistry } from "../../../../packages/runtime/src/plugins/contribution-registry.ts";
import {
  PluginEffectLedger,
  PrivateEffectState,
  type EffectOccurrenceInput,
  type EffectAuthority,
} from "../../../../packages/runtime/src/plugins/effects.ts";
import type { ContributionMode } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import {
  PluginEventPublisher,
  type CommittedPluginEvent,
} from "../../../../packages/runtime/src/plugins/hooks.ts";
import { PluginCommandDispatcher } from "../../../../packages/runtime/src/plugins/dispatch.ts";
import { PluginPresentationBackend } from "../../../../packages/runtime/src/plugins/dispatch-presentation.ts";
import { pluginConsentPreparation } from "../../../../packages/runtime/src/plugins/dispatch-effects.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
  type RpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import {
  activatePluginFixture,
  makePluginFixtureWritable,
} from "../../../helpers/plugin-activation.ts";
import { DatabaseSync } from "node:sqlite";
import {
  applyGrantCommand,
  type AuthoritySnapshot,
} from "../../../../packages/runtime/src/permissions/grants.ts";
import {
  createRemoteProfilePeer,
  type PluginApproval,
} from "../../../../packages/client/src/remote-profile-peer.ts";

it("plugin cannot mint consent and changed package destination cannot reuse a grant", async () => {
  const root = realpathSync(
    mkdtempSync(join(realpathSync(tmpdir()), "sypi-plugin-route-consent-")),
  );
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const mode: ContributionMode = {
    protocol: { major: 1, minor: 1 },
    features: ["contribution.registry.v1"],
    interactions: [],
    limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 2 },
  };
  let prepare!: NonNullable<EffectAuthority["prepare"]>;
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    pluginRoute: {
      dispatcher: new PluginCommandDispatcher(
        new ContributionRegistry("consent", mode),
        new PluginGenerationRegistry(),
      ),
      events: new PluginEventPublisher(),
      authenticateAttachment: () => false,
      permissions: () => [],
      bindConsent(grants, request) {
        prepare = pluginConsentPreparation(grants, request);
      },
    },
  });
  const database = new DatabaseSync(join(stateDirectory, "journal.sqlite"), { readOnly: true });
  const client = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  const plugin = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.plugin,
  });
  const peer = createRemoteProfilePeer(client);
  let serial = 0;
  const rpc = async (method: string, params: ControlObject = {}) => {
    const reply = parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest(method, ++serial, params)),
    );
    if (reply.kind !== "response" || "error" in reply) throw new Error(JSON.stringify(reply));
    return reply.result as ControlObject;
  };
  let notice!: (approval: PluginApproval) => void;
  const nextNotice = () =>
    new Promise<PluginApproval>((resolve) => {
      notice = resolve;
    });
  const detach = peer.onPluginApproval((approval) => notice(approval));
  let dispatched = 0;
  const ledger = new PluginEffectLedger(
    {
      prepare,
      current(occurrence) {
        const snapshot = applyGrantCommand(database, {
          kind: "read",
          profileId: occurrence.instance.profileId,
        }) as AuthoritySnapshot;
        return { epoch: snapshot.epoch, allowed: true };
      },
    },
    {
      "network.request": {
        capMs: 10000,
        async prepare() {
          return {
            async dispatch() {
              dispatched++;
              return { statusCode: 200, body: "controlled" };
            },
            release() {},
          };
        },
      },
    },
  );
  try {
    const opened = await rpc("client.runtime.open");
    const profileId = (opened["profile"] as ControlObject)["id"] as string;
    const action = (
      destinationId = "reviewed",
      digest = "reviewed-digest",
      revision = "destination:1",
    ) => {
      const occurrenceId = ledger.issue({
        instance: {
          runtimeId: "runtime",
          instanceId: "instance",
          profileId,
          configRevision: "config",
          generation: "generation",
          stateNamespace: "private",
          package: {
            origin: "local",
            id: "controlled",
            digest,
            version: { major: 1, minor: 0, patch: 0 },
          },
        },
        operationId: "operation",
        runId: "run",
        permissionMode: "inherit-profile",
        requestedCapabilities: [],
        permissionCeiling: ["network.request"],
        deadline: performance.now() + 10000,
        purpose: "invocation",
        admittedConfig: {},
        registryLease: "lease",
      });
      return ledger.admit({
        instanceId: "instance",
        occurrenceId,
        remainingMs: 10000,
        effect: {
          kind: "network.request",
          destinationId,
          destinationRevision: revision,
          method: "POST",
          headers: {},
          body: "exact body",
        },
      });
    };
    const firstNotice = nextNotice();
    const first = ledger.execute(action());
    const approval = await firstNotice;
    expect(JSON.parse(approval.operation)).toMatchObject({
      kind: "network.request",
      destinationId: "reviewed",
      body: "exact body",
    });
    const offers = await peer.getPluginApprovalOffers(approval);
    expect(offers.profileId).toBe(profileId);
    const forged = parseRpcEnvelope(
      await plugin.sendFrame(
        encodeRpcRequest("client.plugin.approval.decide", "self-grant", {
          approval: approval as unknown as ControlObject,
          decision: "allow-once",
        }),
      ),
    );
    expect(forged).toMatchObject({ error: { message: "user principal required" } });
    const expansion = parseRpcEnvelope(
      await client.sendFrame(
        encodeRpcRequest("client.plugin.approval.decide", "expanded", {
          approval: {
            ...approval,
            selector: { ...approval.selector, destinationId: "unreviewed" },
          } as unknown as ControlObject,
          decision: "allow-once",
        }),
      ),
    );
    expect(expansion).toHaveProperty("error");
    expect(dispatched).toBe(0);
    const created = await rpc("client.profile.create", { displayName: "Other" });
    const otherId = ((created["result"] as ControlObject)["profile"] as ControlObject)["id"];
    await rpc("client.profile.select", { profileId: otherId });
    const all = offers.offers.find((offer) => offer.scope.kind === "all-workspaces");
    if (!all) throw new Error("missing all-workspace offer");
    await peer.decidePluginApproval(approval, "always-all", {
      displayed: offers,
      offerId: all.id,
      highRiskConfirmed: true,
    });
    expect(await first).toMatchObject({ status: "completed", effects: "known" });
    await peer.decidePluginApproval(approval, "always-all", {
      displayed: offers,
      offerId: all.id,
      highRiskConfirmed: true,
    });
    expect(dispatched).toBe(1);
    expect((await peer.listProfileGrants(profileId)).grants).toHaveLength(1);
    expect((await peer.listProfileGrants(otherId as string)).grants).toEqual([]);
    expect(await ledger.execute(action())).toMatchObject({ status: "completed" });
    expect(dispatched).toBe(2);
    for (const changed of [
      action("other"),
      action("reviewed", "changed-digest"),
      action("reviewed", "reviewed-digest", "destination:2"),
    ]) {
      const changedNotice = nextNotice();
      const pending = ledger.execute(changed);
      const target = await changedNotice;
      await peer.decidePluginApproval(target, "deny");
      expect(await pending).toMatchObject({ status: "refused", effects: "none" });
      expect(dispatched).toBe(2);
    }
  } finally {
    detach();
    await plugin.close();
    await client.close();
    database.close();
    await application.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("generation one callbacks retain their lease while generation two owns new admissions", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-route-generations-")));
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  const journal = await openJournal(join(root, "journal.sqlite"));
  const generations = new PluginGenerationRegistry();
  const profiles = new ProfileDraftCatalog({
    profiles: new Map([
      [
        "profile",
        {
          status: "available",
          definition: {
            id: "profile",
            displayName: "Profile",
            revision: "saved:1",
            sections: {},
          },
        },
      ],
    ]),
    schemas: {
      authReferences: { kind: "object", fields: {} },
      appearance: { kind: "object", fields: {} },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    },
    builtin: {
      revision: "builtin:1",
      sections: {
        authReferences: {},
        appearance: {},
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
  const runtime = new RuntimeFileExecutionOwner({
    workspaceRoot: workspace,
    profiles,
    journal,
    generations,
    policy: { grants: [] },
    owner: {
      requestEdit: async () => undefined,
      isRevoked: async () => false,
      isRevokedNow: () => false,
    },
  });
  const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
  const input = (submissionId: string) => ({
    scope: { identity, clientId: "client", submissionId },
    profileId: "profile",
    message: { text: submissionId },
  });
  const mode: ContributionMode = {
    protocol: { major: 1, minor: 1 },
    features: ["contribution.registry.v1"],
    interactions: [],
    limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 2 },
  };
  const registry = new ContributionRegistry("generations", mode);
  const instance = {
    runtimeId: "runtime",
    instanceId: "instance",
    profileId: "profile",
    configRevision: "config",
    generation: "one",
    stateNamespace: "state",
    package: {
      origin: "fixture",
      id: "route",
      digest: "digest",
      version: { major: 1, minor: 0, patch: 0 },
    },
  };
  const handler = { id: "control", inputContract: "json-v1", outputContract: "json-v1" };
  const command = {
    kind: "command" as const,
    contributionId: "control",
    name: "control",
    description: "Control",
    handler,
    placement: { surface: "command-palette" as const, position: 0 },
  };
  await activatePluginFixture(root, instance, [command], [handler], generations);
  const scope = {
    ...identity,
    profileId: "profile",
    configRevision: "config",
    generation: instance.generation,
    runId: "run",
    operationId: "operation",
  };
  let entered!: () => void;
  const callbackEntered = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const effects: EffectOccurrenceInput[] = [];
  const state = new PrivateEffectState(join(root, "private"), workspace);
  const ledger = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: true }) },
    {
      "state.read": {
        capMs: 10000,
        async prepare(effect, context) {
          const slot = await state.prepare(effect, context);
          return {
            async dispatch() {
              const value = await slot.dispatch();
              effects.push(context.occurrence);
              entered();
              return value;
            },
            release: () => slot.release(),
          };
        },
      },
    },
    undefined,
    mode,
  );
  const capture = (deadline: number): EffectOccurrenceInput => ({
    instance,
    deadline,
    operationId: scope.operationId,
    runId: scope.runId,
    purpose: "invocation",
    permissionMode: "declared",
    requestedCapabilities: ["state.read"],
    permissionCeiling: ["state.read"],
    admittedConfig: { original: true },
    registryLease: "original",
  });
  let host: ProcessPluginHost | undefined;
  const leases: { release(): void }[] = [];
  try {
    host = await ProcessPluginHost.start({
      executable: realpathSync(process.execPath),
      argv: [
        fileURLToPath(new URL("../../../fixtures/protocol-peer/live-peer.mjs", import.meta.url)),
        "route",
        JSON.stringify(instance.package),
        JSON.stringify([command]),
        JSON.stringify(mode),
        registry.revision,
      ],
      cwd: root,
      env: {},
      stateRoot: root,
      instance,
      ledger: new PluginHostReservationModel(),
      grants: { revision: "grants", actions: ["handler.invoke"] },
      readiness: { packageCompatible: true, currentAuthority: true, registrationValidators: true },
      handlers: [{ handler, validators: { input: () => true, output: () => true } }],
      effects: ledger,
      events: new PluginEventPublisher(),
      generations,
      contributionMode: mode,
      contributions: {
        registry,
        reviewed: [command],
        eligible: () => true,
        associated: () => true,
      },
      captureOccurrence: (_scope, deadline) => capture(deadline),
      captureObservation: (_params, deadline) => ({ ...capture(deadline), purpose: "observation" }),
    });
    await host.ready;
    await host.invoke("barrier", scope, handler, "barrier");
    const pendingAdmission = runtime.submit(input("old"));
    expect(generations.drainStatus(instance.generation).references["queued-work"]).toBe(1);
    const second = { revision: "two", packages: [] };
    generations.commit(second, [], () => second);
    const old = await pendingAdmission;
    expect(old.status).toBe("admitted");
    if (old.status !== "admitted") throw new Error("old admission refused");
    if (old.admission.generationLease) leases.push(old.admission.generationLease);
    expect(old.execution.generation).toBe(instance.generation);
    const observation = host.observe({
      instanceId: instance.instanceId,
      observationId: "held",
      subscriptionId: "subscription",
      streamId: "stream",
      sequence: "1",
      handler,
      remainingMs: 10000,
      origin: { profileId: "profile", configRevision: "config", submissionId: "old" },
      event: {
        phase: "run.settled",
        context: { kind: "operation", scope },
        eventId: "settled",
        revision: "1",
        outcome: "completed",
        relatedId: "hold",
        subject: { kind: "none" },
      },
    });
    await callbackEntered;
    expect(generations.drainStatus(instance.generation).references["callback"]).toBeGreaterThan(0);
    expect(() => generations.retire(instance.generation)).toThrow("generation not drained");
    const fresh = await runtime.submit(input("new"));
    if (fresh.status !== "admitted") throw new Error("new admission refused");
    if (fresh.admission.generationLease) leases.push(fresh.admission.generationLease);
    expect(fresh.execution.generation).toBe("two");
    expect(effects).toHaveLength(1);
    expect(effects[0]).toMatchObject({
      instance: { generation: instance.generation },
      admittedConfig: { original: true },
    });
    await host.invoke("release", scope, handler, "release");
    expect((await observation).status).toBe("observed");
    expect(generations.drainStatus(instance.generation).references["callback"]).toBe(0);
    old.admission.generationLease?.release();
  } catch (error) {
    const result = await host?.shutdown("failed");
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}; peer stderr: ${result?.stderr.toString()}`,
      { cause: error },
    );
  } finally {
    for (const lease of leases) lease.release();
    const cleanup = host ? (await host.shutdown("failed")).cleanup.status : "not_started";
    expect(["complete", "not_started"]).toContain(cleanup);
    await journal.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
  expect(generations.drainStatus(instance.generation).drained).toBe(true);
  expect(generations.drainStatus("two").drained).toBe(true);
});

it.each([false, true])(
  "sessions avoid unobserved plugin events (route configured: %s)",
  async (route) => {
    const root = realpathSync(
      mkdtempSync(join(realpathSync(tmpdir()), "sypi-core-only-sessions-")),
    );
    const workspaceDirectory = join(root, "workspace");
    const stateDirectory = join(root, "state");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory);
    const publish = vi.spyOn(PluginEventPublisher.prototype, "publish").mockImplementation(() => {
      throw new Error("core-only sessions must not publish plugin events");
    });
    const commit = vi.spyOn(PluginEventPublisher.prototype, "commit").mockImplementation(() => {
      throw new Error("core-only sessions must not commit plugin events");
    });
    let application: PrivateRuntimeApplication | undefined;
    let client: PrivateLocalConnection | undefined;
    try {
      application = await startPrivateRuntimeApplication({
        stateDirectory,
        workspaceDirectory,
        ...(route
          ? {
              pluginRoute: {
                dispatcher: new PluginCommandDispatcher(
                  new ContributionRegistry("unobserved", {
                    protocol: { major: 1, minor: 1 },
                    features: ["contribution.registry.v1"],
                    interactions: [],
                    limits: {
                      frameBytes: 65536,
                      nesting: 16,
                      collectionEntries: 128,
                      queueEvents: 2,
                    },
                  }),
                  new PluginGenerationRegistry(),
                ),
                events: new PluginEventPublisher(),
                authenticateAttachment: () => false,
                permissions: () => [],
              },
            }
          : {}),
      });
      client = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
      });
      const owner = client;
      let serial = 0;
      const rpc = async (method: string, params: ControlObject = {}) => {
        const reply = parseRpcEnvelope(
          await owner.sendFrame(encodeRpcRequest(method, `core-${++serial}`, params)),
        );
        if (reply.kind !== "response" || "error" in reply) throw new Error(JSON.stringify(reply));
        return reply.result as ControlObject;
      };
      const first = await rpc("client.runtime.open");
      const firstId = (first["profile"] as ControlObject)["id"];
      const created = await rpc("client.profile.create", { displayName: "Second" });
      const secondId = ((created["result"] as ControlObject)["profile"] as ControlObject)["id"];
      const second = await rpc("client.profile.select", { profileId: secondId });
      expect((second["profile"] as ControlObject)["id"]).toBe(secondId);
      const restored = await rpc("client.profile.select", { profileId: firstId });
      expect(restored["projection"]).toEqual(first["projection"]);
      await rpc("client.profile.select", { profileId: secondId });
      const deleted = await rpc("client.profile.delete", { profileId: secondId });
      // Deleting the selected profile switches to a new unbound fallback, never another profile.
      const fallback = deleted["snapshot"] as ControlObject;
      expect(fallback["onboarding"]).toBe("profile-deleted");
      expect([firstId, secondId]).not.toContain((fallback["profile"] as ControlObject)["id"]);
      await client.close();
      await application.close();
      expect(publish).not.toHaveBeenCalled();
      expect(commit).not.toHaveBeenCalled();
    } finally {
      await client?.close();
      await application?.close();
      publish.mockRestore();
      commit.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it("application publishes captured session lifecycle and scoped run message and model events without transcript payloads", async () => {
  const root = realpathSync(
    mkdtempSync(join(realpathSync(tmpdir()), "sypi-application-observers-")),
  );
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const mode: ContributionMode = {
    protocol: { major: 1, minor: 1 },
    features: ["contribution.registry.v1"],
    interactions: [],
    limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 2 },
  };
  const generations = new PluginGenerationRegistry();
  const graph = { revision: "application-generation", packages: [] };
  generations.commit(graph, [], () => graph);
  const events = new PluginEventPublisher();
  events.listen(({ event }) => expect(event.context.kind).toMatch(/^(session|operation)$/u));
  const captures: CommittedPluginEvent[] = [];
  const publish = events.publish.bind(events);
  const observation = vi.spyOn(events, "publish").mockImplementation((input) => {
    captures.push(structuredClone(input));
    publish(input);
  });
  const response = [
    {
      type: "message_start",
      message: {
        id: "message",
        type: "message",
        role: "assistant",
        model: "synthetic-model",
        content: [],
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "private-answer" },
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ]
    .map((value) => `event: ${value.type}\ndata: ${JSON.stringify(value)}\n\n`)
    .join("");
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    pluginRoute: {
      dispatcher: new PluginCommandDispatcher(
        new ContributionRegistry("application", mode),
        generations,
      ),
      events,
      authenticateAttachment: () => false,
      permissions: () => [],
    },
    provider: {
      kind: "messages",
      label: "Offline route",
      credentialReference: "credential",
      modelReference: "model",
      selection: { accountId: "account", apiKey: "private-credential", model: "synthetic-model" },
      maxOutputTokens: 32,
      fetcher: async () =>
        new Response(response, { headers: { "content-type": "text/event-stream" } }),
    },
  });
  let client: PrivateLocalConnection | undefined;
  let admitted: CommittedPluginEvent | undefined;
  try {
    client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
      clientInstanceId: "route-user",
    });
    const opened = parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest("client.runtime.open", "open", {})),
    );
    if (opened.kind !== "response" || "error" in opened) throw new Error("open failed");
    const snapshot = opened.result as ControlObject;
    let settle!: () => void;
    const terminal = new Promise<void>((resolve) => {
      settle = resolve;
    });
    client.onFrame((frame) => {
      const notice = parseRpcEnvelope(frame);
      if (notice.kind === "notification" && notice.method === "runtime.session.terminal") settle();
    });
    const result = parseRpcEnvelope(
      await client.sendFrame(
        encodeRpcRequest("client.session.submit", "submit", {
          sequenceId: "observed-submission",
          selectionRevision: snapshot["selectionRevision"],
          payload: { text: "private-message" },
        }),
      ),
    );
    expect(result.kind).toBe("response");
    if (result.kind !== "response" || "error" in result) throw new Error(JSON.stringify(result));
    await terminal;
    await application.waitForActiveDispatches();
    const operationCaptures = captures.filter(({ event }) => event.context.kind === "operation");
    admitted = operationCaptures[0];
    expect(operationCaptures.map(({ event }) => event.phase)).toEqual([
      "run.admitted",
      "message.admitted",
      "run.started",
      "message.committed",
      "model.requested",
      "model.completed",
      "model.usage",
      "message.committed",
      "run.settled",
    ]);
    const usage = operationCaptures.find(({ event }) => event.phase === "model.usage")?.event.usage;
    expect(usage?.modelId).toEqual(expect.any(String));
    expect(usage && Object.keys(usage).toSorted()).toEqual([
      "cacheWriteTokens",
      "cachedInputTokens",
      "costUsd",
      "finishedAtMs",
      "inputTokens",
      "modelId",
      "outputTokens",
      "provider",
    ]);
    const origin = operationCaptures[0]?.origin;
    expect(origin?.submissionId).toBe("observed-submission");
    expect(operationCaptures.length).toBeGreaterThan(0);
    expect(
      operationCaptures.every(
        ({ origin: value }) => JSON.stringify(value) === JSON.stringify(origin),
      ),
    ).toBe(true);
    expect(
      operationCaptures.every(
        ({ event }) =>
          event.context.kind === "operation" &&
          event.context.scope.generation === "application-generation",
      ),
    ).toBe(true);
    expect(captures.at(-1)?.event.outcome).toBe("completed");
    expect(JSON.stringify(captures)).not.toContain("private-message");
    expect(JSON.stringify(captures)).not.toContain("private-answer");
    expect(JSON.stringify(captures)).not.toContain("private-credential");
    expect(generations.drainStatus("application-generation").drained).toBe(true);
    await client.close();
    await application.close();
    const lifecycle = captures.filter(({ event }) => event.context.kind === "session");
    expect(lifecycle.map(({ event }) => event.phase)).toEqual([
      "session.opened",
      "session.attached",
      "session.detached",
      "session.closed",
    ]);
    expect(lifecycle).toHaveLength(4);
    const context = admitted?.event.context;
    expect(context?.kind).toBe("operation");
    const identity = context?.kind === "operation" ? context.scope : undefined;
    // Message admission resolves a new config; session lifecycle must keep its opening capture.
    expect(lifecycle[0]?.origin.configRevision).not.toBe(admitted?.origin.configRevision);
    for (const captured of lifecycle) {
      expect(captured.origin).toEqual({
        ...lifecycle[0]?.origin,
        profileId: admitted?.origin.profileId,
        submissionId: null,
      });
      expect(captured.event.context).toEqual({
        kind: "session",
        runtimeId: identity?.runtimeId,
        historyId: identity?.historyId,
        sessionId: identity?.sessionId,
      });
    }
  } finally {
    await client?.close();
    await application.close();
    observation.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([
  [false, 0],
  [true, 0],
  [false, 1],
])(
  "profile switches balance captured session attachments (deletion fallback: %s, deleted session: %i)",
  async (deleteSelected, deletedOwner) => {
    const root = realpathSync(
      mkdtempSync(join(realpathSync(tmpdir()), "sypi-route-profile-switch-")),
    );
    const stateDirectory = join(root, "state");
    const workspaceDirectory = join(root, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory);
    const mode: ContributionMode = {
      protocol: { major: 1, minor: 1 },
      features: ["contribution.registry.v1"],
      interactions: [],
      limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 2 },
    };
    const events = new PluginEventPublisher();
    events.listen(({ event }) => expect(event.context.kind).toMatch(/^(session|configuration)$/u));
    const captures: CommittedPluginEvent[] = [];
    const publish = events.publish.bind(events);
    const observation = vi.spyOn(events, "publish").mockImplementation((input) => {
      captures.push(structuredClone(input));
      publish(input);
    });
    const application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      pluginRoute: {
        dispatcher: new PluginCommandDispatcher(
          new ContributionRegistry("profile-switch", mode),
          new PluginGenerationRegistry(),
        ),
        events,
        authenticateAttachment: () => false,
        permissions: () => [],
      },
    });
    let client: PrivateLocalConnection | undefined;
    try {
      client = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
      });
      const owner = client;
      let serial = 0;
      const rpc = async (method: string, params: ControlObject = {}) => {
        const reply = parseRpcEnvelope(
          await owner.sendFrame(encodeRpcRequest(method, `switch-${++serial}`, params)),
        );
        if (reply.kind !== "response" || "error" in reply) throw new Error(JSON.stringify(reply));
        return reply.result as ControlObject;
      };
      const first = await rpc("client.runtime.open");
      const firstId = (first["profile"] as ControlObject)["id"];
      const created = await rpc("client.profile.create", { displayName: "Second" });
      const secondId = ((created["result"] as ControlObject)["profile"] as ControlObject)["id"];
      const second = await rpc("client.profile.select", { profileId: secondId });
      expect((second["profile"] as ControlObject)["id"]).toBe(secondId);
      await rpc("client.profile.select", { profileId: secondId });
      await rpc("client.runtime.open");
      expect(captures.map(({ event }) => event.phase)).toEqual([
        "session.opened",
        "session.attached",
        "session.opened",
        "session.detached",
        "session.attached",
      ]);
      const current = deleteSelected
        ? (await rpc("client.profile.delete", { profileId: secondId }))["snapshot"]
        : second;
      const currentId = ((current as ControlObject)["profile"] as ControlObject)["id"];
      // Deleting the selected profile switches to a new unbound fallback, never another profile.
      expect([firstId, secondId].indexOf(currentId)).toBe(deleteSelected ? -1 : 1);
      expect(captures.slice(-2).map(({ event }) => event.phase)).toEqual([
        "session.detached",
        "session.attached",
      ]);
      // Deleting a saved chat ends it for plugins; each direction between the two profiles.
      const ownerId = [firstId, secondId][deletedOwner];
      if (deletedOwner === 1) await rpc("client.profile.select", { profileId: firstId as string });
      const shownId = deletedOwner === 1 ? firstId : currentId;
      const gone = captures.filter(({ event }) => event.phase === "session.opened")[deletedOwner]
        ?.event.context;
      if (gone?.kind !== "session") throw new Error("no opened session");
      const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
      const saved = {
        identity: {
          runtimeId: gone.runtimeId,
          historyId: gone.historyId,
          sessionId: gone.sessionId,
        },
        clientId: "client",
        submissionId: "saved",
        profileId: ownerId as string,
      };
      await journal.admit({ scope: saved, payload: { text: "saved" } });
      await journal.conversation.appendRecord({
        ...saved,
        recordId: "user",
        kind: "user-message",
        content: { text: "saved" },
      });
      await journal.conversation.completeSubmission(saved);
      await journal.close();
      const before = captures.length;
      expect(await rpc("client.session.delete", { sessionId: gone.sessionId })).toEqual({
        status: "deleted",
      });
      // A host takes its own profile's events only, so the profile now shown is told as well.
      expect(
        captures.slice(before).map(({ event, origin }) => [event.phase, origin.profileId]),
      ).toEqual([
        ["session.closed", ownerId],
        ["session.deleted", ownerId],
        ["session.deleted", shownId],
      ]);
      expect(captures.slice(before).map(({ event }) => event.context)).toEqual([gone, gone, gone]);
      await client.close();
      await application.close();
      const openings = captures.filter(({ event }) => event.phase === "session.opened");
      const openedProfiles = deleteSelected ? [firstId, secondId, currentId] : [firstId, secondId];
      expect(openings.map(({ origin }) => origin.profileId)).toEqual(openedProfiles);
      expect(new Set(openings.map(({ event }) => JSON.stringify(event.context))).size).toBe(
        openings.length,
      );
      expect(openings.length).toBeGreaterThan(0);
      // test-lint-allow vacuous-universal: openings.length is asserted to be positive above.
      for (const [index, opening] of openings.entries()) {
        expect(opening.origin).toEqual({
          profileId: openedProfiles[index],
          configRevision: expect.any(String),
          submissionId: null,
        });
        expect(opening.event.context).toEqual({
          kind: "session",
          runtimeId: expect.any(String),
          historyId: expect.any(String),
          sessionId: expect.any(String),
        });
        const lifecycle = captures.filter(
          ({ event }) =>
            event.context.kind === "session" &&
            opening.event.context.kind === "session" &&
            event.context.sessionId === opening.event.context.sessionId,
        );
        // Each session is attached once, detached when another is selected or the client
        // leaves, and closed with the runtime.
        const attachedAgain = deletedOwner === 1 && index === 0;
        const erased = index === deletedOwner;
        expect(lifecycle.map(({ event }) => event.phase)).toEqual([
          "session.opened",
          "session.attached",
          "session.detached",
          ...(attachedAgain ? ["session.attached", "session.detached"] : []),
          "session.closed",
          ...(erased ? ["session.deleted", "session.deleted"] : []),
        ]);
        // The last one of a deletion is the shown profile's, checked above.
        // test-lint-allow vacuous-universal: the phases above name every event of the lifecycle.
        for (const captured of erased ? lifecycle.slice(0, -1) : lifecycle) {
          expect(captured.origin).toEqual(opening.origin);
          expect(captured.event.context).toEqual(opening.event.context);
        }
      }
    } finally {
      await client?.close();
      await application.close();
      observation.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

async function withApplicationCommand(
  check: (fixture: {
    invoke: (
      overrides?: ControlObject,
      connection?: PrivateLocalConnection,
    ) => Promise<RpcEnvelope>;
    client: PrivateLocalConnection;
    foreign: PrivateLocalConnection;
    host: ProcessPluginHost;
    calls: MockInstance<ProcessPluginHost["invoke"]>;
    scope: ControlObject;
  }) => Promise<void>,
) {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-application-command-")));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const mode: ContributionMode = {
    protocol: { major: 1, minor: 1 },
    features: ["contribution.registry.v1"],
    interactions: [],
    limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 2 },
  };
  const generations = new PluginGenerationRegistry();
  const graph = { revision: "command-generation", packages: [] };
  generations.commit(graph, [], () => graph);
  const registry = new ContributionRegistry("application-command", mode);
  const dispatcher = new PluginCommandDispatcher(registry, generations);
  const events = new PluginEventPublisher();
  let admitted: CommittedPluginEvent | undefined;
  events.listen((event) => {
    if (event.event.phase === "run.admitted") admitted = structuredClone(event);
  });
  let ownerConnection: string | undefined;
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    pluginRoute: {
      dispatcher,
      events,
      contributions: {
        mode,
        presentation: new PluginPresentationBackend(registry, mode, () => true),
      },
      authenticateAttachment(connectionId, attachmentId) {
        if (attachmentId !== "owned-attachment") return false;
        ownerConnection ??= connectionId;
        return connectionId === ownerConnection;
      },
      permissions: () => [],
    },
    provider: {
      kind: "messages",
      label: "Offline command",
      credentialReference: "credential",
      modelReference: "model",
      selection: { accountId: "account", apiKey: "synthetic", model: "synthetic-model" },
      maxOutputTokens: 32,
      fetcher: async () =>
        new Response(
          [
            {
              type: "message_start",
              message: {
                id: "message",
                type: "message",
                role: "assistant",
                model: "synthetic-model",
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
        ),
    },
  });
  let client: PrivateLocalConnection | undefined;
  let foreign: PrivateLocalConnection | undefined;
  let host: ProcessPluginHost | undefined;
  try {
    const connect = (clientInstanceId: string) =>
      connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
        clientInstanceId,
      });
    client = await connect("command-user");
    foreign = await connect("foreign-user");
    const opened = parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest("client.runtime.open", "open", {})),
    );
    if (opened.kind !== "response" || "error" in opened) throw new Error("open failed");
    const snapshot = opened.result as ControlObject;
    let settle!: () => void;
    const terminal = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const unsubscribe = client.onFrame((frame) => {
      const notice = parseRpcEnvelope(frame);
      if (notice.kind === "notification" && notice.method === "runtime.session.terminal") settle();
    });
    const warmup = parseRpcEnvelope(
      await client.sendFrame(
        encodeRpcRequest("client.session.submit", "warmup", {
          sequenceId: "capture-config",
          selectionRevision: snapshot["selectionRevision"],
          payload: { text: "capture admitted configuration" },
        }),
      ),
    );
    if (warmup.kind !== "response" || "error" in warmup) throw new Error(JSON.stringify(warmup));
    await terminal;
    unsubscribe();
    if (!admitted || admitted.event.context.kind !== "operation")
      throw new Error("missing admitted configuration");
    const scope = { ...admitted.event.context.scope };
    const instance = {
      runtimeId: scope.runtimeId,
      instanceId: "command-instance",
      profileId: scope.profileId,
      configRevision: scope.configRevision,
      generation: scope.generation,
      stateNamespace: "commands",
      package: {
        origin: "fixture",
        id: "route",
        digest: "digest",
        version: { major: 1, minor: 0, patch: 0 },
      },
    };
    const handler = { id: "command", inputContract: "command-v1", outputContract: "json-v1" };
    const command = {
      kind: "command" as const,
      contributionId: "declared",
      name: "declared",
      description: "Declared command",
      handler,
      placement: { surface: "command-palette" as const, position: 0 },
    };
    await activatePluginFixture(root, instance, [command], [handler], generations);
    scope.generation = instance.generation;
    host = await ProcessPluginHost.start({
      executable: realpathSync(process.execPath),
      argv: [
        fileURLToPath(new URL("../../../fixtures/protocol-peer/live-peer.mjs", import.meta.url)),
        "route",
        JSON.stringify(instance.package),
        JSON.stringify([command]),
        JSON.stringify(mode),
        registry.revision,
      ],
      cwd: root,
      env: {},
      stateRoot: root,
      instance,
      ledger: new PluginHostReservationModel(),
      grants: { revision: "grants", actions: ["handler.invoke"] },
      readiness: { packageCompatible: true, currentAuthority: true, registrationValidators: true },
      handlers: [{ handler, validators: { input: () => true, output: () => true } }],
      effects: new PluginEffectLedger(
        { current: () => ({ epoch: 0, allowed: true }) },
        {},
        undefined,
        mode,
      ),
      events,
      contributionMode: mode,
      generations,
      contributions: {
        registry,
        reviewed: [command],
        eligible: () => true,
        associated: () => true,
      },
      captureOccurrence: (operationScope, deadline) =>
        operationScope.operationId === scope.operationId
          ? {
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
            }
          : dispatcher.captureOccurrence(instance, operationScope, deadline, {
              permissionMode: "declared",
              requestedCapabilities: [],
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
    const record = registry.discover()[0];
    if (!record) throw new Error("command did not register");
    const calls = vi.spyOn(host, "invoke");
    let serial = 0;
    const owner = client;
    await check({
      client,
      foreign,
      host,
      calls,
      scope: {
        runtimeId: scope.runtimeId,
        historyId: scope.historyId,
        sessionId: scope.sessionId,
        profileId: scope.profileId,
        configRevision: scope.configRevision,
        generation: scope.generation,
      },
      invoke: async (overrides = {}, connection = owner) =>
        parseRpcEnvelope(
          await connection.sendFrame(
            encodeRpcRequest("client.command.invoke", `command-${++serial}`, {
              attachmentId: "owned-attachment",
              command: { registrationId: record.registrationId, expectedRevision: record.revision },
              submissionId: "command-submission",
              profileId: scope.profileId,
              expectedConfigRevision: scope.configRevision,
              arguments: { literal: "command arguments" },
              ...overrides,
            }),
          ),
        ),
    });
    await application.waitForActiveDispatches();
    await host.shutdown();
    expect(generations.drainStatus(instance.generation).drained).toBe(true);
  } catch (error) {
    const result = await host?.shutdown("failed");
    throw new Error(
      `application command failed: ${String(error)}; peer stderr=${result?.stderr.toString()}`,
      {
        cause: error,
      },
    );
  } finally {
    await client?.close();
    await foreign?.close();
    await application.close();
    await host?.shutdown("failed");
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
}

it("authenticated application command invokes a declared child under admitted profile and generation", async () => {
  await withApplicationCommand(async ({ invoke, calls, scope, client }) => {
    const replacement = parseRpcEnvelope(
      await client.sendFrame(
        encodeRpcRequest("client.contributions.snapshot", "configuration", {
          attachmentId: "owned-attachment",
        }),
      ),
    );
    expect(replacement).toMatchObject({
      kind: "response",
      result: { snapshot: { configRevision: scope["configRevision"] } },
    });
    expect(
      await invoke({ expectedConfigRevision: "stale-configuration", submissionId: "stale" }),
    ).toMatchObject({ kind: "response", error: { code: -32008 } });
    expect(calls).not.toHaveBeenCalled();
    const result = await invoke();
    expect(result, JSON.stringify(result)).toMatchObject({
      kind: "response",
      result: { status: "admitted" },
    });
    expect(calls).toHaveBeenCalledTimes(1);
    const completed = await calls.mock.results[0]?.value;
    expect(completed).toMatchObject({
      status: "completed",
      output: {
        scope,
        input: { commandId: "declared", arguments: { literal: "command arguments" } },
      },
    });
  });
});

it("application refuses undeclared commands and foreign attachments beside a declared control", async () => {
  await withApplicationCommand(async ({ invoke, calls, foreign }) => {
    expect(await invoke()).toMatchObject({ kind: "response", result: { status: "admitted" } });
    expect(
      await invoke({
        submissionId: "undeclared",
        command: { registrationId: "undeclared", expectedRevision: "1" },
      }),
    ).toHaveProperty("error");
    expect(await invoke({ submissionId: "foreign" }, foreign)).toMatchObject({
      kind: "response",
      error: { code: -32001 },
    });
    expect(
      await invoke({ submissionId: "wrong-attachment", attachmentId: "foreign-attachment" }),
    ).toMatchObject({ kind: "response", error: { code: -32001 } });
    expect(calls).toHaveBeenCalledTimes(1);
    expect(await calls.mock.results[0]?.value).toMatchObject({ status: "completed" });
  });
});

it("application submission identity cannot invoke a declared child twice", async () => {
  await withApplicationCommand(async ({ invoke, calls }) => {
    expect(await invoke()).toMatchObject({ kind: "response", result: { status: "admitted" } });
    expect(await calls.mock.results[0]?.value).toMatchObject({ status: "completed" });
    expect(await invoke()).toHaveProperty("error");
    expect(calls).toHaveBeenCalledTimes(1);
  });
});
