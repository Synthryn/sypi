import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  activatePluginFixture,
  makePluginFixtureWritable,
} from "../../../helpers/plugin-activation.ts";
import { ContributionRegistry } from "../../../../packages/runtime/src/plugins/contribution-registry.ts";
import { portableContributionMode } from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import { expect, it } from "vitest";
import { PluginRefusal } from "../../../../packages/runtime/src/plugins/refusal.ts";
import {
  PluginGenerationRegistry,
  type GenerationBinding,
  type GenerationPurpose,
} from "../../../../packages/runtime/src/plugins/generations.ts";

it("retired generation cannot acquire new leases", () => {
  const registry = new PluginGenerationRegistry();
  const first = { revision: "one", packages: [] };
  registry.commit(first, [], () => first);
  const purposes: GenerationPurpose[] = [
    "invocation",
    "callback",
    "queued-work",
    "resource",
    "state-writer",
  ];
  const leases = purposes.map((purpose) => registry.acquire("one", purpose, "owner", "/state"));
  const next = { revision: "two", packages: [] };
  registry.commit(next, [], () => next);
  expect(() => registry.retire("one")).toThrow("not drained");
  for (const lease of leases) {
    lease.release();
    lease.release();
  }
  expect(registry.drainStatus("one").drained).toBe(true);
  expect(registry.drainStatus("one").retired).toBe(false);
  expect(registry.retire("one")).toEqual({ generation: "one", status: "retired" });
  for (const purpose of purposes)
    expect(() => registry.acquire("one", purpose, "owner", "/state")).toThrow("retired");
  const control = registry.acquire("two", "invocation");
  expect(control.generation.graph.revision).toBe("two");
  control.release();
});

it("failed publication leaves the old selection and leases intact", () => {
  const registry = new PluginGenerationRegistry();
  const first = { revision: "one", packages: [] };
  registry.commit(first, [], () => first);
  expect(() =>
    registry.commit({ revision: "two", packages: [] }, [], () => {
      throw new Error("commit conflict");
    }),
  ).toThrow("commit conflict");
  expect(registry.current().graph.revision).toBe("one");
  const lease = registry.acquire("one", "callback");
  lease.release();
});

it("discarded candidate writers block quiescence until owned cleanup reconciles", async () => {
  const registry = new PluginGenerationRegistry();
  const selected = { revision: "selected", packages: [] };
  registry.commit(selected, [], () => selected);
  const candidate = { revision: "candidate", packages: [] };
  registry.prepare(candidate, []);
  const writer = registry.acquire(
    candidate.revision,
    "state-writer",
    "unreconciled process",
    "/state",
  );
  registry.discard(candidate.revision);
  expect(() =>
    registry.acquire(candidate.revision, "state-writer", "new process", "/state"),
  ).toThrow(/discarded|unknown generation/u);
  await expect(registry.quiesceWriters(selected.revision, "/state", 0)).rejects.toThrow(
    "unreconciled process",
  );
  writer.release();
  const release = await registry.quiesceWriters(selected.revision, "/state", 0);
  release();
  expect(registry.current().graph.revision).toBe(selected.revision);
});

it("prepared registration is manifest bounded frozen and invisible until commit", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-prepared-")));
  const registry = new PluginGenerationRegistry();
  const instance = {
    runtimeId: "runtime",
    instanceId: "instance",
    profileId: "profile",
    configRevision: "config",
    generation: "initial",
    stateNamespace: "state",
    package: {
      origin: "fixture",
      id: "prepared",
      digest: "digest",
      version: { major: 1, minor: 0, patch: 0 },
    },
  };
  const descriptor = {
    kind: "command" as const,
    contributionId: "status",
    name: "status",
    description: "Status",
    handler: { id: "status", inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette" as const, position: 0 },
  };
  try {
    await activatePluginFixture(root, instance, [descriptor], [descriptor.handler], registry);
    const graph = { ...registry.current().graph, revision: "prepared" };
    const prepared = { ...instance, instanceId: "prepared-instance", generation: graph.revision };
    registry.prepare(graph, [{ instance: prepared, handlers: [], config: {} }]);
    const writer = registry.acquire(graph.revision, "state-writer", prepared.instanceId, root);
    expect(() => registry.acquire(graph.revision, "invocation")).toThrow("unknown generation");
    expect(() => registry.freeze(prepared, [{ ...descriptor, name: "undeclared" }])).toThrow(
      "reviewed manifest",
    );
    expect(() =>
      registry.freeze(prepared, [
        {
          kind: "configuration",
          contributionId: "undeclared-config",
          fields: [],
        },
      ]),
    ).toThrow("reviewed manifest");
    expect(registry.preparedBindings(graph.revision)[0]?.handlers).toEqual([]);
    registry.freeze(prepared, [descriptor]);
    expect(registry.declares(prepared, descriptor)).toBe(true);
    expect(
      registry.declares(prepared, {
        ...descriptor,
        handler: { ...descriptor.handler, id: "replacement" },
      }),
    ).toBe(false);
    expect(() => registry.freeze(prepared, [descriptor])).toThrow("frozen");
    const contributions = new ContributionRegistry("prepared", portableContributionMode);
    contributions.prepare(graph.revision);
    expect(
      contributions.describe(
        {
          instanceId: prepared.instanceId,
          generation: prepared.generation,
          package: prepared.package,
        },
        [descriptor],
        {
          instanceId: prepared.instanceId,
          expectedRegistryRevision: contributions.revision,
          mutations: [{ kind: "add", descriptor }],
        },
      ),
    ).toMatchObject({ status: "described" });
    expect(contributions.discover()).toEqual([]);
    expect(registry.current().graph.revision).toBe(instance.generation);
    registry.commit(graph, registry.preparedBindings(graph.revision), () => graph);
    expect(registry.drainStatus(graph.revision).references["state-writer"]).toBe(1);
    writer.release();
    expect(registry.drainStatus(graph.revision).drained).toBe(true);
    contributions.publish(graph.revision);
    expect(contributions.discover()).toHaveLength(1);
    expect(registry.current().graph.revision).toBe(graph.revision);
    const committed = registry.current();
    const retained = { ...graph, revision: "retained" };
    registry.prepare(retained, committed.bindings);
    registry.discard(retained.revision);
    expect(() => registry.freeze(prepared, [descriptor])).toThrow("frozen");
    expect(() =>
      registry.commit(
        retained,
        committed.bindings.map((binding) => ({ ...binding, config: { changed: true } })),
        () => retained,
      ),
    ).toThrow("generation binding does not match reviewed graph");
    expect(registry.current()).toEqual(committed);
    registry.commit(retained, committed.bindings, () => retained);
    expect(registry.selects(prepared)).toBe(true);
    expect(registry.declares(prepared, descriptor)).toBe(true);
    expect(() => registry.retire(graph.revision)).toThrow("generation not drained");
  } finally {
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
});

it("rich view registration requires the reviewed manifest renderer declaration", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-rich-declaration-")));
  const registry = new PluginGenerationRegistry();
  const instance = {
    runtimeId: "runtime",
    instanceId: "rich",
    profileId: "profile",
    configRevision: "config",
    generation: "initial",
    stateNamespace: "state",
    package: {
      origin: "fixture",
      id: "rich",
      digest: "digest",
      version: { major: 1, minor: 0, patch: 0 },
    },
  };
  const descriptor = {
    kind: "view" as const,
    contributionId: "status",
    viewId: "status",
    placement: { surface: "session-panel" as const, position: 0 },
    requiredInteractions: ["text"] as const,
    fallback: { kind: "text" as const, text: "Ready" },
    root: { kind: "text" as const, nodeId: "status", text: "Ready" },
    rich: { kind: "table" as const, columns: ["State"], rows: [["Ready"]] },
  };
  try {
    await activatePluginFixture(root, instance, [descriptor], [], registry);
    const graph = registry.current().graph;
    const candidate = {
      ...graph,
      revision: "undeclared",
      packages: graph.packages.map((item) => ({
        ...item,
        review: {
          ...item.review,
          manifest: {
            ...item.review.manifest,
            ui: { ...item.review.manifest.ui, richRenderers: [] },
          },
        },
      })),
    };
    const rejected = { ...instance, instanceId: "undeclared", generation: candidate.revision };
    registry.prepare(candidate, [{ instance: rejected, handlers: [], config: {} }]);
    expect(() => registry.freeze(rejected, [descriptor])).toThrow("reviewed manifest");
    const allowedGraph = { ...graph, revision: "declared" };
    const allowed = { ...instance, instanceId: "declared", generation: allowedGraph.revision };
    registry.prepare(allowedGraph, [{ instance: allowed, handlers: [], config: {} }]);
    expect(() => registry.freeze(allowed, [descriptor])).not.toThrow();
    expect(registry.declares(allowed, descriptor)).toBe(true);
  } finally {
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
});

const textInstance = (id: string) => ({
  runtimeId: "runtime",
  instanceId: `${id}-instance`,
  profileId: "profile",
  configRevision: "config",
  generation: "initial",
  stateNamespace: "state",
  package: { origin: "fixture", id, digest: "digest", version: { major: 1, minor: 0, patch: 0 } },
});

it("committed text is given only to an observer whose reviewed manifest asks for it", async () => {
  const roots: string[] = [];
  const handler = { id: "observe", inputContract: "observer-v1", outputContract: "observed-v1" };
  const observer = {
    kind: "observer" as const,
    contributionId: "o",
    phase: "message.committed" as const,
    handler,
  };
  try {
    for (const [id, reviewed, asks, declared] of [
      ["quiet", observer, true, false],
      ["quiet-plain", observer, false, true],
      ["wanting", { ...observer, includeText: true as const }, true, true],
      ["wanting-plain", { ...observer, includeText: true as const }, false, true],
    ] as const) {
      const registry = new PluginGenerationRegistry();
      const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-text-")));
      roots.push(root);
      // Activation fills in the generation and digest of the instance it is given.
      const activated = textInstance(id);
      await activatePluginFixture(root, activated, [reviewed], [handler], registry);
      expect([
        id,
        registry.declares(activated, asks ? { ...observer, includeText: true } : observer),
      ]).toEqual([id, declared]);
    }
  } finally {
    for (const root of roots) {
      makePluginFixtureWritable(root);
      rmSync(root, { recursive: true, force: true });
    }
  }
});

it("the shared selected generation refuses changes while copies stay writable", () => {
  const registry = new PluginGenerationRegistry();
  const graph = { revision: "one", packages: [] };
  registry.commit(graph, [], () => graph);
  const shared = registry.selectedSnapshot();
  if (!shared) throw new Error("selected generation missing");
  expect(() => {
    (shared.graph as { revision: string }).revision = "forged";
  }).toThrow(TypeError);
  expect(() => (shared.bindings as unknown[]).push({})).toThrow(TypeError);
  expect(registry.current().graph.revision).toBe("one");
  const copy = registry.current();
  (copy.graph as { revision: string }).revision = "copy";
  expect(registry.selectedSnapshot()?.graph.revision).toBe("one");
});

it("leases share one frozen generation instead of holding a copy each", () => {
  const registry = new PluginGenerationRegistry();
  const graph = { revision: "one", packages: [] };
  registry.commit(graph, [], () => graph);
  const writer = registry.acquire("one", "state-writer", "host", "/state");
  const work = registry.acquire("one", "invocation");
  expect(writer.generation).toBe(work.generation);
  expect(writer.generation).toBe(registry.selectedSnapshot());
  expect(Reflect.set(work.generation.graph, "revision", "forged")).toBe(false);
  expect(Reflect.set(work.generation, "bindings", [])).toBe(false);
  expect(registry.current().graph.revision).toBe("one");
  writer.release();
  work.release();
});

it("leases on a prepared generation share one frozen copy the registry never sees changed", () => {
  const registry = new PluginGenerationRegistry();
  const selected = { revision: "selected", packages: [] };
  registry.commit(selected, [], () => selected);
  const candidate = { revision: "candidate", packages: [] };
  registry.prepare(candidate, []);
  const first = registry.acquire("candidate", "state-writer", "host one", "/one");
  const second = registry.acquire("candidate", "state-writer", "host two", "/two");
  expect(first.generation).toBe(second.generation);
  expect(Reflect.set(first.generation.graph, "revision", "forged")).toBe(false);
  expect(second.generation.graph.revision).toBe("candidate");
  registry.commit(candidate, [], () => candidate);
  expect(registry.current().graph.revision).toBe("candidate");
  first.release();
  second.release();
});

const joinBinding = (
  instanceId: string,
  config: Record<string, string> = {},
): GenerationBinding => ({
  instance: {
    runtimeId: "runtime",
    instanceId,
    profileId: "profile",
    configRevision: "config",
    generation: "one",
    stateNamespace: "state",
    package: {
      origin: "fixture",
      id: instanceId,
      digest: "digest",
      version: { major: 1, minor: 0, patch: 0 },
    },
  },
  handlers: [],
  config,
});

it("a join extends the selected graph only between migrations and never changes a hosted binding", async () => {
  const registry = new PluginGenerationRegistry();
  const graph = { revision: "one", packages: [] };
  registry.commit(graph, [], () => graph);
  const ids = () => registry.current().bindings.map(({ instance }) => instance.instanceId);
  const joined = (bindings: GenerationBinding[], hosted: string[]) => {
    registry.prepare(graph, bindings, true);
    try {
      registry.join(graph, new Set(hosted));
    } catch (error) {
      registry.discard(graph.revision);
      throw error;
    }
  };
  expect(registry.joinable({ revision: "two", packages: [] })).toBe(false);
  const release = await registry.quiesceWriters("one", "/state", 0, true);
  expect(registry.joinable(graph)).toBe(false);
  expect(() => joined([joinBinding("a")], [])).toThrow("join graph is not selected");
  release();
  joined([joinBinding("a")], []);
  expect(ids()).toEqual(["a"]);
  expect(() => joined([joinBinding("a", { changed: "yes" })], ["a"])).toThrow(
    "join changed a hosted binding",
  );
  expect(() => joined([joinBinding("b")], ["a"])).toThrow("join changed a hosted binding");
  expect(ids()).toEqual(["a"]);
  joined([joinBinding("a"), joinBinding("b")], ["a"]);
  expect(ids()).toEqual(["a", "b"]);
  // A's host already stopped (its folder left): its binding may go.
  joined([joinBinding("b")], ["b"]);
  expect(ids()).toEqual(["b"]);
});

/** Settles to what happened to a turn request: "took" with its release, or the refusal kind. */
function outcome(request: Promise<() => void>) {
  return request.then(
    (release) => ({ took: release }),
    (error: unknown) => ({ refused: error instanceof PluginRefusal ? error.kind : error }),
  );
}

it("queued activations take the turn in order and nobody takes it between them", async () => {
  const registry = new PluginGenerationRegistry();
  const release = registry.holdActivation();
  const order: string[] = [];
  const first = outcome(registry.waitActivation()).then((result) => {
    order.push("first");
    return result;
  });
  const second = outcome(registry.waitActivation()).then((result) => {
    order.push("second");
    return result;
  });
  expect(() => registry.holdActivation()).toThrow(PluginRefusal);
  release();
  // The turn went to the first waiter in the same step: a direct hold now is still refused.
  expect(() => registry.holdActivation()).toThrow(PluginRefusal);
  // A second release of a spent hold must not hand the second waiter a turn the first holds.
  release();
  const took = await first;
  if (!("took" in took)) throw new Error(`first waiter refused: ${String(took.refused)}`);
  await Promise.resolve();
  expect(order).toEqual(["first"]);
  took.took();
  const next = await second;
  if (!("took" in next)) throw new Error(`second waiter refused: ${String(next.refused)}`);
  expect(order).toEqual(["first", "second"]);
  expect(() => registry.holdActivation()).toThrow(PluginRefusal);
  next.took();
  registry.holdActivation()();
});

it("a waiter that outlived the bound leaves the queue and never receives the turn", async () => {
  const registry = new PluginGenerationRegistry(20);
  const release = registry.holdActivation();
  expect(await outcome(registry.waitActivation())).toEqual({ refused: "activating" });
  const later = outcome(registry.waitActivation());
  release();
  const took = await later;
  if (!("took" in took)) throw new Error(`later waiter refused: ${String(took.refused)}`);
  took.took();
  registry.holdActivation()();
});

it("closing refuses queued activations and still waits for the one in flight", async () => {
  const registry = new PluginGenerationRegistry();
  const release = registry.holdActivation();
  const queued = outcome(registry.waitActivation());
  let closed = false;
  const closing = registry.close().then(() => {
    closed = true;
    return closed;
  });
  expect(await queued).toEqual({ refused: "closing" });
  await Promise.resolve();
  expect(closed).toBe(false);
  release();
  await closing;
  expect(closed).toBe(true);
  expect(await outcome(registry.waitActivation())).toEqual({ refused: "closing" });
});
