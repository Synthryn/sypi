import { expect, it } from "vitest";
import {
  decodePluginHostFrame,
  encodePluginHostFrame,
  isPluginHostHandler,
  isPluginHostPackage,
  isPluginHostScope,
  negotiatePluginHost,
  PLUGIN_HOST_BOOTSTRAP_LIMITS,
  PluginHostFramer,
  type PluginHostInstance,
  type PluginHostRequest,
} from "./plugin-host-contract.ts";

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
  const output = {
    ...success,
    result: { ...success.result, output: { value: "a".repeat(16385) } },
  };
  expect(() => decodePluginHostFrame(frame(output), context)).toThrow("invalid plugin host frame");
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
