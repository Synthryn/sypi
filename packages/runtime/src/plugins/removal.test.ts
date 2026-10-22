import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { expect, it } from "vitest";
import { c } from "tar";
import type { PluginHostInstance } from "../../../protocol/src/plugin-host-contract.ts";
import type {
  ContributionDescriptor,
  ContributionMode,
} from "../../../protocol/src/plugin-contribution-contract.ts";
import {
  activatePluginFixture,
  makePluginFixtureWritable,
} from "../../../../tests/helpers/plugin-activation.ts";
import { activateLocalGraph } from "./activation.ts";
import { ContributionRegistry } from "./contribution-registry.ts";
import { PluginEffectLedger, type EffectOccurrenceInput } from "./effects.ts";
import { PluginHostReservationModel } from "./host-state.ts";
import { InstallReceiptStore } from "./install-receipts.ts";
import { ProcessPluginHost } from "./process-host.ts";
import { PluginRemovalController } from "./removal.ts";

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
  const root = realpathSync(await mkdtemp(join(tmpdir(), "sypi-removal-")));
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
  const start = async (peerMode: string, owner = instance) => {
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
    const host = await ProcessPluginHost.start({
      executable: realpathSync(process.execPath),
      argv: [
        fileURLToPath(
          new URL("../../../../tests/fixtures/protocol-peer/live-peer.mjs", import.meta.url),
        ),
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
    hosts.push(host);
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
    qualification: { hostProtocol: "1.1.0", platform: "darwin-arm64" },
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
    for (let index = 0; index < 3; index++) {
      const host = await f.start("echo", { ...f.instance, instanceId: `cycle-${index}` });
      expect(await host.invoke(`before-${index}`, f.scope(), handler, index)).toEqual({
        status: "completed",
        output: index,
      });
      const previous = f.generations.current().graph.revision;
      expect(
        (await f.controller.remove({ review: f.review, mode: "cancel", uninstall: false })).status,
      ).toBe("removed");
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
      expect(f.generations.drainStatus(previous).selected).toBe(false);
      expect(f.generations.drainStatus(next.graph.revision).selected).toBe(true);
      expect(f.registry.discover()).toEqual([]);
      Object.assign(f.instance, { generation: next.graph.revision });
    }
  } finally {
    await f.cleanup();
  }
}, 10000);

it("stale draft cannot reactivate removed package", async () => {
  const f = await fixture();
  try {
    const draft = f.activation();
    let ready!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prepared = activateLocalGraph(f.store, {
      ...draft,
      ready: async () => {
        ready();
        await gate;
      },
    });
    await entered;
    expect(
      await f.controller.remove({ review: f.review, mode: "cancel", uninstall: true }),
    ).toEqual({ status: "removed", remaining: [] });
    release();
    await expect(prepared).rejects.toThrow(/approval/);
    await expect(activateLocalGraph(f.store, draft)).rejects.toThrow(/approval/);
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
    c({ cwd: directory, gzip: true, sync: true, file: artifactPath }, ["plugin-manifest.json"]);
    const review = {
      manifest,
      sha256: `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`,
    };
    const base = f.activation();
    const selected = await activateLocalGraph(f.store, {
      ...base,
      packages: [
        ...base.packages,
        { artifactPath, review, approvalReceipt: f.store.approve(review, "user") },
      ],
      requested: [manifest.identity],
    });
    const refused = await f.controller.remove({
      review: f.review,
      mode: "cancel",
      uninstall: true,
    });
    expect(refused.status).toBe("removal-incomplete");
    expect(refused.remaining.join(" ")).toContain("remove dependents first");
    expect(f.store.recover().graph).toEqual(selected.graph);
    expect(existsSync(f.installedDirectory)).toBe(true);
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
