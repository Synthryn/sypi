import { describe, expect, it } from "vitest";

import { ACCESSIBILITY_BRIDGE_REVISION, type AccessibilityProjectionInput } from "@sytui/core";
import { ACCESSIBILITY_REVISION, type BridgeAction } from "@sytui/spec";
import {
  createOptionalAccessibilityHost,
  type AccessibilityNativeHostTransport,
  type OptionalAccessibilityHostResult,
} from "../src/index.ts";

const state = Object.freeze({ checked: null, disabled: false, expanded: null, selected: false });
const input: AccessibilityProjectionInput = {
  sessionGeneration: 7n,
  revision: 1n,
  focusedNodeId: 1n,
  nodes: [
    {
      id: 1n,
      parentId: null,
      role: "button",
      name: "save",
      state,
      actions: ["activate", "focus"],
    },
  ],
};

function action(overrides: Readonly<Partial<BridgeAction>> = {}): BridgeAction {
  return {
    spec: { contractId: "accessibility", revision: ACCESSIBILITY_REVISION },
    sessionGeneration: "7",
    revision: "1",
    nodeId: "1",
    action: "activate",
    value: null,
    ...overrides,
  };
}

function message(
  host: ReturnType<typeof requireAvailable>,
  value: BridgeAction,
): Readonly<Record<string, unknown>> {
  const snapshot = host.bridge.snapshot;
  if (snapshot.projectionEpoch === null || snapshot.projectionIdentity === null) {
    throw new Error("projection identity is missing");
  }
  return {
    bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
    kind: "action",
    action: value,
    projectionEpoch: snapshot.projectionEpoch,
    projectionIdentity: snapshot.projectionIdentity,
  };
}

function requireAvailable(result: OptionalAccessibilityHostResult) {
  if (result.outcome === "available") return result.host;
  throw new Error(JSON.stringify(result));
}

describe("optional native accessibility host seam", () => {
  it("degrades cleanly when no cooperating host is configured", () => {
    const result = createOptionalAccessibilityHost({ sessionGeneration: 7n });

    expect(result).toMatchObject({
      outcome: "unavailable",
      reason: "not-configured",
      error: { code: "SYTUI_ACCESSIBILITY_HOST_UNAVAILABLE" },
    });
  });

  it("refuses an incompatible injected bridge revision without claiming OS support", () => {
    const result = createOptionalAccessibilityHost({
      sessionGeneration: 7n,
      transport: {
        bridgeRevision: "0.2",
        accessibilityContractRevision: "0.4",
        send: () => undefined,
      },
    });

    expect(result).toMatchObject({
      outcome: "unavailable",
      reason: "bridge-revision-unsupported",
      error: {
        code: "SYTUI_ACCESSIBILITY_HOST_CONTRACT_UNSUPPORTED",
        remedy:
          "advertise bridge 0.1 and accessibility contract 0.4, or remove unsupported semantic roles",
      },
    });
  });

  it("publishes projections and forwards only fresh accepted actions", async () => {
    const sent: unknown[] = [];
    const actions: BridgeAction[] = [];
    let closed = false;
    const transport: AccessibilityNativeHostTransport = {
      bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
      accessibilityContractRevision: "0.4",
      send: (value) => {
        sent.push(value);
      },
      close: () => {
        closed = true;
      },
    };
    const available = createOptionalAccessibilityHost({
      sessionGeneration: 7n,
      transport,
      actionSink: (value) => {
        actions.push(value);
      },
    });

    const host = requireAvailable(available);
    const published = await host.publish(input);
    const accepted = await host.receive(message(host, action()));
    const stale = await host.receive(message(host, action({ sessionGeneration: "6" })));
    await host.close();

    expect(published).toMatchObject({ ok: true, value: { snapshot: { revision: "1" } } });
    expect(accepted).toMatchObject({ ok: true, value: { kind: "action-accepted" } });
    expect(stale).toMatchObject({ ok: false, error: { code: "SYTUI_STALE_GENERATION" } });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ snapshot: { spec: { revision: ACCESSIBILITY_REVISION } } });
    expect(actions).toHaveLength(1);
    expect(closed).toBe(true);
  });

  it("downgrades 0.2 snapshots and refuses roles outside its vocabulary", async () => {
    const sent: unknown[] = [];
    const legacyHost = requireAvailable(
      createOptionalAccessibilityHost({
        sessionGeneration: 7n,
        transport: {
          bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
          send: (value) => {
            sent.push(value);
          },
        },
      }),
    );

    const published = await legacyHost.publish(input);
    expect(published).toMatchObject({ ok: true, value: { snapshot: { revision: "1" } } });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
      snapshot: { spec: { contractId: "accessibility", revision: "0.2" } },
    });

    const checkboxResult = await legacyHost.publish({
      ...input,
      revision: 2n,
      nodes: [
        {
          id: 1n,
          parentId: null,
          role: "checkbox",
          name: "use cache",
          state: Object.freeze({ ...state, checked: false }),
        },
      ],
    });
    expect(checkboxResult).toMatchObject({
      ok: false,
      error: { code: "SYTUI_ACCESSIBILITY_HOST_CONTRACT_UNSUPPORTED" },
    });
    expect(sent).toHaveLength(1);
    await legacyHost.close();
  });

  it("downgrades 0.3 snapshots and refuses roles added in 0.4", async () => {
    const sent: unknown[] = [];
    const legacyHost = requireAvailable(
      createOptionalAccessibilityHost({
        sessionGeneration: 7n,
        transport: {
          bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
          accessibilityContractRevision: "0.3",
          send: (value) => {
            sent.push(value);
          },
        },
      }),
    );

    expect(await legacyHost.publish(input)).toMatchObject({ ok: true });
    expect(sent[0]).toMatchObject({ snapshot: { spec: { revision: "0.3" } } });

    const radioResult = await legacyHost.publish({
      ...input,
      revision: 2n,
      nodes: [
        {
          id: 1n,
          parentId: null,
          role: "radio",
          name: "automatic",
          state,
        },
      ],
    });
    expect(radioResult).toMatchObject({
      ok: false,
      error: {
        code: "SYTUI_ACCESSIBILITY_HOST_CONTRACT_UNSUPPORTED",
        remedy:
          "advertise bridge 0.1 and accessibility contract 0.4, or remove unsupported semantic roles",
      },
    });
    expect(sent).toHaveLength(1);
    await legacyHost.close();
  });

  it("terminalizes blocked sends and actions when the host closes", async () => {
    let resolveSend: (() => void) | undefined;
    const sendPromise = new Promise<void>((resolve) => {
      resolveSend = resolve;
    });
    const sendHost = requireAvailable(
      createOptionalAccessibilityHost({
        sessionGeneration: 7n,
        transport: {
          bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
          accessibilityContractRevision: "0.3",
          send: () => sendPromise,
        },
      }),
    );
    const pendingSend = sendHost.publish(input);
    await Promise.resolve();
    await sendHost.close();
    expect(await pendingSend).toMatchObject({
      ok: false,
      error: { code: "SYTUI_ACCESSIBILITY_HOST_CLOSED" },
    });
    resolveSend?.();

    let resolveAction: (() => void) | undefined;
    const actionPromise = new Promise<void>((resolve) => {
      resolveAction = resolve;
    });
    const actionHost = requireAvailable(
      createOptionalAccessibilityHost({
        sessionGeneration: 7n,
        transport: {
          bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
          accessibilityContractRevision: "0.3",
          send: () => undefined,
        },
        actionSink: () => actionPromise,
      }),
    );
    await actionHost.publish(input);
    const pendingAction = actionHost.receive(message(actionHost, action()));
    await Promise.resolve();
    await actionHost.close();
    expect(await pendingAction).toMatchObject({
      ok: false,
      error: { code: "SYTUI_ACCESSIBILITY_HOST_CLOSED" },
    });
    resolveAction?.();
    expect(await pendingAction).toMatchObject({
      ok: false,
      error: { code: "SYTUI_ACCESSIBILITY_HOST_CLOSED" },
    });
  });

  it("bounds and quarantines a blocked send queue", async () => {
    const blocked = new Promise<void>(() => undefined);
    const host = requireAvailable(
      createOptionalAccessibilityHost({
        sessionGeneration: 7n,
        transport: {
          bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
          accessibilityContractRevision: "0.3",
          send: () => blocked,
        },
      }),
    );
    const pending = Array.from({ length: 80 }, () => host.publish(input));

    expect(await pending[64]).toMatchObject({
      ok: false,
      error: { code: "SYTUI_ACCESSIBILITY_HOST_TRANSPORT_FAILURE" },
    });
    await host.close();
    const settled = await Promise.all(pending);
    expect(settled.every((result) => !result.ok)).toBe(true);
  });

  it("returns typed unavailability without invoking hostile transport getters", () => {
    const transport: AccessibilityNativeHostTransport = {
      bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
      accessibilityContractRevision: "0.3",
      send: () => undefined,
    };
    Object.defineProperty(transport, "bridgeRevision", {
      configurable: true,
      enumerable: true,
      get: () => {
        throw new Error("transport revision getter should not run");
      },
    });

    const result = createOptionalAccessibilityHost({ sessionGeneration: 7n, transport });

    expect(result).toMatchObject({
      outcome: "unavailable",
      reason: "transport-invalid",
      error: {
        code: "SYTUI_ACCESSIBILITY_HOST_UNAVAILABLE",
        cause: { redacted: true },
      },
    });
  });
});
