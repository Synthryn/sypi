import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { expect, it } from "vitest";
import { createSync } from "tar";
import type { PluginHostInstance } from "../../../../packages/protocol/src/plugin-host-contract.ts";
import type {
  ContributionDescriptor,
  ContributionMode,
} from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import {
  activatePluginFixture,
  hostPlatform,
  makePluginFixtureWritable,
} from "../../../helpers/plugin-activation.ts";
import { activateLocalGraph } from "../../../../packages/runtime/src/plugins/activation.ts";
import { ContributionRegistry } from "../../../../packages/runtime/src/plugins/contribution-registry.ts";
import {
  PluginEffectLedger,
  type EffectOccurrenceInput,
} from "../../../../packages/runtime/src/plugins/effects.ts";
import { PluginHostReservationModel } from "../../../../packages/runtime/src/plugins/host-reservations.ts";
import {
  InstallReceiptStore,
  type ActivationResources,
} from "../../../../packages/runtime/src/plugins/install-receipts.ts";
import { PluginCommandDispatcher } from "../../../../packages/runtime/src/plugins/dispatch.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import { PluginRemovalController } from "../../../../packages/runtime/src/plugins/removal.ts";

const handler = { id: "echo", inputContract: "json-v1", outputContract: "json-v1" };
const command: ContributionDescriptor = {
  kind: "command",
  contributionId: "echo",
  name: "echo",
  description: "Echo",
  handler,
  placement: { surface: "command-palette", position: 0 },
};
const mode: ContributionMode = {
  protocol: { major: 1, minor: 1 },
  features: ["contribution.registry.v1"],
  interactions: [],
  limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 2 },
};
async function fixture() {
  const root = realpathSync(await mkdtemp(join(realpathSync(tmpdir()), "sypi-removal-")));
  const instance: PluginHostInstance = {
    runtimeId: "runtime",
    instanceId: "first",
    generation: "initial",
    profileId: "profile",
    configRevision: "config",
    stateNamespace: "state",
    package: {
      origin: "fixture",
      id: "echo",
      digest: "pending",
      version: { major: 1, minor: 0, patch: 0 },
    },
  };
  const generations = await activatePluginFixture(root, instance, [command], [handler]);
  const store = new InstallReceiptStore({
    workspaceDirectory: join(root, "activation-first"),
    stateDirectory: join(root, "receipts-first"),
  });
  const installed = store.currentGraphRevisionForAdmission().packages[0];
  if (!installed) throw new Error("fixture package not installed");
  const { review, directory: installedDirectory } = installed;
  const registry = new ContributionRegistry("removal", mode);
  const controller = new PluginRemovalController(store, generations);
  const hosts: ProcessPluginHost[] = [];
  const reservations = new PluginHostReservationModel();
  const settlements: { owner: string; status: string; effects: string }[] = [];
  let entered!: () => void;
  let release!: () => void;
  const dispatched = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const backend = new Promise<never>((_resolve, reject) => {
    release = () => reject(new Error("lost response"));
  });
  void backend.catch(() => {});
  const effects = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: true }) },
    {
      "desktop.submit": {
        capMs: 10000,
        async prepare() {
          return {
            dispatch() {
              entered();
              return backend;
            },
            release() {},
          };
        },
      },
    },
    undefined,
    undefined,
    (owner, result) =>
      settlements.push({
        owner: owner.instance.instanceId,
        status: result.status,
        effects: result.effects,
      }),
  );
  const scope = (input?: PluginHostInstance) => {
    const owner = input ?? instance;
    return {
      runtimeId: owner.runtimeId,
      historyId: "history",
      sessionId: "session",
      profileId: owner.profileId,
      configRevision: owner.configRevision,
      generation: owner.generation,
      runId: "run",
      operationId: "operation",
    };
  };
  const start = async (
    peerMode: string,
    owner = instance,
    resources?: ActivationResources,
    beforeBind?: (host: ProcessPluginHost) => Promise<void>,
  ) => {
    expect(
      registry.describe(
        { instanceId: owner.instanceId, generation: owner.generation, package: owner.package },
        [command],
        {
          instanceId: owner.instanceId,
          expectedRegistryRevision: registry.revision,
          mutations: [{ kind: "add", descriptor: command }],
        },
      ).status,
    ).toBe("described");
    const starting = ProcessPluginHost.start({
      executable: realpathSync(process.execPath),
      argv: [
        fileURLToPath(new URL("../../../fixtures/protocol-peer/live-peer.mjs", import.meta.url)),
        peerMode,
        JSON.stringify(owner.package),
      ],
      cwd: root,
      env: {},
      stateRoot: root,
      instance: owner,
      grants: { revision: "grants", actions: ["handler.invoke"] },
      readiness: { packageCompatible: true, currentAuthority: true, registrationValidators: true },
      handlers: [{ handler, validators: { input: () => true, output: () => true } }],
      ledger: reservations,
      effects,
      generations,
      contributions: {
        registry,
        reviewed: [command],
        eligible: () => true,
        associated: () => true,
      },
    });
    const host = await (resources ? resources.retainHost(starting) : starting);
    hosts.push(host);
    if (beforeBind) await beforeBind(host);
    controller.bind({ instance: owner, host });
    await host.ready;
    return host;
  };
  const occurrence = (input?: PluginHostInstance): EffectOccurrenceInput => {
    const owner = input ?? instance;
    return {
      instance: owner,
      operationId: "operation",
      runId: "run",
      permissionMode: "declared",
      requestedCapabilities: ["desktop.submit"],
      permissionCeiling: ["desktop.submit"],
      deadline: performance.now() + 10000,
      purpose: "invocation",
      admittedConfig: {},
      registryLease: "retained",
    };
  };
  const activation = () => ({
    packages: [
      {
        artifactPath: join(root, "activation-first", "fixture.tgz"),
        review,
        approvalReceipt: store.approve(review, "user"),
      },
    ],
    requested: [review.manifest.identity],
    qualification: { hostProtocol: "1.1.0", platform: hostPlatform },
    ready: async () => {},
  });
  return {
    root,
    instance,
    generations,
    store,
    review,
    installedDirectory,
    registry,
    controller,
    start,
    scope,
    effects,
    occurrence,
    dispatched,
    release,
    settlements,
    activation,
    async cleanup() {
      release();
      await Promise.all(hosts.map((host) => host.shutdown("failed")));
      makePluginFixtureWritable(root);
      await rm(root, { recursive: true, force: true });
    },
  };
}

it("failed startup releases its empty lease and permits uninstall without restart", async () => {
  const f = await fixture();
  try {
    const resources = f.store.beginActivation([f.review]);
    await expect(
      resources.retainHost(
        ProcessPluginHost.start({
          executable: realpathSync(process.execPath),
          argv: [],
          cwd: f.root,
          env: {},
          stateRoot: join(f.root, "missing-state-root"),
          instance: f.instance,
          ledger: new PluginHostReservationModel(),
          grants: { revision: "grants", actions: ["handler.invoke"] },
          readiness: {
            packageCompatible: true,
            currentAuthority: true,
            registrationValidators: true,
          },
          handlers: [],
        }),
      ),
    ).rejects.toThrow("ENOENT");
    await resources.release(false);
    const permitted = f.store.beginActivation([f.review]);
    const host = await f.start("normal", f.instance, permitted);
    await permitted.release(true);
    expect(await host.invoke("control", f.scope(), handler, "permitted")).toMatchObject({
      status: "completed",
    });
    expect(
      await f.controller.remove({ review: f.review, mode: "cancel", uninstall: true }),
    ).toEqual({ status: "removed", remaining: [] });
    expect(existsSync(f.installedDirectory)).toBe(false);
  } finally {
    await f.cleanup();
  }
}, 10000);

it("remove fences late callback before cleanup and preserves completed history", async () => {
  const f = await fixture();
  try {
    const host = await f.start("delayed");
    const history = join(f.root, "history.json");
    const draft = join(f.root, "draft.txt");
    writeFileSync(draft, "unfinished draft");
    const completed = await host.invoke("completed", f.scope(), handler, "saved");
    writeFileSync(history, JSON.stringify(completed));
    const late = host.invoke("late", f.scope(), handler, "late result");
    const retained = f.generations.acquire(f.instance.generation, "queued-work", "draft execution");
    const removing = f.controller.remove({ review: f.review, mode: "drain", uninstall: true });
    expect(f.registry.discover()).toEqual([]);
    expect(() => host.invoke("new", f.scope(), handler, "denied")).toThrow("stale-instance");
    expect(() => f.effects.issue(f.occurrence())).toThrow("stale-instance");
    await expect(
      host.viewAction({
        instanceId: f.instance.instanceId,
        invocationId: "action",
        scope: f.scope(),
        registrationId: "stale",
        expectedRevision: "stale",
        handler,
        viewId: "stale",
        viewRevision: "stale",
        nodeId: "stale",
        value: { kind: "press" },
        remainingMs: 1000,
      }),
    ).rejects.toThrow("stale-instance");
    expect(await late).toEqual({ status: "completed", output: "late result" });
    const incomplete = await removing;
    expect(incomplete.status).toBe("removal-incomplete");
    expect(incomplete.remaining).toContain(`generation lease ${retained.id}`);
    expect(existsSync(f.installedDirectory)).toBe(true);
    retained.release();
    expect(await f.controller.remove({ review: f.review, mode: "drain", uninstall: true })).toEqual(
      { status: "removed", remaining: [] },
    );
    expect(existsSync(f.installedDirectory)).toBe(false);
    expect(host.removalStatus().failure).toBeUndefined();
    expect(() =>
      f.generations.acquire(f.instance.generation, "queued-work", "stale draft"),
    ).toThrow("generation retired");
    expect(readFileSync(history, "utf8")).toBe(
      JSON.stringify({ status: "completed", output: "saved" }),
    );
    expect(readFileSync(draft, "utf8")).toBe("unfinished draft");
  } finally {
    await f.cleanup();
  }
}, 10000);

it("crashed plugin leaves unknown effect and retires only its own resources", async () => {
  const f = await fixture();
  try {
    const crashed = await f.start("crash");
    const healthyInstance = {
      ...structuredClone(f.instance),
      instanceId: "healthy",
      package: { ...f.instance.package, id: "healthy" },
    };
    await activatePluginFixture(f.root, healthyInstance, [command], [handler], f.generations);
    const healthy = await f.start("echo", healthyInstance);
    const healthyOccurrence = f.effects.issue(f.occurrence(healthyInstance));
    const occurrenceId = f.effects.issue(f.occurrence());
    const admitted = f.effects.admit({
      instanceId: f.instance.instanceId,
      occurrenceId,
      remainingMs: 10000,
      effect: { kind: "desktop.submit", title: "Title", body: "Body" },
    });
    const pending = f.effects.execute({ ...admitted, remainingMs: 10000 });
    await f.dispatched;
    expect(await crashed.invoke("crash", f.scope(), handler, null)).toEqual({ status: "unknown" });
    expect((await crashed.completed).cleanup.status).toBe("complete");
    expect(crashed.removalStatus().failure).toMatch(/exited/);
    expect((await pending).effects).toBe("unknown");
    expect(f.settlements).toContainEqual({ owner: "first", status: "unknown", effects: "unknown" });
    expect(f.registry.discover().map((record) => record.key.generation)).toHaveLength(1);
    expect(await healthy.invoke("healthy", f.scope(healthyInstance), handler, 42)).toEqual({
      status: "completed",
      output: 42,
    });
    expect(
      f.effects.admit({
        instanceId: "healthy",
        occurrenceId: healthyOccurrence,
        remainingMs: 1000,
        effect: { kind: "desktop.submit", title: "Still allowed", body: "Body" },
      }).actionId,
    ).toBeTruthy();
    const incomplete = await f.controller.remove({
      review: f.review,
      mode: "cancel",
      uninstall: true,
    });
    expect(incomplete.status).toBe("removal-incomplete");
    expect(incomplete.remaining).toContain("first: 1 effect resources unsettled");
    expect(existsSync(f.installedDirectory)).toBe(true);
    f.release();
    await healthy.invoke("settlement-barrier", f.scope(healthyInstance), handler, "alive");
    expect(
      await f.controller.remove({ review: f.review, mode: "cancel", uninstall: true }),
    ).toEqual({ status: "removed", remaining: [] });
  } finally {
    await f.cleanup();
  }
}, 10000);

it("repeated disable enable swap keeps exactly one active generation", async () => {
  const f = await fixture();
  try {
    const dispatcher = new PluginCommandDispatcher(f.registry, f.generations);
    const revisions = [f.instance.generation];
    for (let index = 0; index < 3; index++) {
      const binding = f.generations.current().bindings[0];
      if (!binding) throw new Error("missing committed instance");
      const host = await f.start("echo", binding.instance);
      dispatcher.bind({ host, instance: binding.instance, eligible: () => true });
      const records = f.registry.discover();
      expect(records).toHaveLength(1);
      const record = records[0];
      if (!record) throw new Error("missing discovered command");
      expect(
        await dispatcher.invoke(
          { registrationId: record.registrationId, expectedRevision: record.revision },
          index,
          {
            identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
            profileId: binding.instance.profileId,
            configRevision: binding.instance.configRevision,
            submissionId: `cycle-${index}`,
            clientId: "client",
            admittedConfig: {},
            permissionCeiling: [],
          },
        ).completed,
      ).toEqual({
        status: "completed",
        output: { commandId: "echo", arguments: index },
      });
      expect(revisions.filter((revision) => f.generations.drainStatus(revision).selected)).toEqual([
        binding.instance.generation,
      ]);
      expect(
        (await f.controller.remove({ review: f.review, mode: "cancel", uninstall: false })).status,
      ).toBe("removed");
      expect(f.registry.discover()).toEqual([]);
      const next = await activateLocalGraph(f.store, {
        ...f.activation(),
        generations: {
          registry: f.generations,
          bindings: (graph) => [
            {
              instance: { ...f.instance, instanceId: `next-${index}`, generation: graph.revision },
              handlers: [handler],
              config: {},
            },
          ],
        },
      });
      revisions.push(next.graph.revision);
      expect(revisions.filter((revision) => f.generations.drainStatus(revision).selected)).toEqual([
        next.graph.revision,
      ]);
    }
  } finally {
    await f.cleanup();
  }
}, 10000);

it("stale draft retains readiness child resources until removed activation settles", async () => {
  const f = await fixture();
  try {
    const draft = f.activation();
    let ready!: (host: ProcessPluginHost) => void;
    let release!: () => void;
    const entered = new Promise<ProcessPluginHost>((resolve) => {
      ready = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prepared = activateLocalGraph(f.store, {
      ...draft,
      ready: async (_graph, resources) => {
        await f.start(
          "echo",
          { ...f.instance, instanceId: "preparing" },
          resources,
          async (host) => {
            await host.ready;
            ready(host);
            await gate;
          },
        );
      },
    });
    const host = await entered;
    const preparing = { ...f.instance, instanceId: "preparing" };
    const occurrenceId = f.effects.issue(f.occurrence(preparing));
    const admitted = f.effects.admit({
      instanceId: preparing.instanceId,
      occurrenceId,
      remainingMs: 10000,
      effect: { kind: "desktop.submit", title: "Readiness", body: "Body" },
    });
    const effect = f.effects.execute({ ...admitted, remainingMs: 10000 });
    await f.dispatched;
    const removal = await f.controller.remove({
      review: f.review,
      mode: "cancel",
      uninstall: true,
    });
    expect(removal.status).toBe("removal-incomplete");
    expect(removal.remaining).toContain("activation resource lease");
    expect((await host.completed).cleanup.status).toBe("complete");
    expect(existsSync(f.installedDirectory)).toBe(true);
    release();
    await expect(prepared).rejects.toThrow(/approval/);
    await expect(activateLocalGraph(f.store, draft)).rejects.toThrow(/approval/);
    expect((await effect).effects).toBe("unknown");
    const retained = await f.controller.remove({
      review: f.review,
      mode: "cancel",
      uninstall: true,
    });
    expect(retained.status).toBe("removal-incomplete");
    expect(retained.remaining).toContain("activation resource lease");
    expect(existsSync(f.installedDirectory)).toBe(true);
    f.release();
    expect(
      await f.controller.remove({ review: f.review, mode: "cancel", uninstall: true }),
    ).toEqual({ status: "removed", remaining: [] });
    expect(f.store.recover().graph.packages).toEqual([]);
    const permitted = await activateLocalGraph(f.store, f.activation());
    expect(permitted.graph.packages).toHaveLength(1);
  } finally {
    await f.cleanup();
  }
}, 10000);

it("dependency withdrawal preserves a readable graph until dependents are removed", async () => {
  const f = await fixture();
  try {
    const directory = join(f.root, "dependent");
    mkdirSync(directory);
    const manifest = {
      ...f.review.manifest,
      identity: { ...f.review.manifest.identity, id: "dependent" },
      dependencies: [f.review.manifest.identity],
    };
    writeFileSync(join(directory, "plugin-manifest.json"), JSON.stringify(manifest));
    const artifactPath = join(directory, "package.tgz");
    createSync({ cwd: directory, gzip: true, file: artifactPath }, ["plugin-manifest.json"]);
    const review = {
      manifest,
      sha256: `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`,
    };
    const base = f.activation();
    const dependencyHost = await f.start("echo");
    const dependent = {
      ...f.instance,
      instanceId: "dependent",
      package: { ...f.instance.package, id: "dependent", digest: review.sha256 },
    };
    const selected = await activateLocalGraph(f.store, {
      ...base,
      packages: [
        ...base.packages,
        { artifactPath, review, approvalReceipt: f.store.approve(review, "user") },
      ],
      requested: [manifest.identity],
      generations: {
        registry: f.generations,
        bindings: (graph) => [
          {
            instance: { ...dependent, generation: graph.revision },
            handlers: [handler],
            config: {},
          },
        ],
      },
    });
    dependent.generation = selected.graph.revision;
    const dependentHost = await f.start("echo", dependent);
    const prepared = f.store.prepare(selected.graph.revision, {
      ...selected.graph,
      revision: "prepared-complete-graph",
    });
    const refused = await f.controller.remove({
      review: f.review,
      mode: "cancel",
      uninstall: true,
    });
    expect(refused.status).toBe("removal-incomplete");
    expect(refused.remaining.join(" ")).toContain("remove dependents first");
    expect(f.store.currentGraphRevisionForAdmission()).toEqual(selected.graph);
    expect(existsSync(f.installedDirectory)).toBe(true);
    expect(await dependencyHost.invoke("dependency-still-live", f.scope(), handler, 1)).toEqual({
      status: "completed",
      output: 1,
    });
    expect(
      await dependentHost.invoke("dependent-still-live", f.scope(dependent), handler, 2),
    ).toEqual({ status: "completed", output: 2 });
    expect(f.registry.discover()).toHaveLength(2);
    expect(f.effects.issue(f.occurrence())).toBeTruthy();
    const original = base.packages[0];
    if (!original) throw new Error("missing original approval");
    const reopened = new InstallReceiptStore({
      workspaceDirectory: join(f.root, "activation-first"),
      stateDirectory: join(f.root, "receipts-first"),
    });
    reopened.requireApproval(original.approvalReceipt, original.review);
    expect(reopened.commit(prepared).packages).toEqual(selected.graph.packages);
    expect((await f.controller.remove({ review, mode: "cancel", uninstall: true })).status).toBe(
      "removed",
    );
    expect(
      (await f.controller.remove({ review: f.review, mode: "cancel", uninstall: true })).status,
    ).toBe("removed");
    expect(f.store.recover().graph.packages).toEqual([]);
  } finally {
    await f.cleanup();
  }
}, 10000);

it("removal serializes a freshly approved activation until old hosts retire", async () => {
  const f = await fixture();
  try {
    const host = await f.start("delayed");
    const invocation = host.invoke("draining", f.scope(), handler, "retained");
    const removal = f.controller.remove({ review: f.review, mode: "drain", uninstall: true });
    const fresh = f.activation();
    await expect(activateLocalGraph(f.store, fresh)).rejects.toThrow("removal in progress");
    expect(await invocation).toEqual({ status: "completed", output: "retained" });
    expect(await removal).toEqual({ status: "removed", remaining: [] });
    const next = await activateLocalGraph(f.store, {
      ...fresh,
      generations: {
        registry: f.generations,
        bindings: (graph) => [
          {
            instance: { ...f.instance, instanceId: "fresh", generation: graph.revision },
            handlers: [handler],
            config: {},
          },
        ],
      },
    });
    const installed = next.graph.packages[0];
    const binding = f.generations.current().bindings[0];
    if (!installed || !binding) throw new Error("missing freshly activated package");
    expect(existsSync(installed.directory)).toBe(true);
    expect(binding.instance.instanceId).toBe("fresh");
    expect(f.generations.drainStatus(next.graph.revision).selected).toBe(true);
    const control = await f.start("echo", binding.instance);
    expect(await control.invoke("permitted", f.scope(binding.instance), handler, 3)).toEqual({
      status: "completed",
      output: 3,
    });
  } finally {
    await f.cleanup();
  }
}, 10000);

it("uninstall protects a prepared installation reference until it is interrupted", async () => {
  const f = await fixture();
  try {
    const installed = f.store.currentGraphRevisionForAdmission().packages;
    const removal = f.controller.remove({ review: f.review, mode: "cancel", uninstall: true });
    f.store.prepare(f.store.currentGraphRevisionForAdmission().revision, {
      revision: "prepared-installation",
      packages: installed,
    });
    const result = await removal;
    expect(result.status).toBe("removal-incomplete");
    expect(result.remaining).toContain("installation reference");
    expect(existsSync(f.installedDirectory)).toBe(true);
    f.store.recover();
    expect(
      await f.controller.remove({ review: f.review, mode: "cancel", uninstall: true }),
    ).toEqual({ status: "removed", remaining: [] });
    expect(existsSync(f.installedDirectory)).toBe(false);
  } finally {
    await f.cleanup();
  }
}, 10000);
