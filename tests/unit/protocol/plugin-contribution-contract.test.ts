import { expect, it } from "vitest";
import {
  isContributionConfigValue,
  isContributionDescriptor,
  negotiateContributions,
} from "../../../packages/protocol/src/plugin-contribution-validation.ts";
import {
  captureContributionData,
  text,
} from "../../../packages/protocol/src/plugin-contribution-guards.ts";
import {
  type ContributionDescriptor,
  type ContributionHandshake,
  type ContributionMode,
} from "../../../packages/protocol/src/plugin-contribution-contract.ts";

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
const handler = { id: "handler", inputContract: "input-v1", outputContract: "output-v1" };
const handshake: ContributionHandshake = {
  protocols: [
    { major: 1, minor: 0 },
    { major: 1, minor: 1 },
  ],
  requiredFeatures: ["contribution.registry.v1", "contribution.portable.v1"],
  optionalFeatures: [],
  requiredInteractions: ["text"],
  optionalInteractions: ["input"],
  limits: { frameBytes: 4096, nesting: 8, collectionEntries: 32, queueEvents: 4 },
};

it("portable contribution negotiation refuses unsupported required capabilities", () => {
  const textOnly: ContributionMode = {
    ...mode,
    features: ["contribution.registry.v1", "contribution.portable.v1"],
    interactions: ["text"],
  };
  expect(
    negotiateContributions(
      {
        ...handshake,
        requiredFeatures: [...handshake.requiredFeatures, "contribution.ui-composition.v1"],
      },
      textOnly,
      "client",
    ),
  ).toEqual({ status: "rejected", reason: "unsupported-required-feature" });
  expect(
    negotiateContributions({ ...handshake, requiredInteractions: ["button"] }, textOnly, "client"),
  ).toEqual({ status: "rejected", reason: "unsupported-required-interaction" });
  expect(negotiateContributions(handshake, textOnly, "client")).toEqual({
    status: "selected",
    mode: {
      protocol: { major: 1, minor: 1 },
      features: handshake.requiredFeatures,
      interactions: ["text"],
      limits: handshake.limits,
    },
  });
  expect(
    negotiateContributions(
      {
        ...handshake,
        requiredFeatures: ["contribution.ui-composition.v1"],
        requiredInteractions: [],
        optionalInteractions: [],
      },
      mode,
      "plugin",
    ),
  ).toEqual({ status: "rejected", reason: "unsupported-required-feature" });
  expect(negotiateContributions(handshake, mode, "plugin")).toMatchObject({
    status: "selected",
    mode: { interactions: ["text", "input"] },
  });
  expect(
    negotiateContributions(
      {
        ...handshake,
        protocols: [{ major: 1, minor: 0 }],
      },
      mode,
      "plugin",
    ),
  ).toEqual({ status: "rejected", reason: "invalid-descriptor" });
  expect(
    negotiateContributions(
      { ...handshake, protocols: [{ major: 1, minor: 0 }], optionalInteractions: [] },
      mode,
      "client",
    ),
  ).toMatchObject({
    status: "selected",
    mode: { protocol: { major: 1, minor: 0 }, features: handshake.requiredFeatures },
  });
  expect(
    negotiateContributions(
      {
        ...handshake,
        protocols: [{ major: 1, minor: 0 }],
        optionalFeatures: ["contribution.hooks.v1"],
      },
      mode,
      "client",
    ),
  ).toEqual({ status: "rejected", reason: "invalid-descriptor" });
  expect(
    negotiateContributions(
      { ...handshake, optionalFeatures: ["contribution.registry.v1"] },
      mode,
      "client",
    ),
  ).toEqual({ status: "rejected", reason: "invalid-descriptor" });
});

it("closed contribution metadata preserves typed false defaults without accepting authority fields", () => {
  const descriptors: readonly ContributionDescriptor[] = [
    {
      kind: "command",
      contributionId: "review",
      name: "review",
      description: "Review",
      handler,
      placement: { surface: "command-palette", position: 0 },
    },
    {
      kind: "tool",
      contributionId: "tool",
      description: "Inspect",
      handler,
      inputSchemaRevision: "input-v1",
      outputSchemaRevision: "output-v1",
      inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
      outputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
      consent: { family: "plugin", capability: "tool.invoke" },
    },
    { kind: "observer", contributionId: "observe", phase: "run.started", handler },
    {
      kind: "transforming-hook",
      contributionId: "transform",
      phase: "tool.before_effect",
      handler,
    },
    { kind: "controller", contributionId: "control", phase: "run.before_settle", handler },
    {
      kind: "provider",
      contributionId: "provider",
      label: "Provider",
      family: "responses",
      capabilities: [{ name: "streaming", status: "unknown" }],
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
    {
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
    },
    { kind: "session-event", contributionId: "session", phase: "session.closed", handler },
    {
      kind: "workflow",
      contributionId: "workflow",
      label: "Review work",
      route: {
        kind: "run-controller",
        registrationId: "control-registration",
        expectedRevision: "control-v1",
      },
    },
    {
      kind: "reviewer",
      contributionId: "reviewer",
      label: "Command reviewer",
      target: "command-review",
      adapterContract: "review-v1",
      supportedCriteria: ["maximum-risk"],
    },
    {
      kind: "notification",
      contributionId: "notice",
      severity: "info",
      fallback: { kind: "text", text: "Complete notice" },
    },
  ];
  for (const descriptor of descriptors) {
    expect(isContributionDescriptor(descriptor, mode)).toBe(true);
    expect(isContributionDescriptor({ ...descriptor, permission: "all" }, mode)).toBe(false);
    expect(isContributionDescriptor({ ...descriptor, credential: "not-a-credential" }, mode)).toBe(
      false,
    );
  }
  const configuration = descriptors.find((descriptor) => descriptor.kind === "configuration");
  expect(configuration).toBeDefined();
  expect(
    isContributionDescriptor(
      {
        ...configuration,
        fields: [
          {
            key: "enabled",
            label: "Enabled",
            type: { kind: "boolean" },
            default: { kind: "value", value: "false" },
          },
        ],
      },
      mode,
    ),
  ).toBe(false);
  // The value fits a boolean, so only the field's own type check can refuse this.
  expect(
    isContributionDescriptor(
      {
        ...configuration,
        fields: [
          {
            key: "enabled",
            label: "Enabled",
            type: { kind: "boolean", extra: true },
            default: { kind: "value", value: false },
          },
        ],
      },
      mode,
    ),
  ).toBe(false);
  expect(isContributionConfigValue(false, { kind: "boolean" })).toBe(true);
  expect(isContributionConfigValue(0, { kind: "integer", min: 0, max: 1 })).toBe(true);
  expect(isContributionConfigValue("", { kind: "text", maxBytes: 1 })).toBe(true);
  expect(isContributionConfigValue("é", { kind: "text", maxBytes: 1 })).toBe(false);
  expect(
    isContributionDescriptor(
      {
        kind: "tool",
        contributionId: "tool",
        description: "Inspect",
        handler,
        inputSchemaRevision: "different",
        outputSchemaRevision: "output-v1",
        inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
        outputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
        consent: { family: "plugin", capability: "tool.invoke" },
      },
      mode,
    ),
  ).toBe(false);
  expect(
    isContributionDescriptor(
      { kind: "controller", contributionId: "control", phase: "tool.before_effect", handler },
      mode,
    ),
  ).toBe(false);
  expect(
    isContributionDescriptor(
      { kind: "session-event", contributionId: "session", phase: "run.started", handler },
      mode,
    ),
  ).toBe(false);
  expect(
    isContributionDescriptor(descriptors[5], { ...mode, features: ["contribution.registry.v1"] }),
  ).toBe(false);
});

it("portable declarations validate the complete inert tree and exact composition references", () => {
  const component: ContributionDescriptor = {
    kind: "component",
    contributionId: "editor",
    placement: { slot: "main-replacement", position: 0 },
    requiredInteractions: ["group", "input", "button"],
    fallback: { kind: "text", text: "Editor unavailable" },
    root: {
      kind: "group",
      nodeId: "root",
      label: "Editor",
      children: [
        { kind: "input", nodeId: "field", label: "Text", value: "", maxBytes: 32 },
        { kind: "button", nodeId: "submit", label: "Submit" },
      ],
    },
  };
  expect(isContributionDescriptor(component, mode)).toBe(true);
  expect(
    isContributionDescriptor({ ...component, requiredInteractions: ["group", "input"] }, mode),
  ).toBe(false);
  expect(
    isContributionDescriptor(
      {
        ...component,
        root: {
          kind: "group",
          nodeId: "root",
          label: "Editor",
          children: [
            { kind: "input", nodeId: "same", label: "Text", value: "", maxBytes: 32 },
            { kind: "button", nodeId: "same", label: "Submit" },
          ],
        },
      },
      mode,
    ),
  ).toBe(false);
  expect(
    isContributionDescriptor(
      { ...component, root: { kind: "button", nodeId: "submit", label: "Submit", handler } },
      mode,
    ),
  ).toBe(false);
  const layout = {
    kind: "layout",
    contributionId: "layout",
    placement: { slot: "right", position: 1 },
    style: { direction: "column", gap: 2 },
    components: ["editor"],
    fallback: { kind: "text", text: "Layout unavailable" },
  };
  expect(isContributionDescriptor(layout, mode)).toBe(true);
  expect(
    isContributionDescriptor(
      { ...layout, components: [...layout.components, ...layout.components] },
      mode,
    ),
  ).toBe(false);
  expect(
    isContributionDescriptor(
      { ...layout, style: { direction: "column", gap: 2, css: "display:none" } },
      mode,
    ),
  ).toBe(false);
  expect(
    isContributionDescriptor({ ...layout, placement: { slot: "approval", position: 1 } }, mode),
  ).toBe(false);
  expect(
    isContributionDescriptor(
      {
        kind: "navigation",
        contributionId: "nav",
        placement: layout.placement,
        label: "Editor",
        target: { registrationId: "editor-record", expectedRevision: "editor-v1" },
        fallback: layout.fallback,
      },
      mode,
    ),
  ).toBe(true);
  expect(
    isContributionDescriptor(
      {
        kind: "navigation",
        contributionId: "nav",
        placement: layout.placement,
        label: "Editor",
        target: { url: "https://example.invalid" },
        fallback: layout.fallback,
      },
      mode,
    ),
  ).toBe(false);
});

it("transforming metadata admits only the three transformation phases under hooks-only negotiation", () => {
  const hooksOnly: ContributionMode = {
    ...mode,
    features: ["contribution.registry.v1", "contribution.hooks.v1"],
  };
  for (const phase of ["message.before_request", "model.before_request", "tool.before_effect"]) {
    expect(
      isContributionDescriptor(
        { kind: "transforming-hook", contributionId: "transform", phase, handler },
        hooksOnly,
      ),
    ).toBe(true);
  }
  for (const phase of ["session.opened", "run.started", "tool.completed", "run.before_settle"]) {
    expect(
      isContributionDescriptor(
        { kind: "transforming-hook", contributionId: "transform", phase, handler },
        hooksOnly,
      ),
    ).toBe(false);
  }
  expect(
    isContributionDescriptor(
      { kind: "controller", contributionId: "control", phase: "run.before_settle", handler },
      hooksOnly,
    ),
  ).toBe(true);
});

it("contribution metadata refuses executable object shapes without reading accessors or proxy traps", () => {
  const notification = {
    kind: "notification",
    contributionId: "notice",
    severity: "info",
    fallback: { kind: "text", text: "Notice" },
  };
  let getterCalls = 0;
  const changing = Object.defineProperty({ ...notification }, "fallback", {
    enumerable: true,
    get() {
      getterCalls++;
      return getterCalls === 1 ? notification.fallback : { kind: "text", text: "Changed" };
    },
  });
  const throwing = Object.defineProperty({ ...notification }, "fallback", {
    enumerable: true,
    get() {
      getterCalls++;
      throw new Error("must not read");
    },
  });
  let traps = 0;
  const proxy = new Proxy(notification, {
    get() {
      traps++;
      throw new Error("must not get");
    },
    ownKeys() {
      traps++;
      throw new Error("must not enumerate");
    },
    getPrototypeOf() {
      traps++;
      throw new Error("must not inspect prototype");
    },
  });
  const sparseInteractions: unknown[] = [];
  sparseInteractions.length = 1;
  const sparse = { ...handshake, requiredInteractions: sparseInteractions };
  const hidden = Object.defineProperty({ ...notification }, "hidden", { value: "not JSON data" });
  const symbol = { ...notification, [Symbol("hidden")]: "not JSON data" };
  const custom = Object.assign(Object.create({ inherited: true }), notification);
  const decoratedArray = Object.assign(["text"], { extra: true });
  for (const input of [changing, throwing, proxy, hidden, symbol, custom]) {
    expect(isContributionDescriptor(input, mode)).toBe(false);
  }
  expect(negotiateContributions(sparse, mode, "client")).toEqual({
    status: "rejected",
    reason: "invalid-descriptor",
  });
  expect(
    negotiateContributions({ ...handshake, requiredInteractions: decoratedArray }, mode, "client"),
  ).toEqual({ status: "rejected", reason: "invalid-descriptor" });
  expect(getterCalls).toBe(0);
  expect(traps).toBe(0);
  expect(isContributionDescriptor(notification, mode)).toBe(true);
  expect(isContributionDescriptor(Object.assign(Object.create(null), notification), mode)).toBe(
    true,
  );
});

it("interactive view requires declared action handler and portable bounds", () => {
  const view = {
    kind: "view",
    contributionId: "preferences",
    viewId: "preferences",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["button"],
    fallback: { kind: "text", text: "Preferences" },
    root: { kind: "button", nodeId: "save", label: "Save" },
    actionHandler: handler,
  };
  expect(isContributionDescriptor(view, mode, true)).toBe(true);
  const { actionHandler: _handler, ...legacy } = view;
  expect(isContributionDescriptor(legacy, mode)).toBe(true);
  expect(isContributionDescriptor(legacy, mode, true)).toBe(false);
  for (const invalid of [
    { ...view, actionHandler: null },
    { ...view, actionHandler: { ...handler, authority: true } },
    { ...view, unexpected: true },
    { ...view, root: { ...view.root, label: "x".repeat(65536) } },
  ])
    expect(isContributionDescriptor(invalid, mode, true)).toBe(false);
  expect(
    isContributionDescriptor(view, { ...mode, features: ["contribution.registry.v1"] }, true),
  ).toBe(false);
  expect(
    isContributionDescriptor(view, { ...mode, limits: { ...mode.limits, frameBytes: 128 } }, true),
  ).toBe(false);
  const display = {
    ...view,
    requiredInteractions: ["text"],
    root: { kind: "text", nodeId: "text", text: "Status" },
    actionHandler: null,
  };
  expect(isContributionDescriptor(display, mode, true)).toBe(true);
});

it("a status view may name one of its own commands to run on press, and nothing else", () => {
  const status = {
    kind: "view",
    contributionId: "status-view",
    viewId: "status",
    placement: { surface: "running-work", position: 0 },
    requiredInteractions: ["text"],
    fallback: { kind: "text", text: "Budget" },
    root: { kind: "text", nodeId: "budget", text: "" },
    actionHandler: null,
    pressCommand: "budget",
  };
  expect(isContributionDescriptor(status, mode, true)).toBe(true);
  const { actionHandler: _none, ...legacy } = status;
  expect(isContributionDescriptor(legacy, mode)).toBe(true);
  for (const pressCommand of [
    "other.budget",
    "plugin.command.other.budget",
    "Budget",
    "x".repeat(65),
    "",
    "two words",
    7,
  ])
    expect(isContributionDescriptor({ ...status, pressCommand }, mode, true)).toBe(false);
  expect(
    isContributionDescriptor(
      { ...status, placement: { surface: "session-panel", position: 0 } },
      mode,
      true,
    ),
  ).toBe(false);
});

it("rich tables require a portable tree and reject malformed or oversized data", () => {
  const descriptor = {
    kind: "view",
    contributionId: "status",
    viewId: "status",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["button"],
    fallback: { kind: "text", text: "Status" },
    root: { kind: "button", nodeId: "refresh", label: "Refresh" },
    rich: { kind: "table", columns: ["Name", "Status"], rows: [["Build", "Ready"]] },
  };
  expect(isContributionDescriptor(descriptor, mode)).toBe(true);
  const { root: _root, ...withoutRoot } = descriptor;
  expect(isContributionDescriptor(withoutRoot, mode)).toBe(false);
  const { fallback: _fallback, ...withoutFallback } = descriptor;
  expect(isContributionDescriptor(withoutFallback, mode)).toBe(false);
  for (const rich of [
    { ...descriptor.rich, kind: "script" },
    { ...descriptor.rich, code: "execute" },
    { ...descriptor.rich, columns: [] },
    { ...descriptor.rich, rows: [["missing cell"]] },
    { ...descriptor.rich, rows: Array.from({ length: 65 }, () => ["a", "b"]) },
    { ...descriptor.rich, columns: Array.from({ length: 9 }, () => "column") },
    { ...descriptor.rich, rows: [["x".repeat(1025), "b"]] },
    { ...descriptor.rich, rows: Array.from({ length: 20 }, () => ["x".repeat(1024), "b"]) },
  ])
    expect(isContributionDescriptor({ ...descriptor, rich }, mode)).toBe(false);
});

it("only a message.committed observer may ask for the committed text, and only with true", () => {
  const observer = { kind: "observer", contributionId: "o", phase: "message.committed", handler };
  expect(isContributionDescriptor(observer, mode)).toBe(true);
  expect(isContributionDescriptor({ ...observer, includeText: true }, mode)).toBe(true);
  expect(isContributionDescriptor({ ...observer, includeText: false }, mode)).toBe(false);
  expect(
    isContributionDescriptor({ ...observer, phase: "run.settled", includeText: true }, mode),
  ).toBe(false);
});

const nest = (levels: number): unknown => (levels === 0 ? 0 : [nest(levels - 1)]);

it("contribution text limits count UTF-8 bytes, not UTF-16 units, up to the exact budget", () => {
  // Byte widths: "a" U+0061 = 1, "é" U+00E9 = 2, "€" U+20AC = 3, "😀" U+1F600 = 4 (two UTF-16 units).
  const cases: [string, number][] = [
    ["a".repeat(8), 8],
    ["é".repeat(5), 10],
    ["€".repeat(4), 12],
    ["😀".repeat(3), 12],
    ["aé€😀", 10],
  ];
  for (const [value, bytes] of cases) {
    expect(text(value, bytes)).toBe(true);
    expect(text(value, bytes - 1)).toBe(false);
  }
  for (const lone of ["\ud800", "a\udc00", "😀\ud83d"]) expect(text(lone, 64)).toBe(false);

  // A captured string also pays its two JSON quotes against the 65536-byte frame budget:
  // 16383 × 4 + 2 = 65534 bytes of text + 2 quotes = exactly 65536.
  const atLimit = `${"😀".repeat(16383)}é`;
  expect(captureContributionData(atLimit)).toBe(atLimit);
  expect(captureContributionData(`${atLimit}a`)).toBeUndefined();
  // 21845 × 3 = 65535 bytes but only 21845 UTF-16 units: over budget once counted in bytes.
  expect(captureContributionData("€".repeat(21845))).toBeUndefined();
  expect(captureContributionData({ k: "\ud800" })).toBeUndefined();

  // Depth counts from the root at 0: a number nested in 32 arrays sits at depth 32, the limit.
  expect(captureContributionData(nest(32))).toEqual(nest(32));
  expect(captureContributionData(nest(33))).toBeUndefined();
});
