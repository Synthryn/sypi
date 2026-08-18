import { describe, expect, it } from "vitest";

import { ACCESSIBILITY_BRIDGE_REVISION, type AccessibilityProjectionInput } from "@sytui/core";
import type { BridgeAction } from "@sytui/spec";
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
    spec: { contractId: "accessibility", revision: "0.2" },
    sessionGeneration: "7",
    revision: "1",
    nodeId: "1",
    action: "activate",
    value: null,
    ...overrides,
  };
}

function message(value: BridgeAction): Readonly<Record<string, unknown>> {
  return { bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION, kind: "action", action: value };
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
        send: () => undefined,
      },
    });

    expect(result).toMatchObject({ outcome: "unavailable", reason: "bridge-revision-unsupported" });
  });

  it("publishes projections and forwards only fresh accepted actions", async () => {
    const sent: unknown[] = [];
    const actions: BridgeAction[] = [];
    let closed = false;
    const transport: AccessibilityNativeHostTransport = {
      bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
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
    const accepted = await host.receive(message(action()));
    const stale = await host.receive(message(action({ sessionGeneration: "6" })));
    await host.close();

    expect(published).toMatchObject({ ok: true, value: { snapshot: { revision: "1" } } });
    expect(accepted).toMatchObject({ ok: true, value: { kind: "action-accepted" } });
    expect(stale).toMatchObject({ ok: false, error: { code: "SYTUI_STALE_GENERATION" } });
    expect(sent).toHaveLength(1);
    expect(actions).toHaveLength(1);
    expect(closed).toBe(true);
  });
});
