import { expect, it } from "vitest";
import {
  fitsContributionEnvelope,
  isContributionDescriptor,
} from "../../../packages/protocol/src/plugin-contribution-validation.ts";
import { type ContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";
import {
  captureContributionSnapshot,
  captureContributionRecord,
  captureContributionSnapshotBase,
  decodeContributionSnapshot,
  encodeContributionSnapshot,
  isContributionCursor,
  isContributionDelivery,
  isContributionRecord,
  type ContributionRecord,
  type ContributionSnapshot,
} from "../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import type { PublicView } from "../../../packages/protocol/src/public-session-methods.ts";

const mode: ContributionMode = {
  protocol: { major: 1, minor: 1 },
  features: ["contribution.registry.v1", "contribution.portable.v1", "contribution.metadata.v1"],
  interactions: ["text", "group", "input", "choice", "button"],
  limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
};
const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
const view: PublicView = {
  target: { identity, operationId: "operation" },
  execution: {
    profileId: "profile",
    runId: "run",
    generation: "run-generation",
    configRevision: "config",
  },
  scope: {
    pluginId: "origin-qualified-plugin",
    pluginGeneration: "generation",
    viewId: "details",
    viewRevision: "view-revision",
  },
  requiredInteractions: ["group", "input", "button"],
  fallback: { kind: "text", text: "Details unavailable" },
  root: {
    kind: "group",
    nodeId: "form",
    label: "Details",
    children: [
      { kind: "input", nodeId: "name", label: "Name", value: "Ada", maxBytes: 64 },
      { kind: "button", nodeId: "save", label: "Save" },
    ],
  },
};
function record(index = 0): ContributionRecord {
  return {
    key: {
      origin: "local",
      packageId: "details",
      contributionId: `notice-${index}`,
      generation: "generation",
    },
    package: {
      origin: "local",
      id: "details",
      version: { major: 1, minor: 0, patch: 0 },
      digest: "digest",
    },
    registrationId: `registration-${index}`,
    revision: "revision",
    state: "described",
    descriptor: {
      kind: "notification",
      contributionId: `notice-${index}`,
      severity: "info",
      fallback: { kind: "text", text: "Ready" },
    },
  };
}
function snapshot(count = 1): ContributionSnapshot {
  return {
    identity,
    cursor: { streamId: "stream", sequence: "0" },
    registryRevision: "registry",
    configRevision: "config",
    records: Array.from({ length: count }, (_, index) => record(index)),
    deliveries: [
      {
        deliveryId: "delivery",
        delivery: { kind: "form", view, fieldNodeIds: ["name"], submitNodeId: "save" },
      },
    ],
  };
}

it("contribution snapshot roundtrips namespaced inert portable values", () => {
  const input = snapshot();
  const frame = encodeContributionSnapshot(input, mode);
  expect(decodeContributionSnapshot(frame, mode)).toEqual(input);
  const captured = captureContributionSnapshot(input, mode);
  expect(captured).toEqual(input);
  expect(captured).not.toBe(input);
  expect(captureContributionSnapshotBase(input, mode)).toEqual(input);
  expect(
    captureContributionSnapshotBase({ ...input, notificationStatuses: [] }, mode),
  ).toBeUndefined();
});

it("contribution records enforce package identity and feature selected descriptors", () => {
  const base = record();
  const provider = {
    ...base,
    descriptor: {
      kind: "provider",
      contributionId: base.key.contributionId,
      label: "Provider",
      family: "responses",
      capabilities: [{ name: "text-output", status: "unknown" }],
      adapterContract: "provider.normalized.v1",
      prepare: {
        id: "prepare",
        inputContract: "provider.prepare.input.v1",
        outputContract: "provider.prepare.output.v1",
      },
      complete: {
        id: "complete",
        inputContract: "provider.complete.input.v1",
        outputContract: "provider.complete.output.v1",
      },
      models: [
        { id: "model", label: "Model", contextTokens: 4096, maxOutputTokens: 1024, efforts: [] },
      ],
    },
  };
  expect(isContributionRecord(provider, mode)).toBe(true);
  expect(isContributionRecord(provider, { ...mode, features: ["contribution.registry.v1"] })).toBe(
    false,
  );
  expect(isContributionRecord(provider, { ...mode, protocol: { major: 1, minor: 0 } })).toBe(false);
  expect(
    isContributionRecord(
      { ...provider, descriptor: { ...provider.descriptor, endpoint: "not-a-descriptor-field" } },
      mode,
    ),
  ).toBe(false);
  expect(isContributionRecord({ ...base, key: { ...base.key, packageId: "other" } }, mode)).toBe(
    false,
  );
  expect(
    isContributionRecord(
      { ...base, descriptor: { ...base.descriptor, contributionId: "other" } },
      mode,
    ),
  ).toBe(false);
  expect(
    captureContributionSnapshot({ ...snapshot(), records: [base, base] }, mode),
  ).toBeUndefined();
  expect(
    captureContributionSnapshot(
      {
        ...snapshot(),
        records: [
          base,
          {
            ...record(1),
            package: { ...base.package, digest: "different-digest" },
          },
        ],
      },
      mode,
    ),
  ).toBeUndefined();
  expect(isContributionRecord(base, mode)).toBe(true);
});

it("portable deliveries validate actual view nodes and form choice references", () => {
  const form = { kind: "form", view, fieldNodeIds: ["name"], submitNodeId: "save" };
  expect(isContributionDelivery(form, mode)).toBe(true);
  expect(isContributionDelivery({ ...form, fieldNodeIds: ["save"] }, mode)).toBe(false);
  expect(isContributionDelivery({ ...form, fieldNodeIds: ["name", "name"] }, mode)).toBe(false);
  expect(isContributionDelivery({ ...form, submitNodeId: "missing" }, mode)).toBe(false);
  expect(
    isContributionDelivery({ ...form, view: { ...view, requiredInteractions: ["text"] } }, mode),
  ).toBe(false);
  expect(
    isContributionDelivery(
      { ...form, view: { ...view, requiredInteractions: [...view.requiredInteractions, "text"] } },
      mode,
    ),
  ).toBe(false);
  expect(
    isContributionDelivery(
      {
        ...form,
        view: {
          ...view,
          root: { kind: "input", nodeId: "name", label: "Name", value: "long", maxBytes: 1 },
        },
      },
      mode,
    ),
  ).toBe(false);
  const choicesView: PublicView = {
    ...view,
    requiredInteractions: ["choice"],
    root: {
      kind: "choice",
      nodeId: "pick",
      label: "Pick",
      options: [{ id: "one", label: "One" }],
      selectedId: "one",
    },
  };
  expect(
    isContributionDelivery({ kind: "choices", view: choicesView, choiceNodeId: "pick" }, mode),
  ).toBe(true);
  expect(
    isContributionDelivery({ kind: "choices", view: choicesView, choiceNodeId: "missing" }, mode),
  ).toBe(false);
  expect(
    isContributionDelivery(
      {
        kind: "choices",
        view: { ...choicesView, root: { ...choicesView.root, selectedId: "missing" } },
        choiceNodeId: "pick",
      },
      mode,
    ),
  ).toBe(false);
});

it("registry only snapshots refuse deliveries without losing the empty control", () => {
  const registry: ContributionMode = { ...mode, features: ["contribution.registry.v1"] };
  expect(captureContributionSnapshot({ ...snapshot(), deliveries: [] }, registry)).toBeDefined();
  expect(captureContributionSnapshot(snapshot(), registry)).toBeUndefined();
  const notification = {
    kind: "notification",
    target: view.target,
    execution: view.execution,
    key: record().key,
    severity: "info",
    text: "Ready",
  };
  expect(isContributionDelivery(notification, mode)).toBe(true);
  expect(isContributionDelivery(notification, registry)).toBe(false);
  expect(
    captureContributionSnapshot(
      {
        ...snapshot(),
        deliveries: [
          {
            deliveryId: "notice",
            delivery: {
              ...notification,
              target: { ...view.target, identity: { ...identity, sessionId: "other" } },
            },
          },
        ],
      },
      mode,
    ),
  ).toBeUndefined();
});

it("complete contribution snapshots retain seventeen and one hundred twenty eight records", () => {
  expect(captureContributionSnapshot(snapshot(17), mode)).toEqual(snapshot(17));
  const maximum = snapshot(128);
  expect(decodeContributionSnapshot(encodeContributionSnapshot(maximum, mode), mode)).toEqual(
    maximum,
  );
  const envelope = {
    protocol: "sypi.contribution",
    version: mode.protocol,
    channelId: "channel",
    jsonrpc: "2.0",
    id: "c:snapshot",
    result: { snapshot: maximum, viewBindings: [] },
  };
  expect(fitsContributionEnvelope(envelope, mode)).toBe(true);
  expect(captureContributionSnapshot(snapshot(129), mode)).toBeUndefined();
  expect(
    captureContributionSnapshot(snapshot(17), {
      ...mode,
      limits: { ...mode.limits, collectionEntries: 16 },
    }),
  ).toBeUndefined();
});

it("contribution snapshot encoded bytes and nesting refuse rather than truncate", () => {
  const input = { ...snapshot(17), deliveries: [] };
  const bytes = encodeContributionSnapshot(input, mode).byteLength;
  const exactMode = { ...mode, limits: { ...mode.limits, frameBytes: bytes } };
  expect(
    decodeContributionSnapshot(encodeContributionSnapshot(input, exactMode), exactMode),
  ).toEqual(input);
  expect(() =>
    encodeContributionSnapshot(input, {
      ...mode,
      limits: { ...mode.limits, frameBytes: bytes - 1 },
    }),
  ).toThrow(TypeError);
  expect(
    captureContributionSnapshot(snapshot(), { ...mode, limits: { ...mode.limits, nesting: 4 } }),
  ).toBeUndefined();
  expect(captureContributionSnapshot(snapshot(), mode)).toBeDefined();
  const wrapped = {
    protocol: "sypi.contribution",
    version: mode.protocol,
    channelId: "channel",
    jsonrpc: "2.0",
    id: "c:snapshot",
    result: { snapshot: input, viewBindings: [] },
  };
  expect(fitsContributionEnvelope(wrapped, exactMode)).toBe(false);
});

it("contribution snapshots reject malformed unicode unknown fields and unsafe cursors", () => {
  const input = snapshot();
  expect(captureContributionSnapshot({ ...input, extra: true }, mode)).toBeUndefined();
  expect(
    captureContributionSnapshot({ ...input, registryRevision: "\ud800" }, mode),
  ).toBeUndefined();
  for (const sequence of ["01", "-1", "1.0", "1e3", "", "9".repeat(129), 9007199254740992]) {
    expect(isContributionCursor({ streamId: "stream", sequence })).toBe(false);
  }
  expect(isContributionCursor({ streamId: "stream", sequence: "9007199254740993" })).toBe(true);
  const frame = new TextEncoder().encode(
    JSON.stringify(input).replace('"sequence":"0"', '"sequence":"0","sequence":"1"') + "\n",
  );
  expect(() => decodeContributionSnapshot(frame, mode)).toThrow(SyntaxError);
  const malformed = new TextEncoder().encode(
    JSON.stringify(input).replace('"registryRevision":"registry"', '"registryRevision":"\\ud800"') +
      "\n",
  );
  expect(() => decodeContributionSnapshot(malformed, mode)).toThrow(SyntaxError);
  expect(() => decodeContributionSnapshot(new Uint8Array([0xff, 0x0a]), mode)).toThrow(SyntaxError);
  expect(decodeContributionSnapshot(encodeContributionSnapshot(input, mode), mode)).toEqual(input);
});

it("contribution snapshot capture refuses accessors without evaluating them", () => {
  let accessed = false;
  const input = {
    ...snapshot(),
    get registryRevision() {
      accessed = true;
      return "revision";
    },
  };
  expect(captureContributionSnapshot(input, mode)).toBeUndefined();
  expect(accessed).toBe(false);
  expect(captureContributionSnapshot(snapshot(), mode)).toBeDefined();
});

it("a captured snapshot keeps its values when the caller later edits its own objects", () => {
  const input = snapshot(2);
  const captured = captureContributionSnapshot(input, mode);
  const expected = structuredClone(input);
  const first = input.records[0] as { descriptor: { fallback: { text: string } } };
  first.descriptor.fallback.text = "Changed";
  (input.records as ContributionRecord[]).pop();
  (input.cursor as { sequence: string }).sequence = "9";
  expect(captured).toEqual(expected);
  const alone = record();
  const capturedRecord = captureContributionRecord(alone, mode);
  (alone.descriptor as { severity: string }).severity = "error";
  expect(capturedRecord?.descriptor).toEqual(record().descriptor);
});

it("public checks refuse a descriptor whose value hides behind an accessor", () => {
  const plain = record().descriptor;
  expect(isContributionDescriptor(plain, mode)).toBe(true);
  // A getter could answer the check with one value and the later read with another.
  const fallback = Object.defineProperty({ kind: "text" }, "text", {
    enumerable: true,
    get: () => "Ready",
  });
  const hidden = { ...plain, fallback };
  expect(isContributionDescriptor(hidden, mode)).toBe(false);
  expect(captureContributionRecord({ ...record(), descriptor: hidden }, mode)).toBeUndefined();
  expect(fitsContributionEnvelope({ id: "c:1", result: plain }, mode)).toBe(true);
  expect(fitsContributionEnvelope({ id: "c:1", result: hidden }, mode)).toBe(false);
});

it("the envelope byte limit counts UTF-8 bytes and accepts exactly the limit", () => {
  // Each "é" is one UTF-16 unit but two UTF-8 bytes; JSON keeps it unescaped.
  const envelope = { id: "c:1", result: { text: "é".repeat(40) } };
  const bytes = JSON.stringify(envelope).length + 40;
  const limited = (frameBytes: number) => ({ ...mode, limits: { ...mode.limits, frameBytes } });
  expect(fitsContributionEnvelope(envelope, limited(bytes))).toBe(true);
  expect(fitsContributionEnvelope(envelope, limited(bytes - 1))).toBe(false);
});
