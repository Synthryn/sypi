import { expect, it } from "vitest";
import {
  decodePluginHostFrame,
  encodePluginHostFrame,
  negotiatePluginHost,
  PluginHostFramer,
} from "../../../packages/protocol/src/plugin-host-codec.ts";
import {
  isPluginHostHandler,
  isPluginHostPackage,
  isPluginHostScope,
} from "../../../packages/protocol/src/plugin-host-guards.ts";
import {
  PLUGIN_HOST_BOOTSTRAP_LIMITS,
  type PluginHostInstance,
  type PluginHostRequest,
  type PluginHostDecodeContext,
  type PluginHostFeature,
  type PluginHostMethod,
} from "../../../packages/protocol/src/plugin-host-contract.ts";
import { type ContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";

const instance: PluginHostInstance = {
  runtimeId: "runtime",
  instanceId: "instance",
  profileId: "profile",
  generation: "generation",
  configRevision: "config",
  stateNamespace: "state",
  package: {
    origin: "origin",
    id: "package",
    version: { major: 1, minor: 0, patch: 0 },
    digest: "digest",
  },
};
const version = { major: 0, minor: 1, patch: 0 };
const grants = { revision: "revision", actions: [] } as const;
const inbound = { direction: "plugin-to-host" } as const;
const frame = (value: unknown) => new TextEncoder().encode(`${JSON.stringify(value)}\n`);
function handshake(): Extract<PluginHostRequest, { method: "host.handshake" }> {
  return {
    jsonrpc: "2.0",
    id: "p:0",
    method: "host.handshake",
    params: {
      protocols: [{ major: 1, minor: 0 }],
      applicationVersion: version,
      package: instance.package,
      requiredFeatures: ["host.supervision.v1"],
      optionalFeatures: [],
      limits: { ...PLUGIN_HOST_BOOTSTRAP_LIMITS },
    },
  };
}

it("plugin host wire rejects incompatible mandatory input without admitting an instance", () => {
  const request = handshake();
  expect(decodePluginHostFrame(frame(request), inbound)).toEqual(request);
  const incompatible = {
    ...request,
    params: { ...request.params, protocols: [{ major: 2, minor: 0 }] },
  };
  expect(negotiatePluginHost(incompatible, instance, version, grants)).toMatchObject({
    error: { data: { kind: "unsupported-version" } },
  });
  expect(negotiatePluginHost(request, instance, version, grants)).toMatchObject({
    result: { instance, features: ["host.supervision.v1"] },
  });
  for (const params of [
    { ...request.params, requiredFeatures: ["unknown.required"] },
    { ...request.params, limits: { ...request.params.limits, identifierBytes: 1 } },
    {
      ...request.params,
      protocols: [
        { major: 1, minor: 0 },
        { major: 1, minor: 0 },
      ],
    },
    { ...request.params, extra: "unrecognized" },
  ])
    expect(() => decodePluginHostFrame(frame({ ...request, params }), inbound)).toThrow(
      "invalid plugin host frame",
    );
  expect(() => decodePluginHostFrame(frame({ ...request, id: "h:0" }), inbound)).toThrow(
    "invalid plugin host frame",
  );
  expect(isPluginHostPackage({ ...instance.package, grants: ["command.execute"] })).toBe(false);
  expect(
    isPluginHostHandler({ id: "echo", inputContract: "input", outputContract: "output" }),
  ).toBe(true);
  expect(isPluginHostScope({ ...instance, operationId: "operation" })).toBe(false);
});

it("host negotiation preflights actual immutable identities and selected collections", () => {
  const small = handshake();
  const offer = {
    ...small,
    params: { ...small.params, limits: { ...small.params.limits, identifierBytes: 3 } },
  };
  expect(negotiatePluginHost(offer, instance, version, grants)).toMatchObject({
    error: { data: { kind: "limit-exceeded" } },
  });
  const tiny: PluginHostInstance = {
    runtimeId: "r",
    instanceId: "i",
    profileId: "p",
    generation: "g",
    configRevision: "c",
    stateNamespace: "s",
    package: { origin: "o", id: "a", version, digest: "d" },
  };
  expect(
    negotiatePluginHost(
      { ...offer, params: { ...offer.params, package: tiny.package } },
      tiny,
      version,
      { revision: "r", actions: [] },
    ),
  ).toHaveProperty("result");
  const collection = {
    ...small,
    params: { ...small.params, limits: { ...small.params.limits, collectionEntries: 1 } },
  };
  const twoActions = { revision: "r", actions: ["operation.read", "handler.invoke"] } as const;
  expect(negotiatePluginHost(collection, instance, version, twoActions)).toHaveProperty("error");
  expect(
    negotiatePluginHost(
      {
        ...collection,
        params: {
          ...collection.params,
          limits: { ...collection.params.limits, collectionEntries: 2 },
        },
      },
      instance,
      version,
      twoActions,
    ),
  ).toHaveProperty("result");
  const deep = {
    ...small,
    params: { ...small.params, limits: { ...small.params.limits, nesting: 4 } },
  };
  expect(negotiatePluginHost(deep, instance, version, grants)).toHaveProperty("error");
  expect(negotiatePluginHost(small, instance, version, grants)).toHaveProperty("result");
});

it("host framing preserves split UTF8 and refuses noise, malformed numbers and duplicate keys", () => {
  const diagnostic = {
    jsonrpc: "2.0",
    method: "plugin.diagnostic",
    params: { instanceId: "instance", severity: "info", code: "notice", message: "雪\nmessage" },
  } as const;
  const bytes = encodePluginHostFrame(diagnostic, inbound);
  const split = bytes.findIndex((byte) => byte === 0xe9) + 1;
  const framer = new PluginHostFramer();
  expect(framer.push(bytes.slice(0, split), inbound)).toEqual([]);
  expect(framer.push(bytes.slice(split), inbound)).toEqual([diagnostic]);
  expect(
    decodePluginHostFrame(new TextEncoder().encode(`${JSON.stringify(diagnostic)}\r\n`), inbound),
  ).toEqual(diagnostic);
  for (const [source, message] of [
    ["noise\n", "invalid control frame"],
    ["\n", "invalid control frame"],
    ['\ufeff{"jsonrpc":"2.0"}\n', "invalid control frame"],
    ['{"jsonrpc":"2.0","jsonrpc":"2.0"}\n', "invalid control frame"],
    [
      '{"jsonrpc":"2.0","id":"h:1","error":{"code":1.5,"message":"no"}}\n',
      "invalid plugin host frame",
    ],
    [
      '{"jsonrpc":"2.0","id":"h:1","error":{"code":9007199254740993,"message":"no"}}\n',
      "invalid control frame",
    ],
    [
      '{"jsonrpc":"2.0","id":"h:1","result":{"output":{"rows":[{"cost":1.2}]}}}\n',
      "$.result.output.rows[0].cost=1.2 is not a safe integer",
    ],
    ["[]\n", "invalid plugin host frame"],
    ['{"jsonrpc":"2.0","id":null,"result":null}\n', "invalid plugin host frame"],
  ] as const)
    expect(() => decodePluginHostFrame(new TextEncoder().encode(source), inbound)).toThrow(message);
  expect(() => decodePluginHostFrame(Uint8Array.from([0xff, 10]), inbound)).toThrow(
    "invalid control frame",
  );
  const closed = new PluginHostFramer();
  expect(() => closed.push(new TextEncoder().encode("noise\n"), inbound)).toThrow(
    "invalid control frame",
  );
  expect(() => closed.push(bytes, inbound)).toThrow("invalid plugin host frame");
  expect(() => new PluginHostFramer().push(new Uint8Array(65537), inbound)).toThrow(
    "invalid plugin host frame",
  );
});

it("host response schemas and negotiated limits apply in both directions", () => {
  const success = {
    jsonrpc: "2.0",
    id: "h:1",
    result: {
      instanceId: "instance",
      invocationId: "call",
      status: "completed",
      output: { value: "ok" },
    },
  } as const;
  const context = { ...inbound, responseMethod: "plugin.invoke" } as const;
  expect(decodePluginHostFrame(frame(success), context)).toEqual(success);
  expect(() =>
    decodePluginHostFrame(frame(success), { ...inbound, responseMethod: "plugin.ping" }),
  ).toThrow("invalid plugin host frame");
  const limits = { ...PLUGIN_HOST_BOOTSTRAP_LIMITS, identifierBytes: 3 };
  expect(() => decodePluginHostFrame(frame(success), { ...context, limits })).toThrow(
    "invalid plugin host frame",
  );
  expect(() => encodePluginHostFrame(success, { ...context, limits })).toThrow(
    "invalid plugin host frame",
  );
  const output = (length: number) => ({
    ...success,
    result: { ...success.result, output: { value: "a".repeat(length) } },
  });
  expect(decodePluginHostFrame(frame(output(45_000)), context)).toEqual(output(45_000));
  expect(() => decodePluginHostFrame(frame(output(65_536)), context)).toThrow(
    "invalid plugin host frame",
  );
  expect(() =>
    decodePluginHostFrame(
      frame({ ...success, result: { ...success.result, output: 0.25 } }),
      context,
    ),
  ).toThrow("invalid plugin host frame");
  expect(() =>
    decodePluginHostFrame(frame({ ...success, result: { ...success.result, output: [1, 2] } }), {
      ...context,
      limits: { ...PLUGIN_HOST_BOOTSTRAP_LIMITS, collectionEntries: 1 },
    }),
  ).toThrow("invalid plugin host frame");
  expect(() =>
    decodePluginHostFrame(
      frame({ ...success, result: { ...success.result, output: "a".repeat(1500) } }),
      { ...context, limits: { ...PLUGIN_HOST_BOOTSTRAP_LIMITS, frameBytes: 1024 } },
    ),
  ).toThrow("invalid plugin host frame");
  const invocation = {
    jsonrpc: "2.0",
    id: "h:2",
    method: "plugin.ping",
    params: { instanceId: "instance", nonce: "nonce" },
  } as const;
  expect(decodePluginHostFrame(frame(invocation), { direction: "host-to-plugin" })).toEqual(
    invocation,
  );
  expect(() => decodePluginHostFrame(frame(invocation), inbound)).toThrow(
    "invalid plugin host frame",
  );
});

it("host framing accepts coalesced frames while bounding each partial line", () => {
  const diagnostic = {
    jsonrpc: "2.0",
    method: "plugin.diagnostic",
    params: {
      instanceId: "instance",
      severity: "info",
      code: "notice",
      message: "a".repeat(600),
    },
  } as const;
  const context = { ...inbound, limits: { ...PLUGIN_HOST_BOOTSTRAP_LIMITS, frameBytes: 1024 } };
  const first = encodePluginHostFrame(diagnostic, context);
  const secondValue = { ...diagnostic, params: { ...diagnostic.params, message: "b".repeat(600) } };
  const second = encodePluginHostFrame(secondValue, context);
  const combined = Uint8Array.from([...first, ...second]);
  expect(combined.length).toBeGreaterThan(context.limits.frameBytes);
  expect(new PluginHostFramer().push(combined, context)).toEqual([diagnostic, secondValue]);
  const split = new PluginHostFramer();
  expect(split.push(first, context)).toEqual([diagnostic]);
  expect(split.push(second, context)).toEqual([secondValue]);
  const partial = new PluginHostFramer();
  expect(partial.push(first.slice(0, 300), context)).toEqual([]);
  expect(partial.push(Uint8Array.from([...first.slice(300), ...second]), context)).toEqual([
    diagnostic,
    secondValue,
  ]);
  const oversized = new PluginHostFramer();
  const prefix = new TextEncoder().encode(
    '{"jsonrpc":"2.0","method":"plugin.diagnostic","params":{"message":"',
  );
  const incomplete = new Uint8Array(1024).fill(97);
  incomplete.set(prefix);
  expect(oversized.push(incomplete, context)).toEqual([]);
  expect(() => oversized.push(Uint8Array.from([97]), context)).toThrow("invalid plugin host frame");
  expect(() => oversized.push(first, context)).toThrow("invalid plugin host frame");
});

const routeMode: ContributionMode = {
  protocol: { major: 1, minor: 1 },
  features: ["contribution.registry.v1", "contribution.portable.v1", "contribution.observers.v1"],
  interactions: [],
  limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
};
const routeContext: PluginHostDecodeContext = {
  direction: "plugin-to-host",
  protocol: { major: 1, minor: 1 },
  features: [
    "host.supervision.v1",
    "host.effects.v1",
    "host.observation.v1",
    "host.contributions.v1",
  ],
  contributionMode: routeMode,
};
const routeScope = {
  runtimeId: "r",
  historyId: "h",
  sessionId: "s",
  operationId: "o",
  runId: "run",
  profileId: "p",
  generation: "g",
  configRevision: "c",
};
const routeHandler = { id: "handler", inputContract: "input", outputContract: "output" };
const occurrence = { instanceId: "instance", occurrenceId: "occurrence" };
const action = { ...occurrence, actionId: "action" };
const routeHandshake = {
  protocols: [{ major: 1, minor: 1 }],
  requiredFeatures: routeMode.features,
  optionalFeatures: [],
  requiredInteractions: [],
  optionalInteractions: [],
  limits: routeMode.limits,
};
const routeCases: readonly [PluginHostMethod, unknown, unknown][] = [
  [
    "host.effect.admit",
    { ...occurrence, remainingMs: 1000, effect: { kind: "state.read", key: "key" } },
    { ...action, actionRevision: "revision", remainingMs: 999 },
  ],
  [
    "host.effect.execute",
    { ...action, actionRevision: "revision", remainingMs: 999 },
    { ...action, status: "completed", effects: "none", value: null, reason: null },
  ],
  [
    "host.effect.cancel",
    { ...action, reason: "user" },
    { instanceId: "instance", actionId: "action", status: "accepted" },
  ],
  [
    "host.events.subscribe",
    {
      instanceId: "instance",
      registrationId: "registration",
      expectedRevision: "revision",
      remainingMs: 1000,
    },
    { instanceId: "instance", subscriptionId: "subscription", streamId: "stream", sequence: "0" },
  ],
  [
    "host.events.unsubscribe",
    { instanceId: "instance", subscriptionId: "subscription" },
    { instanceId: "instance", subscriptionId: "subscription", status: "unsubscribed" },
  ],
  [
    "plugin.observe",
    {
      ...occurrence,
      observationId: "observation",
      subscriptionId: "subscription",
      streamId: "stream",
      sequence: "1",
      handler: routeHandler,
      remainingMs: 1000,
      origin: { profileId: "profile", configRevision: "config", submissionId: null },
      event: {
        phase: "approval.waiting",
        context: { kind: "operation", scope: routeScope },
        eventId: "event",
        revision: "revision",
        outcome: "pending",
        relatedId: "approval",
        subject: { kind: "none" },
      },
    },
    { instanceId: "instance", observationId: "observation", status: "observed" },
  ],
  [
    "plugin.observe.cancel",
    { instanceId: "instance", observationId: "observation", reason: "deadline" },
    { instanceId: "instance", observationId: "observation", status: "accepted" },
  ],
  [
    "host.contributions.negotiate",
    { instanceId: "instance", handshake: routeHandshake },
    { instanceId: "instance", negotiation: { status: "selected", mode: routeMode } },
  ],
  [
    "host.contributions.describe",
    {
      instanceId: "instance",
      expectedRegistryRevision: "revision",
      mutations: [
        {
          kind: "add",
          descriptor: {
            kind: "command",
            contributionId: "command",
            name: "command",
            description: "Command",
            handler: routeHandler,
            placement: { surface: "command-palette", position: 0 },
          },
        },
      ],
    },
    {
      status: "described",
      registryRevision: "next",
      results: [
        { kind: "added", registrationId: "registration", revision: "revision", state: "described" },
      ],
    },
  ],
  [
    "plugin.view.action",
    {
      ...occurrence,
      invocationId: "invocation",
      scope: routeScope,
      registrationId: "registration",
      expectedRevision: "revision",
      handler: routeHandler,
      remainingMs: 1000,
      viewId: "view",
      viewRevision: "revision",
      nodeId: "button",
      value: { kind: "press" },
    },
    { instanceId: "instance", invocationId: "invocation", status: "completed", output: null },
  ],
];

it("routed negotiation refuses bounds below generated UUIDs beside a 64-byte control", () => {
  const original = handshake();
  for (const identifierBytes of [16, 35, 36, 64]) {
    const offer = {
      ...original,
      params: {
        ...original.params,
        protocols: [{ major: 1, minor: 1 }],
        requiredFeatures: ["host.supervision.v1", "host.effects.v1"],
        limits: { ...original.params.limits, identifierBytes },
      },
    };
    const selected = negotiatePluginHost(
      offer,
      instance,
      version,
      grants,
      new Set(["host.supervision.v1", "host.effects.v1"]),
    );
    expect(selected).toMatchObject(
      identifierBytes < 36
        ? { error: { data: { kind: "limit-exceeded" } } }
        : { result: { limits: { identifierBytes }, features: offer.params.requiredFeatures } },
    );
  }
});

it("generic route negotiates explicitly and refuses unselected methods", () => {
  const original = handshake();
  const offer = {
    ...original,
    params: {
      ...original.params,
      protocols: [{ major: 1, minor: 1 }],
      requiredFeatures: routeContext.features ?? [],
      optionalFeatures: [],
    },
  };
  expect(
    negotiatePluginHost(offer, instance, version, grants, new Set(routeContext.features)),
  ).toMatchObject({
    result: { protocol: { major: 1, minor: 1 }, features: routeContext.features },
  });
  expect(
    negotiatePluginHost(
      { ...offer, params: { ...offer.params, optionalFeatures: ["unknown.optional"] } },
      instance,
      version,
      grants,
      new Set(routeContext.features),
    ),
  ).toMatchObject({ result: { features: routeContext.features } });
  expect(
    negotiatePluginHost(
      { ...offer, params: { ...offer.params, requiredFeatures: ["unknown.required"] } },
      instance,
      version,
      grants,
      new Set(routeContext.features),
    ),
  ).toMatchObject({ error: { data: { kind: "unsupported-required-feature" } } });
  expect(
    negotiatePluginHost(
      { ...offer, params: { ...offer.params, protocols: [{ major: 1, minor: 0 }] } },
      instance,
      version,
      grants,
      new Set(routeContext.features),
    ),
  ).toMatchObject({ error: { data: { kind: "unsupported-required-feature" } } });
  expect(negotiatePluginHost(original, instance, version, grants)).toMatchObject({
    result: { protocol: { major: 1, minor: 0 }, features: ["host.supervision.v1"] },
  });
  const { contributionMode: _mode, ...withoutMode } = routeContext;
  const negotiate = {
    jsonrpc: "2.0",
    id: "p:negotiate",
    method: "host.contributions.negotiate",
    params: { instanceId: "instance", handshake: routeHandshake },
  };
  expect(decodePluginHostFrame(frame(negotiate), withoutMode)).toEqual(negotiate);
  for (const [method, params, result] of routeCases) {
    const direction = method.startsWith("host.") ? "plugin-to-host" : "host-to-plugin";
    const context = { ...routeContext, direction } as const;
    const request = {
      jsonrpc: "2.0",
      id: direction === "plugin-to-host" ? "p:1" : "h:1",
      method,
      params,
    };
    expect(decodePluginHostFrame(frame(request), context)).toEqual(request);
    for (const invalid of [
      { ...request, params: null },
      { ...request, params: { ...(params as object), unexpected: true } },
      { ...request, id: direction === "plugin-to-host" ? "h:1" : "p:1" },
    ])
      expect(() => decodePluginHostFrame(frame(invalid), context)).toThrow(
        "invalid plugin host frame",
      );
    expect(() =>
      decodePluginHostFrame(frame(request), { ...context, features: ["host.supervision.v1"] }),
    ).toThrow("invalid plugin host frame");
    expect(() =>
      decodePluginHostFrame(frame(request), { ...context, protocol: { major: 1, minor: 0 } }),
    ).toThrow("invalid plugin host frame");
    expect(
      decodePluginHostFrame(frame(request), {
        ...context,
        limits: { ...PLUGIN_HOST_BOOTSTRAP_LIMITS, frameBytes: 1024 },
      }),
    ).toEqual(request);
    expect(() =>
      decodePluginHostFrame(
        frame({ ...request, params: { ...(params as object), instanceId: "x".repeat(65536) } }),
        context,
      ),
    ).toThrow("invalid plugin host frame");
    const replyContext = {
      ...routeContext,
      direction: direction === "plugin-to-host" ? "host-to-plugin" : "plugin-to-host",
      responseMethod: method,
      responseId: request.id,
      responseParams: params,
    } as PluginHostDecodeContext;
    const reply = { jsonrpc: "2.0", id: request.id, result };
    expect(decodePluginHostFrame(frame(reply), replyContext)).toEqual(reply);
    expect(() =>
      decodePluginHostFrame(
        frame({ ...reply, result: { ...(result as object), unexpected: true } }),
        replyContext,
      ),
    ).toThrow("invalid plugin host frame");
    expect(() => decodePluginHostFrame(frame({ ...reply, result: null }), replyContext)).toThrow(
      "invalid plugin host frame",
    );
    expect(() => decodePluginHostFrame(frame(reply), { ...replyContext, features: [] })).toThrow(
      "invalid plugin host frame",
    );
    expect(() => decodePluginHostFrame(frame(reply), { ...replyContext, direction })).toThrow(
      "invalid plugin host frame",
    );
    expect(() =>
      decodePluginHostFrame(
        frame({ ...reply, result: { ...(result as object), padding: "x".repeat(65536) } }),
        replyContext,
      ),
    ).toThrow("invalid plugin host frame");
  }
  const invoke = {
    jsonrpc: "2.0",
    id: "h:1",
    method: "plugin.invoke",
    params: {
      ...occurrence,
      invocationId: "invocation",
      scope: routeScope,
      handler: routeHandler,
      remainingMs: 10,
      input: null,
    },
  };
  const context = { ...routeContext, direction: "host-to-plugin" } as const;
  expect(decodePluginHostFrame(frame(invoke), context)).toEqual(invoke);
  const { occurrenceId: _occurrenceId, ...legacyParams } = invoke.params;
  expect(() => decodePluginHostFrame(frame({ ...invoke, params: legacyParams }), context)).toThrow(
    "invalid plugin host frame",
  );
  expect(
    decodePluginHostFrame(frame({ ...invoke, params: legacyParams }), {
      direction: "host-to-plugin",
    }),
  ).toHaveProperty("method", "plugin.invoke");
});

it("effect replies correlate direction instance and action within complete frame bounds", () => {
  const params = { ...action, actionRevision: "revision", remainingMs: 10 };
  const result = {
    ...action,
    status: "completed",
    effects: "known",
    value: { status: "submitted" },
    reason: null,
  };
  const reply = { jsonrpc: "2.0", id: "p:effect", result };
  const context: PluginHostDecodeContext = {
    ...routeContext,
    direction: "host-to-plugin",
    responseMethod: "host.effect.execute",
    responseId: "p:effect",
    responseParams: params,
  };
  const encoded = frame(reply);
  expect(decodePluginHostFrame(encoded, context)).toEqual(reply);
  for (const key of ["instanceId", "occurrenceId", "actionId"])
    expect(() =>
      decodePluginHostFrame(frame({ ...reply, result: { ...result, [key]: "other" } }), context),
    ).toThrow("invalid plugin host frame");
  expect(() => decodePluginHostFrame(frame({ ...reply, id: "p:other" }), context)).toThrow(
    "invalid plugin host frame",
  );
  expect(() => decodePluginHostFrame(frame({ ...reply, id: "h:effect" }), context)).toThrow(
    "invalid plugin host frame",
  );
  const padded = { ...reply, result: { ...result, value: "x".repeat(1100) } };
  const bounded = { ...context, limits: { ...PLUGIN_HOST_BOOTSTRAP_LIMITS, frameBytes: 1024 } };
  expect(() => decodePluginHostFrame(frame(padded), bounded)).toThrow("invalid plugin host frame");
  expect(decodePluginHostFrame(encoded, bounded)).toEqual(reply);
  const contributionBound = {
    ...context,
    contributionMode: {
      ...routeMode,
      limits: { ...routeMode.limits, frameBytes: 1024 },
    },
  };
  const empty = { ...reply, result: { ...result, value: "" } };
  const exact = { ...reply, result: { ...result, value: "x".repeat(1024 - frame(empty).length) } };
  expect(frame(exact).length).toBe(1024);
  expect(decodePluginHostFrame(frame(exact), contributionBound)).toEqual(exact);
  expect(() =>
    decodePluginHostFrame(
      frame({ ...exact, result: { ...exact.result, value: `${exact.result.value}x` } }),
      contributionBound,
    ),
  ).toThrow("invalid plugin host frame");
});

it("an effect result carries a response body past the 16 KiB every other host string keeps, up to the frame", () => {
  const context: PluginHostDecodeContext = {
    ...routeContext,
    direction: "host-to-plugin",
    responseMethod: "host.effect.execute",
    responseId: "p:effect",
    responseParams: { ...action, actionRevision: "revision", remainingMs: 10 },
  };
  const reply = (value: unknown) => ({
    jsonrpc: "2.0",
    id: "p:effect",
    result: { ...action, status: "completed", effects: "known", value, reason: null },
  });
  const body = reply({ statusCode: 200, body: "x".repeat(48 * 1024) });
  expect(decodePluginHostFrame(frame(body), context)).toEqual(body);
  expect(() => decodePluginHostFrame(frame(reply("x".repeat(65536))), context)).toThrow(
    "invalid plugin host frame",
  );
});

it("a nested tool call names a tool and carries its arguments as bounded text", () => {
  const admit = (effect: unknown) =>
    frame({
      jsonrpc: "2.0",
      id: "p:effect",
      method: "host.effect.admit",
      params: { ...occurrence, remainingMs: 10, effect },
    });
  for (const effect of [
    { kind: "tool.nested", name: "", argumentsJson: "{}" },
    { kind: "tool.nested", name: "x".repeat(129), argumentsJson: "{}" },
    { kind: "tool.nested", name: "read", argumentsJson: "x".repeat(32769) },
    { kind: "tool.nested", name: "read", argumentsJson: {} },
    { kind: "tool.nested", name: "read" },
    { kind: "tool.catalog", filter: "x" },
    { kind: "session.read", limit: 33 },
    { kind: "session.read", maxChars: 12001 },
    { kind: "session.read", sessionId: "" },
    { kind: "session.read", profileId: "other" },
  ])
    expect(() => decodePluginHostFrame(admit(effect), routeContext)).toThrow(
      "invalid plugin host frame",
    );
  expect(() =>
    decodePluginHostFrame(
      admit({ kind: "tool.nested", name: "read", argumentsJson: "x".repeat(32768) }),
      routeContext,
    ),
  ).not.toThrow();
  for (const effect of [
    { kind: "session.read" },
    { kind: "session.read", limit: 32 },
    { kind: "session.read", sessionId: "s", maxChars: 12000 },
  ])
    expect(() => decodePluginHostFrame(admit(effect), routeContext)).not.toThrow();
});

it("generic effects and event closure reject nested shape and identity substitutions", () => {
  const context = routeContext;
  for (const effect of [
    { kind: "state.read", key: "key" },
    { kind: "state.compare-exchange", key: "key", expectedRevision: null, value: false },
    { kind: "desktop.submit", title: "Title", body: "Body" },
    { kind: "job.register", jobId: "t1", title: "npm test", stoppable: true },
    { kind: "workspace.open", path: "src/a.ts", line: 12 },
    { kind: "url.open", url: "https://vercel.com/team/app" },
    {
      kind: "dialog.ask",
      dialog: "select",
      title: "Stage?",
      options: [{ label: "a" }, { label: "b", description: "x" }],
    },
    {
      kind: "dialog.ask",
      dialog: "confirm",
      title: "Sure?",
      confirmLabel: "Go",
      timeoutSeconds: 600,
    },
    { kind: "dialog.ask", dialog: "input", title: "Name", message: "Shown later" },
    {
      kind: "workspace.write",
      path: "AGENTS.md",
      expectedDigest: "a".repeat(64),
      oldText: "old",
      newText: "new",
    },
    { kind: "workspace.write", path: "AGENTS.md", expectedDigest: null, newText: "# Notes\n" },
    { kind: "secret.read", secretId: "password", name: "warehouse" },
    { kind: "tool.catalog" },
    { kind: "tool.nested", name: "read", argumentsJson: '{"path":"a.txt"}' },
    {
      kind: "network.request",
      destinationId: "destination",
      destinationRevision: "revision",
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "body",
    },
    {
      kind: "network.request",
      destinationId: "destination",
      destinationRevision: "revision",
      method: "DELETE",
      url: "https://api.example.test/items/1",
      headers: {},
      body: "",
      responseHeaders: true,
    },
    {
      kind: "presentation.publish",
      registrationId: "registration",
      expectedRevision: "revision",
      delivery: {
        kind: "panel",
        view: {
          target: {
            identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
            operationId: "o",
          },
          execution: { profileId: "p", runId: "run", generation: "g", configRevision: "c" },
          scope: {
            pluginId: "package",
            pluginGeneration: "g",
            viewId: "view",
            viewRevision: "revision",
          },
          requiredInteractions: ["text"],
          fallback: { kind: "text", text: "Status" },
          root: { kind: "text", nodeId: "text", text: "Status" },
        },
      },
    },
  ]) {
    const request = {
      jsonrpc: "2.0",
      id: "p:effect",
      method: "host.effect.admit",
      params: { ...occurrence, remainingMs: 10, effect },
    };
    expect(decodePluginHostFrame(frame(request), context)).toEqual(request);
    expect(() =>
      decodePluginHostFrame(
        frame({
          ...request,
          params: { ...request.params, effect: { ...effect, permission: true } },
        }),
        context,
      ),
    ).toThrow("invalid plugin host frame");
  }
  const unwanted = {
    jsonrpc: "2.0",
    id: "p:effect",
    method: "host.effect.admit",
    params: {
      ...occurrence,
      remainingMs: 10,
      effect: {
        kind: "network.request",
        destinationId: "destination",
        destinationRevision: "revision",
        method: "PUT",
        headers: {},
        body: "",
        responseHeaders: false,
      },
    },
  };
  expect(() => decodePluginHostFrame(frame(unwanted), context)).toThrow(
    "invalid plugin host frame",
  );
  const closed = {
    jsonrpc: "2.0",
    method: "host.events.closed",
    params: {
      instanceId: "instance",
      subscriptionId: "subscription",
      streamId: "stream",
      lastSequence: "12",
      reason: "overflow",
    },
  };
  const outbound = { ...context, direction: "host-to-plugin" } as const;
  expect(decodePluginHostFrame(frame(closed), outbound)).toEqual(closed);
  expect(() => decodePluginHostFrame(frame(closed), context)).toThrow("invalid plugin host frame");
  expect(() => decodePluginHostFrame(frame(closed), { ...outbound, features: [] })).toThrow(
    "invalid plugin host frame",
  );
  for (const params of [
    null,
    { ...closed.params, extra: 1 },
    { ...closed.params, lastSequence: "01" },
    { ...closed.params, lastSequence: "1".repeat(129) },
    { ...closed.params, streamId: "x".repeat(65536) },
  ])
    expect(() => decodePluginHostFrame(frame({ ...closed, params }), outbound)).toThrow(
      "invalid plugin host frame",
    );
});

it("negotiates only locally implemented host capabilities", () => {
  const original = handshake();
  const offer = {
    ...original,
    params: {
      ...original.params,
      protocols: [{ major: 1, minor: 1 }],
      optionalFeatures: ["host.effects.v1", "host.observation.v1", "host.contributions.v1"],
    },
  };
  expect(negotiatePluginHost(offer, instance, version, grants)).toMatchObject({
    result: { features: ["host.supervision.v1"] },
  });
  const supported = new Set<PluginHostFeature>(["host.supervision.v1", "host.effects.v1"]);
  expect(negotiatePluginHost(offer, instance, version, grants, supported)).toMatchObject({
    result: { features: ["host.supervision.v1", "host.effects.v1"] },
  });
  expect(
    negotiatePluginHost(
      {
        ...offer,
        params: {
          ...offer.params,
          requiredFeatures: ["host.supervision.v1", "host.observation.v1"],
          optionalFeatures: [],
        },
      },
      instance,
      version,
      grants,
      supported,
    ),
  ).toMatchObject({
    error: { data: { kind: "unsupported-required-feature" } },
  });
});

it("host 1.0 accepts an offer that lists the base feature as both required and optional", () => {
  const request = handshake();
  expect(
    negotiatePluginHost(
      {
        ...request,
        params: { ...request.params, optionalFeatures: ["host.supervision.v1"] },
      },
      instance,
      version,
      grants,
    ),
  ).toMatchObject({
    result: { protocol: { major: 1, minor: 0 }, features: ["host.supervision.v1"] },
  });
});

it("bounds observation identifiers by the selected limit", () => {
  const entry = routeCases.find(([method]) => method === "plugin.observe");
  if (!entry) throw new Error("missing observation fixture");
  const params = entry[1] as Record<string, unknown> & { event: Record<string, unknown> };
  const context = {
    ...routeContext,
    direction: "host-to-plugin" as const,
    limits: { ...PLUGIN_HOST_BOOTSTRAP_LIMITS, identifierBytes: 16 },
  };
  const request = { jsonrpc: "2.0", id: "h:1", method: "plugin.observe", params };
  expect(decodePluginHostFrame(frame(request), context)).toEqual(request);
  for (const key of ["eventId", "relatedId"]) {
    expect(() =>
      decodePluginHostFrame(
        frame({
          ...request,
          params: { ...params, event: { ...params.event, [key]: "x".repeat(17) } },
        }),
        context,
      ),
    ).toThrow("invalid plugin host frame");
  }
});

it("portable contribution negotiation accepts declared interactions and rejects unknown controls", () => {
  const mode: ContributionMode = {
    protocol: { major: 1, minor: 1 },
    features: ["contribution.registry.v1", "contribution.portable.v1"],
    interactions: ["group", "text", "input", "button"],
    limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
  };
  const context: PluginHostDecodeContext = {
    direction: "plugin-to-host",
    protocol: { major: 1, minor: 1 },
    features: ["host.supervision.v1", "host.contributions.v1"],
    contributionMode: mode,
  };
  const request = (required: unknown[], optional: unknown[]) => ({
    jsonrpc: "2.0",
    id: "p:portable",
    method: "host.contributions.negotiate",
    params: {
      instanceId: instance.instanceId,
      handshake: {
        protocols: [mode.protocol],
        requiredFeatures: mode.features,
        optionalFeatures: [],
        requiredInteractions: required,
        optionalInteractions: optional,
        limits: mode.limits,
      },
    },
  });
  for (const interactions of [[], mode.interactions]) {
    const permitted = request([...interactions], []);
    expect(decodePluginHostFrame(frame(permitted), context)).toEqual(permitted);
  }
  expect(
    decodePluginHostFrame(frame(request(["group", "text"], ["input", "button"])), context),
  ).toMatchObject({ method: "host.contributions.negotiate" });
  for (const [required, optional] of [
    [["unknown"], []],
    [["button", "button"], []],
    [["text"], ["text"]],
    [[], [null]],
  ] satisfies [unknown[], unknown[]][])
    expect(() => decodePluginHostFrame(frame(request(required, optional)), context)).toThrow(
      "invalid plugin host frame",
    );
  const response = {
    jsonrpc: "2.0",
    id: "p:portable",
    result: {
      instanceId: instance.instanceId,
      negotiation: { status: "selected", mode },
    },
  };
  expect(
    decodePluginHostFrame(frame(response), {
      ...context,
      direction: "host-to-plugin",
      responseMethod: "host.contributions.negotiate",
    }),
  ).toEqual(response);
});

it("job reports and stops are notifications that refuse unknown fields, bad statuses and the wrong direction", () => {
  const update = {
    jsonrpc: "2.0",
    method: "plugin.job.update",
    params: { instanceId: "instance", jobId: "t1", status: "exited", exitCode: 0, append: "ok\n" },
  } as const;
  expect(decodePluginHostFrame(frame(update), inbound)).toEqual(update);
  for (const params of [
    { ...update.params, status: "done" },
    { ...update.params, exitCode: 1.5 },
    { ...update.params, extra: true },
    { instanceId: "instance" },
  ])
    expect(() => decodePluginHostFrame(frame({ ...update, params }), inbound)).toThrow(
      "invalid plugin host frame",
    );
  const stop = {
    jsonrpc: "2.0",
    method: "plugin.job.stop",
    params: { instanceId: "instance", jobId: "t1" },
  } as const;
  const outbound = { ...inbound, direction: "host-to-plugin" } as const;
  expect(decodePluginHostFrame(frame(stop), outbound)).toEqual(stop);
  expect(() => decodePluginHostFrame(frame(stop), inbound)).toThrow("invalid plugin host frame");
  expect(() => decodePluginHostFrame(frame(update), outbound)).toThrow("invalid plugin host frame");
});

const badInbound = (params: object) => ({
  jsonrpc: "2.0",
  method: "plugin.channel.inbound",
  params,
});

it("channel traffic is notifications with a fixed direction, bounded text and no extra fields", () => {
  const outbound = { ...inbound, direction: "host-to-plugin" } as const;
  const base = { instanceId: "instance", channelId: "slack" };
  const toHost = [
    { method: "plugin.channel.connect", params: { ...base, url: "wss://wss.example/link" } },
    { method: "plugin.channel.send", params: { ...base, data: "{}" } },
    { method: "plugin.channel.close", params: base },
    {
      method: "plugin.channel.inbound",
      params: { ...base, sender: "U1", conversation: "D1", text: "hello" },
    },
    {
      method: "plugin.channel.answer",
      params: {
        ...base,
        sender: "U1",
        conversation: "D1",
        approvalId: "a1",
        nonce: "n1",
        decision: "approve",
      },
    },
  ] as const;
  const toPlugin = [
    { method: "plugin.channel.event", params: { ...base, kind: "message", data: "{}" } },
    {
      method: "plugin.channel.reply",
      params: { ...base, conversation: "D1", text: "done", occurrenceId: "o1", remainingMs: 1000 },
    },
    { method: "plugin.channel.wake", params: { ...base, occurrenceId: "o1", remainingMs: 1000 } },
    {
      method: "plugin.channel.approval",
      params: {
        ...base,
        conversation: "D1",
        approvalId: "a1",
        nonce: "n1",
        summary: "Run tests",
        expiresAt: 1,
        occurrenceId: "o1",
        remainingMs: 1000,
      },
    },
  ] as const;
  for (const [list, right, wrong] of [
    [toHost, inbound, outbound],
    [toPlugin, outbound, inbound],
  ] as const) {
    expect(list.length).toBeGreaterThan(0);
    for (const note of list) {
      const full = { jsonrpc: "2.0", ...note } as const;
      expect(decodePluginHostFrame(frame(full), right)).toEqual(full);
      expect(() => decodePluginHostFrame(frame(full), wrong)).toThrow("invalid plugin host frame");
      expect(() =>
        decodePluginHostFrame(frame({ ...full, params: { ...note.params, extra: 1 } }), right),
      ).toThrow("invalid plugin host frame");
    }
  }
  expect(() =>
    decodePluginHostFrame(
      frame(badInbound({ ...base, sender: "U1", conversation: "D1", text: "x".repeat(8193) })),
      inbound,
    ),
  ).toThrow("invalid plugin host frame");
  expect(() =>
    decodePluginHostFrame(
      frame(badInbound({ ...base, sender: "U1", conversation: "D1", text: "" })),
      inbound,
    ),
  ).toThrow("invalid plugin host frame");
});

it("workspace.write refuses a malformed digest and an empty oldText", () => {
  const request = (effect: object) => ({
    jsonrpc: "2.0",
    id: "p:effect",
    method: "host.effect.admit",
    params: { ...occurrence, remainingMs: 10, effect },
  });
  for (const effect of [
    { kind: "workspace.write", path: "a", expectedDigest: "ABC", newText: "" },
    { kind: "workspace.write", path: "a", expectedDigest: null, oldText: "", newText: "" },
    { kind: "workspace.write", path: "a", newText: "" },
    { kind: "dialog.ask", dialog: "select", title: "Stage?" },
    {
      kind: "dialog.ask",
      dialog: "select",
      title: "Stage?",
      options: [{ label: "a" }, { label: "a" }],
    },
    { kind: "dialog.ask", dialog: "input", title: "Name", options: [{ label: "a" }] },
    {
      kind: "dialog.ask",
      dialog: "confirm",
      title: "Sure?",
      confirmLabel: "Same",
      declineLabel: "Same",
    },
    { kind: "dialog.ask", dialog: "confirm", title: "Sure?", timeoutSeconds: 601 },
    { kind: "dialog.ask", dialog: "confirm", title: "" },
    // One character more than a question card holds, with the line break between the two.
    { kind: "dialog.ask", dialog: "input", title: "t".repeat(256), message: "m".repeat(768) },
    { kind: "url.open", url: "" },
    { kind: "url.open", url: "https://example.com/", extra: true },
    { kind: "url.open" },
    { kind: "url.open", url: `https://example.com/${"a".repeat(2048)}` },
    { kind: "job.register", jobId: "t1", title: "", stoppable: false },
  ])
    expect(() => decodePluginHostFrame(frame(request(effect)), routeContext)).toThrow(
      "invalid plugin host frame",
    );
});

const hold = (method: string, params: unknown) => ({ jsonrpc: "2.0", id: "p:1", method, params });

it("keepAlive holds need only the base feature and refuse malformed or oversized parameters", () => {
  const context: PluginHostDecodeContext = {
    direction: "plugin-to-host",
    protocol: { major: 1, minor: 1 },
    features: ["host.supervision.v1"],
  };
  for (const request of [
    hold("host.keepAlive", { instanceId: "instance", reason: "relay listening" }),
    hold("host.keepAlive.release", { instanceId: "instance", holdId: "hold" }),
  ])
    expect(decodePluginHostFrame(frame(request), context)).toEqual(request);
  for (const params of [
    { instanceId: "instance" },
    { instanceId: "instance", reason: "" },
    { instanceId: "instance", reason: 7 },
    { instanceId: "instance", reason: "x".repeat(129) },
    { instanceId: "instance", reason: "ok", extra: true },
  ])
    expect(() => decodePluginHostFrame(frame(hold("host.keepAlive", params)), context)).toThrow(
      "invalid plugin host frame",
    );
  for (const params of [
    { instanceId: "instance" },
    { instanceId: "instance", holdId: 7 },
    { instanceId: "instance", holdId: "" },
  ])
    expect(() =>
      decodePluginHostFrame(frame(hold("host.keepAlive.release", params)), context),
    ).toThrow("invalid plugin host frame");
  const reply = { jsonrpc: "2.0", id: "p:1", result: { instanceId: "instance", holdId: "hold" } };
  expect(
    decodePluginHostFrame(frame(reply), {
      ...context,
      direction: "host-to-plugin",
      responseMethod: "host.keepAlive",
      responseId: "p:1",
    }),
  ).toEqual(reply);
});
