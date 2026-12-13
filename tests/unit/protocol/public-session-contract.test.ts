import { expect, it } from "vitest";
import {
  encodePublicNotification,
  encodePublicRequest,
  encodePublicResult,
  negotiatePublicHandshake,
  parsePublicNotification,
  parsePublicRequest,
  parsePublicInbound,
  parsePublicResult,
  type PublicDecodeContext,
} from "../../../packages/protocol/src/public-session-contract.ts";
import {
  matchPublicAction,
  validatePublicBindings,
} from "../../../packages/protocol/src/public-session-bindings.ts";
import {
  getPublicClientNodeInteractions,
  isPublicClientNode,
} from "../../../packages/protocol/src/public-session-nodes.ts";
import {
  PublicReplayCursor,
  pagePublicReplay,
} from "../../../packages/protocol/src/public-session-replay.ts";
import {
  type PublicParams,
  type PublicSnapshot,
  type PublicView,
  type PublicViewBinding,
} from "../../../packages/protocol/src/public-session-methods.ts";
import { type ContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";
import { encodePluginHostFrame } from "../../../packages/protocol/src/plugin-host-codec.ts";

const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
const execution = {
  profileId: "profile",
  runId: "run",
  generation: "generation",
  configRevision: "configuration",
};
const target = { identity, operationId: "operation" };
const scope = {
  pluginId: "plugin",
  pluginGeneration: "plugin-generation",
  viewId: "view",
  viewRevision: "revision",
};
const view: PublicView = {
  target,
  scope,
  execution,
  requiredInteractions: ["button"],
  fallback: { kind: "text", text: "Historical action" },
  root: { kind: "button", nodeId: "button", label: "Continue" },
};
const binding: PublicViewBinding = {
  target,
  scope,
  execution,
  actions: [
    { nodeId: "button", handle: { actionId: "occurrence", actionNonce: "attachment-nonce" } },
  ],
};
const initial: PublicSnapshot = {
  identity,
  cursor: "9007199254740993",
  registryRevision: "registry",
  operations: [],
  waitingApprovals: [],
  views: [view],
  registry: [],
  runtime: "active",
};
const action: PublicParams<"client.view.action"> = {
  attachmentId: "attachment",
  target,
  execution,
  scope,
  nodeId: "button",
  actionId: "occurrence",
  actionNonce: "attachment-nonce",
  value: { kind: "press" },
};
const handshake: PublicParams<"client.handshake"> = {
  protocols: [{ major: 1, minor: 0 }],
  applicationVersion: { major: 0, minor: 1, patch: 0 },
  peer: { kind: "client", declaredId: "client" },
  requiredFeatures: ["core.session.v1"],
  optionalFeatures: ["unknown-optional"],
  requiredInteractions: ["button"],
  optionalInteractions: [],
  limits: { frameBytes: 65_536, nesting: 16, identifierBytes: 256, collectionEntries: 128 },
};
function line(value: unknown): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(value)}\n`);
}

it("public client contract preserves large sequences and rejects mismatched action bindings", () => {
  const frame = encodePublicResult("client.session.open", "request", {
    identity,
    attachmentId: "attachment",
    snapshot: initial,
    viewBindings: [binding],
  });
  const opened = parsePublicResult("client.session.open", frame, "request");
  expect(opened.snapshot.cursor).toBe("9007199254740993");
  const replay = new PublicReplayCursor(opened.snapshot);
  const notification = {
    jsonrpc: "2.0",
    method: "runtime.session.event",
    params: {
      subscriptionId: "subscription",
      frame: {
        kind: "event",
        version: { major: 1, minor: 0 },
        identity,
        cursor: "9007199254740994",
        event: { kind: "view.changed", view },
      },
    },
  } as const;
  const decoded = parsePublicNotification(encodePublicNotification(notification));
  if (decoded.method !== "runtime.session.event") throw new Error("expected event");
  expect(replay.apply(decoded.params.frame)).toBe("applied");
  expect(replay.cursor).toBe("9007199254740994");
  expect(replay.apply(decoded.params.frame)).toBe("duplicate");
  expect(() => matchPublicAction(action, "attachment", view, binding)).not.toThrow();
  expect(() =>
    matchPublicAction(
      { ...action, execution: { ...execution, runId: "another-run" } },
      "attachment",
      view,
      binding,
    ),
  ).toThrow("stale-target");
  expect(() => matchPublicAction(action, "another-attachment", view, binding)).toThrow(
    "stale-target",
  );
  expect(() =>
    validatePublicBindings(initial, [
      { ...binding, execution: { ...execution, runId: "another-run" } },
    ]),
  ).toThrow("stale-target");
  expect(() =>
    matchPublicAction(action, "attachment", view, {
      ...binding,
      actions: [{ nodeId: "button", handle: null }],
    }),
  ).toThrow("nonce-mismatch");
  expect(() => replay.apply({ ...decoded.params.frame, cursor: "9007199254740996" })).toThrow(
    "repair-required",
  );
});

it("public negotiation rejects unsupported versions without silently selecting a fallback", () => {
  expect(negotiatePublicHandshake(handshake)).toMatchObject({
    protocol: { major: 1, minor: 0 },
    features: ["core.session.v1"],
  });
  expect(() =>
    negotiatePublicHandshake({ ...handshake, protocols: [{ major: 2, minor: 0 }] }),
  ).toThrow("unsupported-version");
  expect(() =>
    negotiatePublicHandshake({ ...handshake, requiredFeatures: ["unknown-required"] }),
  ).toThrow("unsupported-required-feature");
  expect(() =>
    encodePublicRequest("client.handshake", "request", {
      ...handshake,
      protocols: [
        { major: 1, minor: 0 },
        { major: 1, minor: 0 },
      ],
    }),
  ).toThrow("invalid public session contract");
});

it("public frames reject duplicate decoded keys, malformed UTF8 and negotiated overflow", () => {
  const valid = encodePublicRequest("client.session.detach", "request", {
    attachmentId: "attachment",
  });
  expect(parsePublicRequest(valid).method).toBe("client.session.detach");
  expect(
    parsePublicRequest(
      encodePublicRequest("client.session.detach", "request", { attachmentId: "paired-😀" }),
    ).params,
  ).toEqual({ attachmentId: "paired-😀" });
  expect(() =>
    encodePublicRequest("client.session.detach", "request", { attachmentId: "unpaired-\ud800" }),
  ).toThrow("invalid public session contract");
  expect(() =>
    parsePublicRequest(
      new TextEncoder().encode(
        '{"jsonrpc":"2.0","id":"first","\\u0069d":"second","method":"client.session.detach","params":{"attachmentId":"attachment"}}\n',
      ),
    ),
  ).toThrow(
    expect.objectContaining({ code: -32700, id: null, message: "invalid public wire request" }),
  );
  expect(() => parsePublicRequest(new Uint8Array([0xc3, 0x28, 0x0a]))).toThrow(
    expect.objectContaining({ code: -32700, id: null, message: "invalid public wire request" }),
  );
  const oversized = line({
    jsonrpc: "2.0",
    id: "request",
    method: "client.session.submit",
    params: {
      attachmentId: "attachment",
      submissionId: "submission",
      profileId: "profile",
      expectedConfigRevision: "configuration",
      message: { kind: "text", text: "é".repeat(600) },
    },
  });
  expect(parsePublicRequest(oversized).method).toBe("client.session.submit");
  expect(() => parsePublicRequest(oversized, { ...handshake.limits, frameBytes: 1024 })).toThrow(
    "limit-exceeded",
  );
  expect(() => parsePublicRequest(valid, { ...handshake.limits, identifierBytes: 4 })).toThrow(
    "limit-exceeded",
  );
});

it("public request diagnostics preserve trustworthy correlation and never reply to notifications", () => {
  expect(
    parsePublicInbound(line({ jsonrpc: "2.0", method: "unknown.notification", params: null })),
  ).toBeNull();
  expect(() =>
    parsePublicRequest(
      line({ jsonrpc: "2.0", id: "request", method: "unknown.method", params: {} }),
    ),
  ).toThrow(expect.objectContaining({ code: -32601, id: "request" }));
  expect(() =>
    parsePublicRequest(
      line({
        jsonrpc: "2.0",
        id: "request",
        method: "client.session.detach",
        params: { attachmentId: null },
      }),
    ),
  ).toThrow(expect.objectContaining({ code: -32602, id: "request" }));
  expect(() =>
    parsePublicRequest(
      line({ jsonrpc: "2.0", id: null, method: "client.session.detach", params: {} }),
    ),
  ).toThrow(expect.objectContaining({ code: -32600, id: null }));
});

it("canonical history rejects local handles and unsafe or noncanonical cursors", () => {
  const canonical = {
    jsonrpc: "2.0",
    id: "request",
    result: { attachmentId: "attachment", snapshot: initial, viewBindings: [binding] },
  };
  expect(
    parsePublicResult("client.session.snapshot", line(canonical), "request").viewBindings,
  ).toEqual([binding]);
  for (const [cursor, message] of [
    [9007199254740992, "invalid control frame"],
    ["09007199254740993", "invalid public session contract"],
    [null, "invalid public session contract"],
  ] as const) {
    expect(() =>
      parsePublicResult(
        "client.session.snapshot",
        line({ ...canonical, result: { ...canonical.result, snapshot: { ...initial, cursor } } }),
        "request",
      ),
    ).toThrow(message);
  }
  expect(() =>
    parsePublicResult(
      "client.session.snapshot",
      line({
        ...canonical,
        result: {
          ...canonical.result,
          snapshot: { ...initial, views: [{ ...view, actions: binding.actions }] },
        },
      }),
      "request",
    ),
  ).toThrow("invalid public session contract");
  expect(() =>
    parsePublicRequest(
      line({
        jsonrpc: "2.0",
        id: "request",
        method: "client.session.detach",
        params: { attachmentId: null },
      }),
    ),
  ).toThrow(
    expect.objectContaining({
      code: -32602,
      id: "request",
      message: "invalid public wire request",
    }),
  );
});

it("shared public view validation rejects invalid controls and preserves their interaction vocabulary", () => {
  const root = {
    kind: "group",
    nodeId: "group",
    label: "Settings",
    children: [
      view.root,
      { kind: "input", nodeId: "input", label: "Name", value: "é", maxBytes: 2 },
    ],
  };
  expect(getPublicClientNodeInteractions(root)).toEqual(["group", "button", "input"]);
  expect(isPublicClientNode({ ...root, children: [view.root, view.root] })).toBe(false);
  expect(
    isPublicClientNode({ kind: "input", nodeId: "input", label: "Name", value: "é", maxBytes: 1 }),
  ).toBe(false);
  const field = { kind: "input", nodeId: "area", label: "Notes", value: "a\nb", maxBytes: 8 };
  expect(isPublicClientNode(field)).toBe(true);
  expect(isPublicClientNode({ ...field, multiline: true, rows: 4 })).toBe(true);
  expect(isPublicClientNode({ ...field, live: true })).toBe(true);
  for (const bad of [
    { ...field, multiline: true },
    { ...field, rows: 4 },
    { ...field, multiline: false, rows: 4 },
    { ...field, multiline: true, rows: 1 },
    { ...field, multiline: true, rows: 17 },
    { ...field, multiline: true, rows: 2.5 },
    { ...field, multiline: true, rows: 4, maxBytes: 2 },
    { ...field, live: false },
    { ...field, live: true, multiline: true, rows: 4 },
  ])
    expect(isPublicClientNode(bad)).toBe(false);
  const pressable = { kind: "button", nodeId: "go", label: "Go" };
  expect(isPublicClientNode({ ...pressable, icon: "send" })).toBe(true);
  for (const bad of [
    { ...pressable, icon: "" },
    { ...pressable, icon: "Not An Id" },
  ])
    expect(isPublicClientNode(bad)).toBe(false);
  expect(isPublicClientNode({ ...pressable, selected: true })).toBe(true);
  expect(isPublicClientNode({ ...pressable, icon: "send", selected: false })).toBe(true);
  expect(isPublicClientNode({ ...pressable, selected: "yes" })).toBe(false);
  const pick = { kind: "choice", nodeId: "c", label: "Pick", selectedId: null };
  expect(isPublicClientNode({ ...pick, options: [{ id: "a", label: "A", icon: "tool" }] })).toBe(
    true,
  );
  expect(isPublicClientNode({ ...pick, options: [{ id: "a", label: "A", icon: 3 }] })).toBe(false);
  expect(
    isPublicClientNode({
      kind: "choice",
      nodeId: "choice",
      label: "Pick",
      options: [{ id: "one", label: "One" }],
      selectedId: "missing",
    }),
  ).toBe(false);
  expect(isPublicClientNode({ ...view.root, actionNonce: "not-canonical" })).toBe(false);
  const cyclic: { kind: string; nodeId: string; label: string; children: unknown[] } = {
    kind: "group",
    nodeId: "cycle",
    label: "Cycle",
    children: [],
  };
  cyclic.children.push(cyclic);
  expect(getPublicClientNodeInteractions(cyclic)).toBeNull();
});

it("public replay pages fit whole encoded events or request repair instead of empty continuation", () => {
  const request = { attachmentId: "attachment", identity, afterCursor: initial.cursor, limit: 1 };
  const first = {
    kind: "event",
    version: { major: 1, minor: 0 },
    identity,
    cursor: "9007199254740994",
    event: { kind: "runtime.quiescence", state: "active" },
  } as const;
  const second = { ...first, cursor: "9007199254740995" };
  expect(pagePublicReplay("request", request, [first, second], handshake.limits)).toMatchObject({
    kind: "events",
    cursor: first.cursor,
    more: true,
    events: [first],
  });
  const oversized = {
    ...first,
    event: {
      kind: "view.changed",
      view: { ...view, fallback: { kind: "text", text: "x".repeat(2000) } },
    },
  } as const;
  expect(
    pagePublicReplay("request", request, [oversized], { ...handshake.limits, frameBytes: 1024 }),
  ).toMatchObject({ kind: "repair-required", reason: "item-too-large" });
  expect(pagePublicReplay("request", request, [second], handshake.limits)).toMatchObject({
    kind: "repair-required",
    reason: "gap",
  });
});

it("installed snapshot coverage survives later events without hiding live conflicts", () => {
  const replay = new PublicReplayCursor({ ...initial, cursor: "100" });
  const event = {
    kind: "event",
    version: { major: 1, minor: 0 },
    identity,
    cursor: "101",
    event: { kind: "runtime.quiescence", state: "active" },
  } as const;
  expect(replay.apply(event)).toBe("applied");
  expect(replay.apply({ ...event, cursor: "100" })).toBe("covered-by-snapshot");
  expect(replay.apply({ ...event, cursor: "99" })).toBe("covered-by-snapshot");
  expect(() =>
    replay.apply({ ...event, event: { kind: "runtime.quiescence", state: "quiescent" } }),
  ).toThrow("repair-required");
  expect(replay.cursor).toBe("101");
  expect(replay.apply(event)).toBe("duplicate");
});

it("replay reserves the terminal boolean byte at an exact two-event frame boundary", () => {
  const first = {
    kind: "event",
    version: { major: 1, minor: 0 },
    identity,
    cursor: "9007199254740994",
    event: { kind: "runtime.quiescence", state: "active" },
  } as const;
  const secondSeed = {
    ...first,
    cursor: "9007199254740995",
    event: { kind: "view.changed", view: { ...view, fallback: { kind: "text", text: "" } } },
  } as const;
  const seedReply = {
    jsonrpc: "2.0",
    id: "request",
    result: {
      kind: "events",
      identity,
      events: [first, secondSeed],
      cursor: secondSeed.cursor,
      more: true,
    },
  };
  const padding = 2048 - line(seedReply).byteLength;
  expect(padding).toBeGreaterThan(0);
  const second = {
    ...secondSeed,
    event: {
      ...secondSeed.event,
      view: { ...secondSeed.event.view, fallback: { kind: "text", text: "x".repeat(padding) } },
    },
  } as const;
  expect(
    line({ ...seedReply, result: { ...seedReply.result, events: [first, second] } }).byteLength,
  ).toBe(2048);
  expect(
    line({ ...seedReply, result: { ...seedReply.result, events: [first, second], more: false } })
      .byteLength,
  ).toBe(2049);
  const selected = { ...handshake.limits, frameBytes: 2048 };
  const request = { attachmentId: "attachment", identity, afterCursor: initial.cursor, limit: 128 };
  const page = pagePublicReplay("request", request, [first, second], selected);
  expect(page).toMatchObject({ kind: "events", events: [first], cursor: first.cursor, more: true });
  expect(
    encodePublicResult("client.session.replay", "request", page, selected).byteLength,
  ).toBeLessThanOrEqual(2048);
  const continuation = pagePublicReplay(
    "request",
    { ...request, afterCursor: first.cursor },
    [first, second],
    selected,
  );
  expect(continuation).toMatchObject({
    kind: "events",
    events: [second],
    cursor: second.cursor,
    more: false,
  });
  expect(
    encodePublicResult("client.session.replay", "request", continuation, selected).byteLength,
  ).toBeLessThanOrEqual(2048);
});

it("one-byte identifiers allow interaction enums but still reject overlong actual identifiers", () => {
  const params: PublicParams<"plugin.contribution.describe"> = {
    expectedRegistryRevision: "r",
    packageVersion: { major: 1, minor: 0, patch: 0 },
    contributions: [
      {
        kind: "declarative-view",
        viewId: "v",
        requiredInteractions: ["text"],
        fallback: { kind: "text", text: "Fallback text" },
        root: { kind: "text", nodeId: "n", text: "Display text" },
      },
    ],
  };
  const selected = { ...handshake.limits, identifierBytes: 1 };
  expect(
    parsePublicRequest(
      encodePublicRequest("plugin.contribution.describe", "q", params, selected),
      selected,
    ).params,
  ).toEqual(params);
  expect(() =>
    encodePublicRequest(
      "plugin.contribution.describe",
      "q",
      { ...params, expectedRegistryRevision: "rr" },
      selected,
    ),
  ).toThrow("limit-exceeded");
  const negotiation = {
    ...handshake,
    peer: { kind: "client", declaredId: "c" },
    requiredFeatures: [],
    optionalFeatures: [],
    requiredInteractions: ["button"],
    optionalInteractions: ["text"],
  } as const;
  expect(
    parsePublicRequest(
      encodePublicRequest("client.handshake", "q", negotiation, selected),
      selected,
    ).method,
  ).toBe("client.handshake");
});

it("present null params retain a trustworthy request ID while null IDs do not", () => {
  const request = { jsonrpc: "2.0", id: "request", method: "client.session.detach", params: null };
  expect(() => parsePublicRequest(line(request))).toThrow(
    expect.objectContaining({ code: -32602, id: "request" }),
  );
  expect(parsePublicRequest(line({ ...request, params: { attachmentId: "attachment" } })).id).toBe(
    "request",
  );
  expect(() => parsePublicRequest(line({ ...request, id: null }))).toThrow(
    expect.objectContaining({ code: -32600, id: null }),
  );
});

it("canonical view and approval targets must match enclosing history before cursor advancement", () => {
  const otherIdentity = { ...identity, historyId: "other-history" };
  const pending = {
    approvalId: "approval",
    target,
    execution,
    nonce: "nonce",
    actionRevision: "action-revision",
    action: {
      kind: "file-replace",
      workspaceId: "workspace",
      relativePath: "file.txt",
      expectedContentRevision: "content-revision",
      replacementText: "Replacement",
    },
  } as const;
  const snapshotReply = {
    attachmentId: "attachment",
    snapshot: { ...initial, waitingApprovals: [pending] },
    viewBindings: [binding],
  };
  expect(() =>
    encodePublicResult("client.session.snapshot", "request", snapshotReply),
  ).not.toThrow();
  expect(() =>
    encodePublicResult("client.session.snapshot", "request", {
      ...snapshotReply,
      snapshot: {
        ...snapshotReply.snapshot,
        waitingApprovals: [{ ...pending, target: { ...target, identity: otherIdentity } }],
      },
    }),
  ).toThrow("stale-identity");
  const changes = [
    { kind: "view.changed", view },
    { kind: "approval.waiting", approval: pending },
    { kind: "approval.resolved", approvalId: "approval", target, decision: "approve" },
  ] as const;
  for (const event of changes) {
    const envelope = {
      kind: "event",
      version: { major: 1, minor: 0 },
      identity,
      cursor: "9007199254740994",
      event,
    } as const;
    const replay = new PublicReplayCursor(initial);
    const wrongEvent =
      event.kind === "view.changed"
        ? { ...event, view: { ...view, target: { ...target, identity: otherIdentity } } }
        : event.kind === "approval.waiting"
          ? { ...event, approval: { ...pending, target: { ...target, identity: otherIdentity } } }
          : { ...event, target: { ...target, identity: otherIdentity } };
    expect(() => replay.apply({ ...envelope, event: wrongEvent })).toThrow("stale-identity");
    expect(replay.cursor).toBe(initial.cursor);
    expect(() =>
      parsePublicNotification(
        line({
          jsonrpc: "2.0",
          method: "runtime.session.event",
          params: { subscriptionId: "subscription", frame: { ...envelope, event: wrongEvent } },
        }),
      ),
    ).toThrow("stale-identity");
    expect(replay.apply(envelope)).toBe("applied");
    expect(() =>
      encodePublicResult("client.session.replay", "request", {
        kind: "events",
        identity: otherIdentity,
        events: [envelope],
        cursor: envelope.cursor,
        more: false,
      }),
    ).toThrow("stale-identity");
    expect(() =>
      encodePublicResult("client.session.replay", "request", {
        kind: "events",
        identity,
        events: [envelope],
        cursor: envelope.cursor,
        more: false,
      }),
    ).not.toThrow();
  }
});

it("public generic command and contribution methods require explicit selected features", () => {
  const mode: ContributionMode = {
    protocol: { major: 1, minor: 1 },
    features: ["contribution.registry.v1", "contribution.portable.v1"],
    interactions: ["button"],
    limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
  };
  const context: PublicDecodeContext = {
    protocol: { major: 1, minor: 1 },
    features: ["plugin.commands.v1", "plugin.contributions.v1"],
    contributionMode: mode,
  };
  const selected = negotiatePublicHandshake({
    ...handshake,
    protocols: [{ major: 1, minor: 1 }],
    requiredFeatures: context.features,
    optionalFeatures: [],
  });
  expect(selected.protocol).toEqual(context.protocol);
  expect(selected.features).toEqual(context.features);
  expect(() =>
    negotiatePublicHandshake({ ...handshake, requiredFeatures: context.features }),
  ).toThrow(/invalid public|unsupported-required-feature|stale-target|limit-exceeded/);
  const command = {
    attachmentId: "attachment",
    command: { registrationId: "command", expectedRevision: "revision" },
    submissionId: "submission",
    profileId: "profile",
    expectedConfigRevision: "config",
    arguments: { enabled: false },
  };
  const contributionSnapshot = {
    identity,
    cursor: { streamId: "stream", sequence: "0" },
    registryRevision: "registry",
    configRevision: "config",
    records: [],
    deliveries: [{ deliveryId: "delivery", delivery: { kind: "panel" as const, view } }],
  };
  const replacement = { snapshot: contributionSnapshot, viewBindings: [binding] };
  const requests = [
    { jsonrpc: "2.0", id: "command", method: "client.command.invoke", params: command },
    {
      jsonrpc: "2.0",
      id: "snapshot",
      method: "client.contributions.snapshot",
      params: { attachmentId: "attachment" },
    },
  ];
  for (const request of requests) {
    expect(parsePublicRequest(line(request), undefined, context)).toEqual(request);
    expect(() => parsePublicRequest(line(request))).toThrow(
      /invalid public|unsupported-required-feature|stale-target|limit-exceeded/,
    );
    expect(() =>
      parsePublicRequest(line(request), undefined, { ...context, features: [] }),
    ).toThrow(/invalid public|unsupported-required-feature|stale-target|limit-exceeded/);
    for (const params of [
      null,
      { ...request.params, unknown: true },
      { ...request.params, attachmentId: "x".repeat(65536) },
    ])
      expect(() => parsePublicRequest(line({ ...request, params }), undefined, context)).toThrow(
        /invalid public|unsupported-required-feature|stale-target|limit-exceeded/,
      );
  }
  const admitted = {
    operationId: "operation",
    invocationId: "invocation",
    status: "admitted" as const,
  };
  const commandFrame = encodePublicResult(
    "client.command.invoke",
    "command",
    admitted,
    undefined,
    context,
  );
  expect(
    parsePublicResult("client.command.invoke", commandFrame, "command", undefined, context),
  ).toEqual(admitted);
  const snapshotFrame = encodePublicResult(
    "client.contributions.snapshot",
    "snapshot",
    replacement,
    undefined,
    context,
  );
  expect(
    parsePublicResult(
      "client.contributions.snapshot",
      snapshotFrame,
      "snapshot",
      undefined,
      context,
    ),
  ).toEqual(replacement);
  for (const [method, result] of [
    ["client.command.invoke", admitted],
    ["client.contributions.snapshot", replacement],
  ] as const) {
    const reply = { jsonrpc: "2.0", id: "reply", result };
    expect(parsePublicResult(method, line(reply), "reply", undefined, context)).toEqual(result);
    expect(() => parsePublicResult(method, line(reply), "other", undefined, context)).toThrow(
      /invalid public|unsupported-required-feature|stale-target|limit-exceeded/,
    );
    expect(() => parsePublicResult(method, line(reply), "reply")).toThrow(
      /invalid public|unsupported-required-feature|stale-target|limit-exceeded/,
    );
    for (const invalid of [
      null,
      { ...result, extra: true },
      { ...result, padding: "x".repeat(65536) },
    ])
      expect(() =>
        parsePublicResult(method, line({ ...reply, result: invalid }), "reply", undefined, context),
      ).toThrow(/invalid public|unsupported-required-feature|stale-target|limit-exceeded/);
  }
  const notification = {
    jsonrpc: "2.0" as const,
    method: "runtime.contributions.changed" as const,
    params: { subscriptionId: "subscription", ...replacement },
  };
  expect(
    parsePublicNotification(
      encodePublicNotification(notification, undefined, context),
      undefined,
      context,
    ),
  ).toEqual(notification);
  expect(() => parsePublicNotification(line(notification))).toThrow(
    /invalid public|unsupported-required-feature|stale-target|limit-exceeded/,
  );
  for (const params of [
    { ...notification.params, extra: true },
    { ...notification.params, snapshot: { ...contributionSnapshot, extra: true } },
    { ...notification.params, viewBindings: [] },
    { ...notification.params, subscriptionId: "x".repeat(65536) },
  ])
    expect(() =>
      parsePublicNotification(line({ ...notification, params }), undefined, context),
    ).toThrow(/invalid public|unsupported-required-feature|stale-target|limit-exceeded/);
  expect(() =>
    parsePublicNotification(line(notification), undefined, { ...context, features: [] }),
  ).toThrow(/invalid public|unsupported-required-feature|stale-target|limit-exceeded/);
  // A registry too large for one frame is announced by name only; the client reads it page by page.
  const stale = {
    jsonrpc: "2.0" as const,
    method: "runtime.contributions.stale" as const,
    params: { subscriptionId: "subscription" },
  };
  expect(
    parsePublicNotification(
      encodePublicNotification(stale, undefined, context),
      undefined,
      context,
    ),
  ).toEqual(stale);
  for (const params of [{ subscriptionId: "subscription", ...replacement }, {}])
    expect(() => parsePublicNotification(line({ ...stale, params }), undefined, context)).toThrow(
      /invalid public/,
    );
  expect(() =>
    parsePublicNotification(line(stale), undefined, { ...context, features: [] }),
  ).toThrow(/unsupported-required-feature/);
});

it("review R1 checks event and replay versions against the negotiated protocol", () => {
  const context = { protocol: { major: 1, minor: 1 }, features: ["core.events.v1"] };
  const event = {
    kind: "event",
    version: context.protocol,
    identity,
    cursor: "1",
    event: { kind: "runtime.quiescence", state: "active" },
  };
  const notification = {
    jsonrpc: "2.0",
    method: "runtime.session.event",
    params: { subscriptionId: "subscription", frame: event },
  };
  const replay = {
    jsonrpc: "2.0",
    id: "reply",
    result: { kind: "events", identity, events: [event], cursor: "1", more: false },
  };
  expect(parsePublicNotification(line(notification), undefined, context)).toEqual(notification);
  expect(() => parsePublicNotification(line(notification))).toThrow("unsupported-version");
  expect(
    parsePublicResult("client.session.replay", line(replay), "reply", undefined, context),
  ).toEqual(replay.result);
  expect(() => parsePublicResult("client.session.replay", line(replay), "reply")).toThrow(
    "unsupported-version",
  );
  const baseline = { ...event, version: { major: 1, minor: 0 } };
  expect(
    parsePublicNotification(
      line({ ...notification, params: { ...notification.params, frame: baseline } }),
    ),
  ).toMatchObject({
    params: { frame: { version: baseline.version } },
  });
  expect(() =>
    parsePublicNotification(
      line({ ...notification, params: { ...notification.params, frame: baseline } }),
      undefined,
      context,
    ),
  ).toThrow("unsupported-version");
});

it("review R1 validates command arguments with the host JSON bounds", () => {
  const context = { protocol: { major: 1, minor: 1 }, features: ["plugin.commands.v1"] };
  const selected = { ...handshake.limits, collectionEntries: 16, identifierBytes: 32 };
  const params = {
    attachmentId: "attachment",
    command: { registrationId: "command", expectedRevision: "revision" },
    submissionId: "submission",
    profileId: "profile",
    expectedConfigRevision: "config",
    arguments: null as unknown,
  };
  const request = { jsonrpc: "2.0", id: "command", method: "client.command.invoke", params };
  for (const argumentsValue of [
    null,
    true,
    42,
    "text",
    "é".repeat(8192),
    [1, null],
    { key: [1, false] },
    Object.fromEntries(Array.from({ length: 16 }, (_, index) => [`k${index}`, null])),
  ]) {
    const value = { ...request, params: { ...params, arguments: argumentsValue } };
    expect(parsePublicRequest(line(value), selected, context)).toEqual(value);
    const command = parsePublicRequest(line(value), selected, context);
    if (command.method !== "client.command.invoke") throw new Error("expected command");
    expect(() =>
      encodePluginHostFrame(
        {
          jsonrpc: "2.0",
          id: "h:1",
          method: "plugin.invoke",
          params: {
            instanceId: "instance",
            invocationId: "invocation",
            scope: { ...identity, ...execution, operationId: "operation" },
            handler: { id: "handler", inputContract: "input", outputContract: "output" },
            remainingMs: 1000,
            input: command.params.arguments,
          },
        },
        { direction: "host-to-plugin", limits: selected },
      ),
    ).not.toThrow();
  }
  for (const argumentsValue of [
    1.5,
    Number.MAX_SAFE_INTEGER + 1,
    "x".repeat(16385),
    Object.fromEntries(Array.from({ length: 17 }, (_, index) => [`k${index}`, null])),
    { ["k".repeat(33)]: null },
  ]) {
    expect(() =>
      parsePublicRequest(
        line({ ...request, params: { ...params, arguments: argumentsValue } }),
        selected,
        context,
      ),
    ).toThrow(/invalid public wire request|limit-exceeded/);
  }
});

it("review R1 bounds command registration references by the selected identifier limit", () => {
  const context = { protocol: { major: 1, minor: 1 }, features: ["plugin.commands.v1"] };
  const selected = { ...handshake.limits, identifierBytes: 16 };
  const params = {
    attachmentId: "attachment",
    command: { registrationId: "command", expectedRevision: "revision" },
    submissionId: "submission",
    profileId: "profile",
    expectedConfigRevision: "config",
    arguments: null,
  };
  const request = { jsonrpc: "2.0", id: "command", method: "client.command.invoke", params };
  expect(parsePublicRequest(line(request), selected, context)).toEqual(request);
  for (const key of ["registrationId", "expectedRevision"]) {
    expect(() =>
      parsePublicRequest(
        line({
          ...request,
          params: { ...params, command: { ...params.command, [key]: "x".repeat(17) } },
        }),
        selected,
        context,
      ),
    ).toThrow("limit-exceeded");
  }
});

it("public rich tables negotiate a renderer and retain the portable action contract", () => {
  expect(
    negotiatePublicHandshake({
      ...handshake,
      protocols: [{ major: 1, minor: 1 }],
      optionalFeatures: ["view.rich.table.v1"],
    }).features,
  ).toContain("view.rich.table.v1");
  const richView: PublicView = {
    ...view,
    rich: { kind: "table", columns: ["Status"], rows: [["Ready"]] },
  };
  const frame = encodePublicResult("client.session.open", "rich", {
    identity,
    attachmentId: "attachment",
    snapshot: { ...initial, views: [richView] },
    viewBindings: [binding],
  });
  expect(parsePublicResult("client.session.open", frame, "rich").snapshot.views[0]).toEqual(
    richView,
  );
  expect(() => matchPublicAction(action, "attachment", richView, binding)).not.toThrow();
  expect(() =>
    matchPublicAction({ ...action, actionNonce: "foreign" }, "attachment", richView, binding),
  ).toThrow("nonce-mismatch");
  expect(() =>
    encodePublicResult("client.session.open", "rich", {
      identity,
      attachmentId: "attachment",
      snapshot: {
        ...initial,
        views: [
          { ...richView, rich: { kind: "table", columns: ["Status"], rows: [["a", "extra"]] } },
        ],
      },
      viewBindings: [binding],
    }),
  ).toThrow("invalid public session contract");
});

const group = (...children: unknown[]) => ({ kind: "group", nodeId: "g", label: "G", children });
const richKinds = [
  { kind: "diff", nodeId: "n", label: "a.md", text: "@@ -1 +1 @@\n-a\n+b" },
  {
    kind: "table",
    nodeId: "n",
    columns: [
      { label: "Job", align: "left" },
      { label: "Ms", align: "right" },
    ],
    rows: [["build", "5"]],
  },
  { kind: "code", nodeId: "n", language: "ts", text: "const a = 1;" },
  { kind: "image", nodeId: "n", path: "shots/a.png", alt: "a" },
  { kind: "progress", nodeId: "n", label: "Index", value: 3, max: 10 },
  { kind: "badges", nodeId: "n", items: [{ label: "ok", tone: "success" }] },
];

it("accepts each rich panel node kind and reports it as an interaction", () => {
  for (const rich of richKinds)
    expect(getPublicClientNodeInteractions(group(rich))).toEqual(["group", rich.kind]);
});

it("accepts a diff layout of split or unified and refuses any other", () => {
  const diff = richKinds[0] as Record<string, unknown>;
  expect(isPublicClientNode(group({ ...diff, layout: "split" }))).toBe(true);
  expect(isPublicClientNode(group({ ...diff, layout: "unified" }))).toBe(true);
  expect(isPublicClientNode(group({ ...diff, layout: "columns" }))).toBe(false);
});

it("refuses malformed rich panel nodes", () => {
  const [diff, table, , image, progress, badges] = richKinds;
  const bad = [
    { ...table, rows: [["only one cell"]] },
    { ...table, columns: [], rows: [] },
    { ...table, columns: [{ label: "A", align: "middle" }], rows: [["x"]] },
    { ...progress, value: 11 },
    { ...progress, max: 0 },
    { ...image, path: "../secret.png" },
    { ...image, path: "a/../../b.png" },
    { ...image, path: "" },
    { ...badges, items: [{ label: "ok", tone: "purple" }] },
    { ...diff, text: "x".repeat(65_537) },
    { ...diff, extra: 1 },
  ];
  for (const node of bad) expect(isPublicClientNode(group(node))).toBe(false);
});

it("bounds a table's rows and its payload", () => {
  const [, table] = richKinds as [unknown, { columns: unknown[] }];
  const wide = {
    ...table,
    columns: [{ label: "A", align: "left" }],
    rows: Array.from({ length: 65 }, () => ["x"]),
  };
  expect(isPublicClientNode(group(wide))).toBe(false);
  const heavy = { ...wide, rows: Array.from({ length: 64 }, () => ["x".repeat(1024)]) };
  expect(isPublicClientNode(group(heavy))).toBe(false);
});
