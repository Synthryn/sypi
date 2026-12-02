import { expect, it } from "vitest";
import type {
  ContributionDescriptor,
  ContributionMode,
} from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import {
  captureContributionToolMetadata,
  ContributionRegistry,
  contributionToolAliases,
  type ContributionOwner,
  type ContributionRecord,
} from "../../../../packages/runtime/src/plugins/contribution-registry.ts";

const mode: ContributionMode = {
  protocol: { major: 1, minor: 1 },
  features: [
    "contribution.registry.v1",
    "contribution.portable.v1",
    "contribution.observers.v1",
    "contribution.hooks.v1",
    "contribution.metadata.v1",
    "contribution.workflow-reviewer.v1",
    "contribution.ui-composition.v1",
  ],
  interactions: ["text", "group", "choice", "input", "button"],
  limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
};
const owner: ContributionOwner = {
  instanceId: "instance-a",
  generation: "generation-a",
  package: {
    origin: "origin-a",
    id: "package",
    version: { major: 1, minor: 0, patch: 0 },
    digest: "digest-a",
  },
};
const other: ContributionOwner = {
  ...owner,
  instanceId: "instance-b",
  package: { ...owner.package, origin: "origin-b", digest: "digest-b" },
};
const command: ContributionDescriptor = {
  kind: "command",
  contributionId: "review",
  name: "review",
  description: "Review A",
  handler: { id: "review-handler", inputContract: "review-input", outputContract: "review-output" },
  placement: { surface: "command-palette", position: 0 },
};

it("contribution registry preserves namespaced identity through atomic replace and detach", () => {
  const registry = new ContributionRegistry("registry-a", mode);
  const first = registry.describe(owner, [command], {
    instanceId: owner.instanceId,
    expectedRegistryRevision: registry.revision,
    mutations: [{ kind: "add", descriptor: command }],
  });
  expect(first.status).toBe("described");
  const initial = registry.snapshot()[0];
  if (initial === undefined) throw new Error("missing initial registration");
  const referenceId = registry.retainMetadata(owner, {
    registrationId: initial.registrationId,
    expectedRevision: initial.revision,
  });
  if (referenceId === undefined) throw new Error("missing retained metadata");
  expect(
    registry.describe(other, [command], {
      instanceId: other.instanceId,
      expectedRegistryRevision: registry.revision,
      mutations: [{ kind: "add", descriptor: command }],
    }).status,
  ).toBe("described");
  expect(
    registry
      .discover()
      .map((record) => (record.descriptor.kind === "command" ? record.descriptor.name : "")),
  ).toEqual(["review", "review"]);
  expect(new Set(registry.discover().map((record) => record.registrationId)).size).toBe(2);
  const before = registry.snapshot();
  const beforeRevision = registry.revision;
  expect(
    registry.describe(other, [command], {
      instanceId: other.instanceId,
      expectedRegistryRevision: registry.revision,
      mutations: [
        {
          kind: "remove",
          registrationId: initial.registrationId,
          expectedRevision: initial.revision,
        },
      ],
    }),
  ).toEqual({ status: "rejected", reason: "not-authorized" });
  expect(
    registry.describe({ ...owner, generation: "generation-new" }, [command], {
      instanceId: owner.instanceId,
      expectedRegistryRevision: registry.revision,
      mutations: [
        {
          kind: "remove",
          registrationId: initial.registrationId,
          expectedRevision: initial.revision,
        },
      ],
    }),
  ).toEqual({ status: "rejected", reason: "stale-generation" });
  const replacement: ContributionDescriptor = {
    ...command,
    description: "Review updated",
    handler: { ...command.handler, id: "updated-handler" },
  };
  const invalid = {
    instanceId: owner.instanceId,
    expectedRegistryRevision: registry.revision,
    mutations: [
      {
        kind: "replace",
        registrationId: initial.registrationId,
        expectedRevision: initial.revision,
        descriptor: replacement,
      },
      { kind: "add", descriptor: { ...command, contributionId: "undeclared" } },
    ],
  };
  expect(registry.describe(owner, [replacement], invalid)).toEqual({
    status: "rejected",
    reason: "undeclared-contribution",
  });
  expect(registry.snapshot()).toEqual(before);
  expect(registry.revision).toBe(beforeRevision);
  expect(
    registry.describe(owner, [replacement], {
      ...invalid,
      mutations: invalid.mutations.slice(0, 1),
    }).status,
  ).toBe("described");
  const current = registry
    .snapshot()
    .find((record) => record.registrationId === initial.registrationId);
  if (current === undefined) throw new Error("missing replaced registration");
  expect(current.key).toEqual(initial.key);
  expect(current.revision).not.toBe(initial.revision);
  expect(current.descriptor).toEqual(replacement);
  expect(registry.readRetainedMetadata(owner, referenceId)).toEqual(initial);
  expect(registry.readRetainedMetadata(other, referenceId)).toBeUndefined();
  expect(registry.releaseMetadata(other, referenceId)).toBe(false);
  expect(
    registry.describe(owner, [replacement], {
      instanceId: owner.instanceId,
      expectedRegistryRevision: registry.revision,
      mutations: [
        {
          kind: "remove",
          registrationId: current.registrationId,
          expectedRevision: initial.revision,
        },
      ],
    }),
  ).toEqual({ status: "rejected", reason: "revision-conflict" });
  expect(registry.detachOwner(owner)).toMatchObject({ drain: "unknown" });
  expect(registry.discover()).toHaveLength(1);
  expect(registry.discover()[0]?.key.origin).toBe("origin-b");
  expect(registry.readRetainedMetadata(owner, referenceId)).toEqual(initial);
  expect(
    registry.retainMetadata(owner, {
      registrationId: current.registrationId,
      expectedRevision: current.revision,
    }),
  ).toBeUndefined();
  expect(
    registry.describe(owner, [replacement], {
      instanceId: owner.instanceId,
      expectedRegistryRevision: registry.revision,
      mutations: [],
    }),
  ).toEqual({ status: "rejected", reason: "stale-generation" });
  expect(registry.releaseMetadata(owner, referenceId)).toBe(true);
  expect(registry.readRetainedMetadata(owner, referenceId)).toBeUndefined();
  expect(
    registry.describe(other, [command], {
      instanceId: other.instanceId,
      expectedRegistryRevision: registry.revision,
      mutations: [{ kind: "add", descriptor: command }],
    }),
  ).toMatchObject({ status: "described", results: [{ kind: "unchanged" }] });
});

it("registry removal tombstones preserve revisions and never reactivate a disposed key", () => {
  const registry = new ContributionRegistry("registry-tombstone", mode);
  registry.describe(owner, [command], {
    instanceId: owner.instanceId,
    expectedRegistryRevision: registry.revision,
    mutations: [{ kind: "add", descriptor: command }],
  });
  const record = registry.snapshot()[0];
  if (record === undefined) throw new Error("missing registration");
  const request = (kind: "remove" | "dispose") => ({
    instanceId: owner.instanceId,
    expectedRegistryRevision: registry.revision,
    mutations: [{ kind, registrationId: record.registrationId, expectedRevision: record.revision }],
  });
  expect(registry.describe(owner, [command], request("remove"))).toMatchObject({
    status: "described",
    results: [{ kind: "removed", state: "detached" }],
  });
  expect(registry.discover()).toEqual([]);
  expect(registry.describe(owner, [command], request("remove"))).toMatchObject({
    status: "described",
    results: [{ kind: "unchanged", revision: record.revision }],
  });
  expect(registry.describe(owner, [command], request("dispose"))).toMatchObject({
    status: "described",
    results: [{ kind: "disposed", state: "disposed" }],
  });
  const disposedRevision = registry.revision;
  expect(registry.describe(owner, [command], request("dispose"))).toMatchObject({
    status: "described",
    results: [{ kind: "unchanged" }],
  });
  expect(registry.revision).toBe(disposedRevision);
  expect(
    registry.describe(owner, [command], {
      instanceId: owner.instanceId,
      expectedRegistryRevision: registry.revision,
      mutations: [{ kind: "add", descriptor: command }],
    }),
  ).toEqual({ status: "rejected", reason: "already-disposed" });
  const nextOwner = { ...owner, instanceId: "next-instance", generation: "next-generation" };
  expect(
    registry.describe(nextOwner, [command], {
      instanceId: nextOwner.instanceId,
      expectedRegistryRevision: registry.revision,
      mutations: [{ kind: "add", descriptor: command }],
    }).status,
  ).toBe("described");
  expect(registry.discover()[0]?.key.generation).toBe("next-generation");
});

it("composition references cannot cross owners and target withdrawal leaves inert fallback metadata", () => {
  const registry = new ContributionRegistry("registry-composition", mode);
  const component: ContributionDescriptor = {
    kind: "component",
    contributionId: "component",
    placement: { slot: "main-replacement", position: 0 },
    requiredInteractions: ["text"],
    root: { kind: "text", nodeId: "text", text: "Current content" },
    fallback: { kind: "text", text: "Component unavailable" },
  };
  registry.describe(owner, [component], {
    instanceId: owner.instanceId,
    expectedRegistryRevision: registry.revision,
    mutations: [{ kind: "add", descriptor: component }],
  });
  const target = registry.snapshot()[0];
  if (target === undefined) throw new Error("missing component");
  const layout: ContributionDescriptor = {
    kind: "layout",
    contributionId: "layout",
    placement: { slot: "main-replacement", position: 1 },
    style: { direction: "column", gap: 1 },
    components: ["component"],
    fallback: { kind: "text", text: "Complete layout fallback" },
  };
  const before = registry.snapshot();
  expect(
    registry.describe(other, [layout], {
      instanceId: other.instanceId,
      expectedRegistryRevision: registry.revision,
      mutations: [{ kind: "add", descriptor: layout }],
    }),
  ).toEqual({ status: "rejected", reason: "invalid-descriptor" });
  expect(registry.snapshot()).toEqual(before);
  expect(
    registry.describe(owner, [component, layout], {
      instanceId: owner.instanceId,
      expectedRegistryRevision: registry.revision,
      mutations: [{ kind: "add", descriptor: layout }],
    }).status,
  ).toBe("described");
  expect(registry.discover()).toHaveLength(2);
  expect(
    registry.describe(owner, [component, layout], {
      instanceId: owner.instanceId,
      expectedRegistryRevision: registry.revision,
      mutations: [
        {
          kind: "remove",
          registrationId: target.registrationId,
          expectedRevision: target.revision,
        },
      ],
    }).status,
  ).toBe("described");
  expect(registry.discover()).toEqual([]);
  expect(
    registry.snapshot().find((record) => record.descriptor.kind === "layout")?.descriptor,
  ).toEqual(layout);
  expect(
    registry.snapshot().find((record) => record.registrationId === target.registrationId)?.state,
  ).toBe("detached");
});

it("tool aliases bind an explicit selected identity rather than a colliding display name", () => {
  const tool: ContributionDescriptor = {
    kind: "tool",
    contributionId: "same-name",
    description: "Same name",
    handler: { id: "handler-a", inputContract: "input-a", outputContract: "output-a" },
    inputSchemaRevision: "input-a",
    outputSchemaRevision: "output-a",
    inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
    outputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
    consent: { family: "plugin", capability: "tool.invoke" },
  };
  const a: ContributionRecord = {
    key: {
      origin: "origin-a",
      packageId: "package",
      contributionId: "same-name",
      generation: "generation-a",
    },
    package: owner.package,
    registrationId: "record-a",
    revision: "revision-a",
    state: "eligible",
    descriptor: tool,
  };
  const b: ContributionRecord = {
    ...a,
    key: { ...a.key, origin: "origin-b" },
    package: other.package,
    registrationId: "record-b",
    descriptor: { ...tool, handler: { ...tool.handler, id: "handler-b" } },
  };
  const scope = {
    runtimeId: "runtime",
    historyId: "history",
    sessionId: "session",
    profileId: "profile",
    runId: "run",
    operationId: "operation",
    generation: "run-generation",
    configRevision: "config-v1",
  };
  const policy = { revision: "policy-v1", maxBytes: 64, maxTools: 2 };
  const selection = captureContributionToolMetadata("selection-one", scope, policy, [b, a]);
  expect(
    selection?.bindings.map((binding) => [
      binding.alias,
      binding.registrationId,
      binding.handler.id,
    ]),
  ).toEqual([
    ["package__same-name", "record-a", "handler-a"],
    ["package__same-name_1", "record-b", "handler-b"],
  ]);
  expect(captureContributionToolMetadata("duplicate", scope, policy, [a, a])).toBeUndefined();
  expect(
    captureContributionToolMetadata("wrong-package", scope, policy, [
      { ...a, package: other.package },
    ]),
  ).toBeUndefined();
  expect(
    captureContributionToolMetadata("too-many", scope, { ...policy, maxTools: 1 }, [a, b]),
  ).toBeUndefined();
  expect(
    captureContributionToolMetadata("described", scope, policy, [{ ...a, state: "described" }]),
  ).toBeUndefined();
  expect(
    captureContributionToolMetadata("detached", scope, policy, [{ ...a, state: "detached" }]),
  ).toBeUndefined();
  const later = captureContributionToolMetadata("selection-two", scope, policy, [
    {
      ...a,
      revision: "revision-next",
      descriptor: { ...tool, handler: { ...tool.handler, id: "next-handler" } },
    },
  ]);
  expect(later?.selectionId).toBe("selection-two");
  expect(later?.bindings[0]?.handler.id).toBe("next-handler");
  expect(selection?.bindings[0]?.handler.id).toBe("handler-a");
});

it("tool aliases read as package and tool, stay provider-legal and never collide", () => {
  expect(
    contributionToolAliases([
      { packageId: "route", contributionId: "inspect" },
      { packageId: "a b", contributionId: "x.y" },
      { packageId: "a_b", contributionId: "x_y" },
      { packageId: "mcp", contributionId: "echo" },
      { packageId: "9", contributionId: "t" },
      { packageId: "p".repeat(80), contributionId: "t".repeat(80) },
    ]),
  ).toEqual([
    "route__inspect",
    "a_b__x_y",
    "a_b__x_y_2",
    "pmcp__echo",
    "p9__t",
    `${"p".repeat(22)}__${"t".repeat(34)}`,
  ]);
});

it("registry rejects duplicate targets and over-capacity batches without losing a permitted sibling", () => {
  const registry = new ContributionRegistry("registry-capacity", {
    ...mode,
    limits: { ...mode.limits, collectionEntries: 16 },
  });
  const initialRevision = registry.revision;
  expect(
    registry.describe(owner, [command], {
      instanceId: owner.instanceId,
      expectedRegistryRevision: registry.revision,
      mutations: [
        { kind: "add", descriptor: command },
        { kind: "add", descriptor: command },
      ],
    }),
  ).toEqual({ status: "rejected", reason: "invalid-descriptor" });
  expect(registry.revision).toBe(initialRevision);
  expect(registry.snapshot()).toEqual([]);
  const many = Array.from({ length: 17 }, (_, index) => ({
    ...command,
    contributionId: `command-${index}`,
  }));
  expect(
    registry.describe(owner, many, {
      instanceId: owner.instanceId,
      expectedRegistryRevision: registry.revision,
      mutations: many.map((descriptor) => ({ kind: "add", descriptor })),
    }),
  ).toEqual({ status: "rejected", reason: "limit-exceeded" });
  expect(registry.snapshot()).toEqual([]);
  expect(
    registry.describe(owner, [command], {
      instanceId: owner.instanceId,
      expectedRegistryRevision: registry.revision,
      mutations: [{ kind: "add", descriptor: command }],
    }).status,
  ).toBe("described");
  expect(registry.discover()).toHaveLength(1);
});

it("placement changes require a reviewed same-family declaration and configuration namespaces stay unique", () => {
  const registry = new ContributionRegistry("registry-placement", mode);
  registry.describe(owner, [command], {
    instanceId: owner.instanceId,
    expectedRegistryRevision: registry.revision,
    mutations: [{ kind: "add", descriptor: command }],
  });
  const record = registry.snapshot()[0];
  if (record === undefined) throw new Error("missing command");
  const moved: ContributionDescriptor = {
    ...command,
    placement: { surface: "command-palette", position: 5 },
  };
  const move = {
    instanceId: owner.instanceId,
    expectedRegistryRevision: registry.revision,
    mutations: [
      {
        kind: "move",
        registrationId: record.registrationId,
        expectedRevision: record.revision,
        placement: moved.placement,
      },
    ],
  };
  expect(registry.describe(owner, [command], move)).toEqual({
    status: "rejected",
    reason: "undeclared-contribution",
  });
  expect(registry.snapshot()[0]).toEqual(record);
  expect(registry.describe(owner, [moved], move)).toMatchObject({
    status: "described",
    results: [{ kind: "moved" }],
  });
  expect(registry.snapshot()[0]?.descriptor).toEqual(moved);
  const configuration: ContributionDescriptor = {
    kind: "configuration",
    contributionId: "settings",
    fields: [
      {
        key: "enabled",
        label: "Enabled",
        type: { kind: "boolean" },
        default: { kind: "value", value: false },
      },
    ],
  };
  const competing: ContributionDescriptor = { ...configuration, contributionId: "other-settings" };
  const before = registry.snapshot();
  expect(
    registry.describe(owner, [configuration, competing], {
      instanceId: owner.instanceId,
      expectedRegistryRevision: registry.revision,
      mutations: [
        { kind: "add", descriptor: configuration },
        { kind: "add", descriptor: competing },
      ],
    }),
  ).toEqual({ status: "rejected", reason: "identity-conflict" });
  expect(registry.snapshot()).toEqual(before);
  expect(
    registry.describe(owner, [configuration], {
      instanceId: owner.instanceId,
      expectedRegistryRevision: registry.revision,
      mutations: [{ kind: "add", descriptor: configuration }],
    }).status,
  ).toBe("described");
});

it("registry rejects accessor and proxy inputs atomically while retaining a stable plain-data cut", () => {
  const registry = new ContributionRegistry("registry-data-cut", mode);
  const editable = { ...command, handler: { ...command.handler } };
  const initialDescription = editable.description;
  const initialHandler = editable.handler.id;
  const request = {
    instanceId: owner.instanceId,
    expectedRegistryRevision: registry.revision,
    mutations: [{ kind: "add", descriptor: editable }],
  };
  let getters = 0;
  const changing = Object.defineProperty({ ...editable }, "handler", {
    enumerable: true,
    get() {
      getters++;
      return { ...editable.handler, id: `changed-${getters}` };
    },
  });
  const throwing = Object.defineProperty({ ...request }, "mutations", {
    enumerable: true,
    get() {
      getters++;
      throw new Error("must not read");
    },
  });
  let traps = 0;
  const proxy = new Proxy(request, {
    get() {
      traps++;
      throw new Error("must not get");
    },
    ownKeys() {
      traps++;
      throw new Error("must not enumerate");
    },
  });
  const custom = Object.assign(Object.create({ inherited: true }), request);
  const sparseMutations: unknown[] = [];
  sparseMutations.length = 1;
  for (const invalid of [throwing, proxy, custom, { ...request, mutations: sparseMutations }]) {
    expect(registry.describe(owner, [editable], invalid)).toEqual({
      status: "rejected",
      reason: "invalid-descriptor",
    });
    expect(registry.snapshot()).toEqual([]);
  }
  expect(
    registry.describe(owner, [changing], {
      ...request,
      mutations: [{ kind: "add", descriptor: changing }],
    }),
  ).toEqual({ status: "rejected", reason: "invalid-descriptor" });
  expect(getters).toBe(0);
  expect(traps).toBe(0);
  expect(
    registry.describe(owner, [editable], Object.assign(Object.create(null), request)).status,
  ).toBe("described");
  const first = registry.snapshot()[0];
  if (first === undefined) throw new Error("missing permitted registration");
  const retained = registry.retainMetadata(owner, {
    registrationId: first.registrationId,
    expectedRevision: first.revision,
  });
  if (retained === undefined) throw new Error("missing retained metadata");
  editable.description = "Caller changed description";
  editable.handler.id = "caller-changed-handler";
  expect(registry.snapshot()[0]?.descriptor).toMatchObject({
    description: initialDescription,
    handler: { id: initialHandler },
  });
  expect(
    registry.describe(owner, [editable], {
      instanceId: owner.instanceId,
      expectedRegistryRevision: registry.revision,
      mutations: [
        {
          kind: "replace",
          registrationId: first.registrationId,
          expectedRevision: first.revision,
          descriptor: editable,
        },
      ],
    }).status,
  ).toBe("described");
  expect(registry.readRetainedMetadata(owner, retained)?.descriptor).toMatchObject({
    description: initialDescription,
    handler: { id: initialHandler },
  });
  expect(registry.snapshot()[0]?.descriptor).toEqual(editable);
});
