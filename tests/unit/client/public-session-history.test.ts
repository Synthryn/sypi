import { expect, it } from "vitest";
import {
  encodePublicNotification,
  encodePublicResult,
  PUBLIC_BOOTSTRAP_LIMITS,
} from "../../../packages/protocol/src/public-session-contract.ts";
import {
  type PublicEventEnvelope,
  type PublicIdentity,
  type PublicSnapshot,
  type PublicView,
  type PublicViewBinding,
} from "../../../packages/protocol/src/public-session-methods.ts";
import { PublicSessionHistory } from "../../../packages/client/src/public-session-history.ts";

const identity: PublicIdentity = {
  runtimeId: "runtime",
  historyId: "history",
  sessionId: "session",
};
const floor = "9007199254740993";
function snapshot(cursor = floor): PublicSnapshot {
  return {
    identity,
    cursor,
    registryRevision: "registry",
    operations: [],
    waitingApprovals: [],
    views: [],
    registry: [],
    runtime: "active",
  };
}
function replacement(initial = snapshot(), attachmentId = "attachment", requestId = "request") {
  return encodePublicResult("client.session.snapshot", requestId, {
    attachmentId,
    snapshot: initial,
    viewBindings: [],
  });
}
function event(offset: number, changed: Partial<PublicEventEnvelope> = {}): PublicEventEnvelope {
  return {
    kind: "event",
    version: { major: 1, minor: 0 },
    identity,
    cursor: String(BigInt(floor) + BigInt(offset)),
    event: { kind: "runtime.quiescence", state: "quiescent" },
    ...changed,
  };
}
function notification(value: PublicEventEnvelope, subscriptionId = "subscription") {
  return encodePublicNotification({
    jsonrpc: "2.0",
    method: "runtime.session.event",
    params: { subscriptionId, frame: value },
  });
}
function line(value: unknown) {
  return new TextEncoder().encode(`${JSON.stringify(value)}\n`);
}

it("public session history retains contiguous canonical replay and handles exact duplicates", () => {
  const expected = { ...identity };
  const history = new PublicSessionHistory("attachment", "subscription", expected);
  Object.assign(expected, { runtimeId: "caller-mutated" });
  expect(history.receive(notification(event(0)))).toBe("repair-required");
  history.installSnapshot(replacement(), "request");
  expect(history.receive(notification(event(0)))).toBe("covered-by-snapshot");
  expect(history.receive(notification(event(1)))).toBe("applied");
  expect(history.receive(notification(event(1)))).toBe("duplicate");
  expect(history.receive(notification(event(2)))).toBe("applied");
  expect(history.state).toEqual({
    closed: false,
    repair: null,
    snapshot: snapshot(),
    events: [event(1), event(2)],
    cursor: "9007199254740995",
  });
  const projection = history.state;
  Object.assign(projection.snapshot?.identity ?? {}, { historyId: "mutated" });
  const [first] = projection.events;
  if (!first) throw new Error("expected retained event");
  Object.assign(first.event, { state: "active" });
  expect(history.state.snapshot?.identity).toEqual(identity);
  expect(history.state.events).toEqual([event(1), event(2)]);
  expect(history.receive(notification(event(2)))).toBe("duplicate");
  history.installSnapshot(replacement(), "request");
  expect(history.state).toMatchObject({
    repair: null,
    cursor: event(2).cursor,
    events: [event(1), event(2)],
  });
  const refresh = new PublicSessionHistory("attachment", "subscription", identity);
  refresh.installSnapshot(replacement(snapshot("10")), "request");
  const later = event(0, { cursor: "11" });
  expect(refresh.receive(notification(later))).toBe("applied");
  refresh.installSnapshot(replacement(snapshot("10"), "attachment", "refresh"), "refresh");
  expect(refresh.state).toMatchObject({ repair: null, cursor: "11", events: [later] });
});

it("public session history preserves accepted data across identity gaps repair and bounded overflow", () => {
  const selected = { ...PUBLIC_BOOTSTRAP_LIMITS, collectionEntries: 2, frameBytes: 1024 };
  const history = new PublicSessionHistory("attachment", "subscription", identity, selected);
  selected.collectionEntries = 128;
  selected.frameBytes = PUBLIC_BOOTSTRAP_LIMITS.frameBytes;
  history.installSnapshot(replacement(), "request");
  expect(history.receive(notification(event(1)))).toBe("applied");
  const accepted = history.state;
  expect(() => history.receive(new Uint8Array([0xff, 10]))).toThrow("invalid control frame");
  expect(() => history.receive(new Uint8Array(1025))).toThrow("limit-exceeded");
  expect(history.receive(notification(event(2), "foreign"))).toBe("ignored");
  expect(history.state).toEqual(accepted);
  for (const changed of [
    { runtimeId: "other-runtime" },
    { historyId: "other-history" },
    { sessionId: "other-session" },
  ]) {
    expect(history.receive(notification(event(2, { identity: { ...identity, ...changed } })))).toBe(
      "repair-required",
    );
    expect(history.state).toMatchObject({
      repair: "history-changed",
      events: accepted.events,
      cursor: accepted.cursor,
    });
    history.installSnapshot(replacement(), "request");
    expect(history.receive(notification(event(1)))).toBe("duplicate");
  }
  expect(history.receive(notification(event(3)))).toBe("repair-required");
  expect(() => history.installSnapshot(replacement(snapshot(event(1).cursor)), "request")).toThrow(
    "public session history snapshot requires repair",
  );
  expect(history.state).toMatchObject({
    repair: "replay-discontinuity",
    events: [event(1)],
    cursor: event(1).cursor,
  });
  expect(() => history.installSnapshot(replacement(), "wrong-request")).toThrow(
    "invalid public session contract",
  );
  expect(() => history.installSnapshot(replacement(snapshot(), "other"), "request")).toThrow(
    "public session history attachment mismatch",
  );
  expect(() =>
    history.installSnapshot(
      replacement({ ...snapshot(), identity: { ...identity, historyId: "other" } }),
      "request",
    ),
  ).toThrow("public session history identity mismatch");
  expect(history.state.repair).toBe("replay-discontinuity");
  expect(history.receive(notification(event(2)))).toBe("repair-required");
  history.installSnapshot(replacement(snapshot(event(1).cursor)), "request");
  expect(history.state).toMatchObject({
    repair: null,
    cursor: event(3).cursor,
    events: [event(2), event(3)],
  });
  expect(history.receive(notification(event(3)))).toBe("duplicate");
  expect(history.receive(notification(event(4)))).toBe("repair-required");
  const full = history.state;
  expect(full.repair).toBe("overflow");
  expect(() => history.installSnapshot(replacement(snapshot(event(1).cursor)), "request")).toThrow(
    "public session history snapshot requires repair",
  );
  expect(history.state).toMatchObject({
    repair: "overflow",
    cursor: full.cursor,
    snapshot: full.snapshot,
    events: full.events,
  });
  expect(history.receive(notification(event(5)))).toBe("repair-required");
  expect(history.receive(notification(event(6)))).toBe("repair-required");
  expect(() => history.installSnapshot(replacement(snapshot(event(3).cursor)), "request")).toThrow(
    "public session history snapshot requires repair",
  );
  expect(history.state).toMatchObject({
    cursor: full.cursor,
    snapshot: full.snapshot,
    events: full.events,
  });
  history.installSnapshot(replacement(snapshot(event(6).cursor)), "request");
  expect(history.state).toMatchObject({ repair: null, events: [], cursor: event(6).cursor });
  expect(
    history.receive(
      encodePublicNotification({
        jsonrpc: "2.0",
        method: "runtime.session.repair",
        params: { subscriptionId: "subscription", identity, reason: "gap" },
      }),
    ),
  ).toBe("repair-required");
  expect(history.receive(notification(event(8)))).toBe("repair-required");
  expect(history.receive(notification(event(7), "foreign"))).toBe("ignored");
  expect(history.state).toMatchObject({ repair: "gap", events: [] });
  expect(() => history.installSnapshot(line({ invalid: true }), "request")).toThrow(
    "invalid public session contract",
  );
  expect(history.state.repair).toBe("gap");
  expect(() => history.installSnapshot(replacement(snapshot(event(6).cursor)), "request")).toThrow(
    "public session history snapshot requires repair",
  );
  expect(history.receive(notification(event(7)))).toBe("repair-required");
  history.installSnapshot(replacement(snapshot(event(6).cursor)), "request");
  expect(history.state).toMatchObject({
    repair: null,
    cursor: event(8).cursor,
    events: [event(7), event(8)],
  });
  const conflict = new PublicSessionHistory("attachment", "subscription", identity);
  conflict.installSnapshot(replacement(), "request");
  expect(conflict.receive(notification(event(1)))).toBe("applied");
  expect(
    conflict.receive(
      notification(event(1, { event: { kind: "runtime.quiescence", state: "active" } })),
    ),
  ).toBe("repair-required");
  expect(() => conflict.installSnapshot(replacement(), "request")).toThrow(
    "public session history snapshot requires repair",
  );
  expect(conflict.state).toMatchObject({
    repair: "replay-discontinuity",
    events: [event(1)],
    cursor: event(1).cursor,
  });
  conflict.installSnapshot(replacement(snapshot(event(1).cursor)), "request");
  expect(conflict.receive(notification(event(2)))).toBe("applied");
});

it("public session history excludes attachment bindings and fences detached lifetimes", () => {
  const view: PublicView = {
    target: { identity, operationId: "operation" },
    scope: {
      pluginId: "plugin",
      pluginGeneration: "generation",
      viewId: "view",
      viewRevision: "revision",
    },
    execution: {
      profileId: "profile",
      runId: "run",
      generation: "run-generation",
      configRevision: "config",
    },
    requiredInteractions: ["button"],
    fallback: { kind: "text", text: "Historical control" },
    root: { kind: "button", nodeId: "button", label: "Continue" },
  };
  const bindings: PublicViewBinding[] = [
    {
      target: view.target,
      scope: view.scope,
      execution: view.execution,
      actions: [
        { nodeId: "button", handle: { actionId: "occurrence", actionNonce: "local-secret" } },
      ],
    },
  ];
  const approval = {
    approvalId: "approval",
    target: view.target,
    execution: view.execution,
    nonce: "canonical-approval-nonce",
    actionRevision: "action-revision",
    action: {
      kind: "file-replace" as const,
      workspaceId: "workspace",
      relativePath: "document.txt",
      expectedContentRevision: "content-revision",
      replacementText: "Proposed replacement",
    },
  };
  const initial = { ...snapshot(), views: [view], waitingApprovals: [approval] };
  const history = new PublicSessionHistory("attachment", "subscription", identity);
  history.installSnapshot(
    encodePublicResult("client.session.snapshot", "request", {
      attachmentId: "attachment",
      snapshot: initial,
      viewBindings: bindings,
    }),
    "request",
  );
  expect(history.state.snapshot).toEqual(initial);
  const changed = event(1, { event: { kind: "view.changed", view } });
  expect(history.receive(notification(changed))).toBe("applied");
  expect(history.state.events).toEqual([changed]);
  expect(JSON.stringify(history.state)).not.toContain("local-secret");
  expect(JSON.stringify(history.state)).not.toContain("viewBindings");
  expect(JSON.stringify(history.state)).not.toContain("actionId");
  const before = history.state;
  expect(() =>
    history.receive(
      line({
        jsonrpc: "2.0",
        method: "runtime.session.event",
        params: {
          subscriptionId: "subscription",
          frame: { ...event(2), viewBindings: bindings },
        },
      }),
    ),
  ).toThrow("invalid public session contract");
  expect(history.state).toEqual(before);
  const detached = event(2, { event: { kind: "view.detached", scope: view.scope } });
  expect(history.receive(notification(detached))).toBe("applied");
  history.close();
  history.close();
  expect(history.receive(notification(event(3)))).toBe("ignored");
  expect(history.receive(new Uint8Array([0xff]))).toBe("ignored");
  expect(() => history.installSnapshot(replacement(), "request")).toThrow(
    "public session history closed",
  );
  expect(history.state).toEqual({
    ...before,
    closed: true,
    cursor: event(2).cursor,
    events: [changed, detached],
  });
  const next = new PublicSessionHistory("new-attachment", "new-subscription", identity);
  next.installSnapshot(replacement(snapshot(), "new-attachment"), "request");
  expect(next.receive(notification(event(1)))).toBe("ignored");
  expect(next.receive(notification(event(1), "new-subscription"))).toBe("applied");
});

it("review R1 public 1.0 history refuses 1.1 without buffering it", () => {
  const history = new PublicSessionHistory("attachment", "subscription", identity);
  const incompatible = {
    jsonrpc: "2.0",
    method: "runtime.session.event",
    params: {
      subscriptionId: "subscription",
      frame: event(1, { version: { major: 1, minor: 1 } }),
    },
  };
  expect(() => history.receive(line(incompatible))).toThrow("unsupported-version");
  history.installSnapshot(replacement(), "request");
  expect(history.state.events).toEqual([]);
  expect(history.receive(notification(event(1)))).toBe("applied");
});
