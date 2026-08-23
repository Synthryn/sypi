import { describe, expect, it } from "vitest";

import {
  ACCESSIBILITY_BRIDGE_REVISION,
  AccessibilityBridge,
  createAccessibilityBridge,
  decodeAccessibilityBridgeMessage,
  type AccessibilityProjectionInput,
} from "../src/index.ts";
import type { BridgeAction, ContractResult } from "@sytui/spec";

const state = Object.freeze({ checked: null, disabled: false, expanded: null, selected: false });

function requireValue<Value>(result: ContractResult<Value>): Value {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function projection(
  revision = 1n,
  overrides: Readonly<Partial<AccessibilityProjectionInput>> = {},
): AccessibilityProjectionInput {
  return {
    sessionGeneration: 7n,
    revision,
    focusedNodeId: 3n,
    nodes: [
      {
        id: 1n,
        parentId: null,
        role: "application",
        name: "workspace",
        state,
        text: "workspace",
      },
      {
        id: 2n,
        parentId: 1n,
        role: "textbox",
        name: "prompt",
        value: "draft",
        state,
        actions: ["focus", "set-value"],
        textRange: { start: 0, end: 5 },
      },
      {
        id: 3n,
        parentId: 1n,
        role: "button",
        name: "save",
        value: "ready",
        state: Object.freeze({ ...state, selected: true }),
        actions: ["focus", "activate"],
        live: "polite",
      },
    ],
    ...overrides,
  };
}

function action(overrides: Readonly<Partial<BridgeAction>> = {}): BridgeAction {
  return {
    spec: { contractId: "accessibility", revision: "0.4" },
    sessionGeneration: "7",
    revision: "1",
    nodeId: "3",
    action: "activate",
    value: null,
    ...overrides,
  };
}

function actionEnvelope(
  bridge: AccessibilityBridge,
  value: BridgeAction,
): Readonly<Record<string, unknown>> {
  const snapshot = bridge.snapshot;
  if (snapshot.projectionEpoch === null || snapshot.projectionIdentity === null) {
    throw new Error("projection identity is missing");
  }
  return {
    action: value,
    projectionEpoch: snapshot.projectionEpoch,
    projectionIdentity: snapshot.projectionIdentity,
  };
}

function actionMessage(
  value: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return {
    bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
    kind: "action",
    action: value,
    projectionEpoch: "1",
    projectionIdentity: "0".repeat(64),
  };
}

function renamedProjection(revision: bigint): AccessibilityProjectionInput {
  const current = projection(revision);
  return projection(revision, {
    fullResync: true,
    nodes: current.nodes.map((node) => (node.id === 3n ? { ...node, name: "new save" } : node)),
  });
}

describe("AccessibilityBridge", () => {
  it("projects semantic siblings with focus, names, values, actions, ranges, and live updates", () => {
    const bridge = createAccessibilityBridge(7n);
    const result = requireValue(bridge.publish(projection()));

    expect(result.bridgeRevision).toBe("0.1");
    expect(result.snapshot.focusedNodeId).toBe("3");
    expect(result.snapshot.nodes.map((node) => [node.id, node.parentId])).toEqual([
      ["1", null],
      ["2", "1"],
      ["3", "1"],
    ]);
    expect(result.snapshot.nodes[1]).toMatchObject({
      name: "prompt",
      value: "draft",
      actions: ["focus", "set-value"],
      textRange: { start: 0, end: 5 },
    });
    expect(result.snapshot.liveUpdates).toEqual([
      { nodeId: "3", politeness: "polite", text: "save: ready" },
    ]);
  });

  it("redacts sensitive values from the semantic and textual projections", () => {
    const bridge = new AccessibilityBridge({ sessionGeneration: 7n });
    const result = requireValue(
      bridge.publish(
        projection(1n, {
          nodes: [
            {
              id: 1n,
              parentId: null,
              role: "textbox",
              name: "password",
              value: "secret-token",
              state,
              sensitive: true,
            },
          ],
          focusedNodeId: 1n,
        }),
      ),
    );

    expect(result.snapshot.nodes[0]).toMatchObject({ value: null, redacted: true });
    expect(result.snapshot.textualProjection[0]?.text).toBe("password");
    expect(JSON.stringify(result.snapshot)).not.toContain("secret-token");
  });

  it("rejects stale generations, stale revisions, and undeclared actions", () => {
    const bridge = new AccessibilityBridge(7n);
    requireValue(bridge.publish(projection()));

    const staleGeneration = bridge.acceptAction(
      actionEnvelope(bridge, action({ sessionGeneration: "6" })),
    );
    const staleRevision = bridge.acceptAction(actionEnvelope(bridge, action({ revision: "0" })));
    const undeclared = bridge.acceptAction(actionEnvelope(bridge, action({ action: "increment" })));
    const accepted = bridge.acceptAction(actionEnvelope(bridge, action()));

    expect(staleGeneration).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STALE_GENERATION", class: "stale-generation" },
    });
    expect(staleRevision).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BASE_REVISION_MISMATCH" },
    });
    expect(undeclared).toMatchObject({
      ok: false,
      error: { code: "SYTUI_SCHEMA_VALIDATION_FAILED" },
    });
    expect(accepted).toMatchObject({ ok: true, value: { kind: "action-accepted" } });
  });

  it("rejects an action from a superseded equal-revision resync identity", () => {
    const bridge = new AccessibilityBridge(7n);
    const baseline = requireValue(bridge.publish(projection(3n)));
    const initial = requireValue(
      bridge.publish(projection(4n, { fullResync: false, previousSnapshot: baseline.snapshot })),
    );
    const superseding = requireValue(bridge.publish(renamedProjection(4n)));

    const oldAction = bridge.acceptAction({
      action: action({ revision: "4" }),
      projectionEpoch: initial.projectionEpoch,
      projectionIdentity: initial.projectionIdentity,
    });
    const currentAction = bridge.acceptAction({
      action: action({ revision: "4" }),
      projectionEpoch: superseding.projectionEpoch,
      projectionIdentity: superseding.projectionIdentity,
    });
    const idempotent = requireValue(bridge.publish(renamedProjection(4n)));
    const afterIdempotent = bridge.acceptAction({
      action: action({ revision: "4" }),
      projectionEpoch: idempotent.projectionEpoch,
      projectionIdentity: idempotent.projectionIdentity,
    });

    expect(oldAction).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BASE_REVISION_MISMATCH" },
    });
    expect(currentAction).toMatchObject({ ok: true, value: { kind: "action-accepted" } });
    expect(idempotent.projectionEpoch).toBe(superseding.projectionEpoch);
    expect(idempotent.projectionIdentity).toBe(superseding.projectionIdentity);
    expect(afterIdempotent).toMatchObject({ ok: true, value: { kind: "action-accepted" } });
  });

  it("resynchronizes the current revision and cancels safely", () => {
    const bridge = new AccessibilityBridge(7n);
    const baseline = requireValue(bridge.publish(projection(3n)));
    const initial = requireValue(
      bridge.publish(projection(4n, { fullResync: false, previousSnapshot: baseline.snapshot })),
    );
    const resync = requireValue(bridge.requestResync());
    const message = requireValue(
      bridge.receive({
        bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
        kind: "resync",
        sessionGeneration: "7",
      }),
    );

    expect(initial.snapshot.fullResync).toBe(false);
    expect(resync.snapshot.fullResync).toBe(true);
    expect(message).toMatchObject({ kind: "accessibility-bridge", snapshot: { fullResync: true } });
    bridge.cancel();
    expect(bridge.publish(projection(5n))).toMatchObject({
      ok: false,
      error: { code: "SYTUI_REQUIRED_FEATURE_UNAVAILABLE" },
    });
  });

  it("rejects malformed and unknown bridge messages at the boundary", () => {
    const duplicate = decodeAccessibilityBridgeMessage('{"kind":"action","kind":"action"}');
    const wrongRevision = decodeAccessibilityBridgeMessage({
      bridgeRevision: "0.2",
      kind: "action",
      action: action(),
    });
    const malformedAction = decodeAccessibilityBridgeMessage(
      actionMessage({
        ...action(),
        nodeId: "not-an-id",
      }),
    );
    const unknown = decodeAccessibilityBridgeMessage({
      bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
      kind: "unknown",
    });
    const malformedResyncGeneration = decodeAccessibilityBridgeMessage({
      bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
      kind: "resync",
      sessionGeneration: "garbage",
    });

    expect(duplicate).toMatchObject({ ok: false, error: { code: "SYTUI_BOUNDARY_DUPLICATE_KEY" } });
    expect(wrongRevision).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
    expect(malformedAction).toMatchObject({
      ok: false,
      error: { code: "SYTUI_SCHEMA_VALIDATION_FAILED" },
    });
    expect(unknown).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
    expect(malformedResyncGeneration).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
  });

  it("upgrades role-compatible legacy accessibility messages on the current bridge", () => {
    const legacyAction = {
      ...action(),
      spec: { contractId: "accessibility", revision: "0.2" },
    };
    const decodedAction = decodeAccessibilityBridgeMessage(actionMessage(legacyAction));
    expect(decodedAction).toMatchObject({
      ok: true,
      value: { action: { spec: { contractId: "accessibility", revision: "0.4" } } },
    });

    const bridge = new AccessibilityBridge(7n);
    const published = requireValue(bridge.publish(projection()));
    const legacySnapshot = {
      ...published.snapshot,
      spec: { contractId: "accessibility", revision: "0.2" },
    };
    const decodedSnapshot = decodeAccessibilityBridgeMessage({
      bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
      kind: "snapshot",
      projectionEpoch: published.projectionEpoch,
      projectionIdentity: published.projectionIdentity,
      snapshot: legacySnapshot,
    });
    expect(decodedSnapshot).toMatchObject({
      ok: true,
      value: { snapshot: { spec: { contractId: "accessibility", revision: "0.4" } } },
    });

    const legacyCheckboxSnapshotV02 = {
      ...legacySnapshot,
      nodes: legacySnapshot.nodes.map((node) => ({ ...node, role: "checkbox" })),
    };
    const rejectedCheckbox = decodeAccessibilityBridgeMessage({
      bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
      kind: "snapshot",
      projectionEpoch: published.projectionEpoch,
      projectionIdentity: published.projectionIdentity,
      snapshot: legacyCheckboxSnapshotV02,
    });
    expect(rejectedCheckbox).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });

    const legacyCheckboxSnapshotV03 = {
      ...published.snapshot,
      spec: { contractId: "accessibility", revision: "0.3" },
      nodes: published.snapshot.nodes.map((node) => ({ ...node, role: "checkbox" })),
    };
    const decodedCheckbox = decodeAccessibilityBridgeMessage({
      bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
      kind: "snapshot",
      projectionEpoch: published.projectionEpoch,
      projectionIdentity: published.projectionIdentity,
      snapshot: legacyCheckboxSnapshotV03,
    });
    expect(decodedCheckbox).toMatchObject({
      ok: true,
      value: { snapshot: { spec: { contractId: "accessibility", revision: "0.4" } } },
    });

    const expandedRoles = [
      "alert",
      "cell",
      "columnheader",
      "combobox",
      "form",
      "listbox",
      "option",
      "radio",
      "row",
      "separator",
      "switch",
      "toolbar",
    ] as const;
    for (const role of expandedRoles) {
      const legacyRoleSnapshot = {
        ...legacyCheckboxSnapshotV03,
        nodes: legacyCheckboxSnapshotV03.nodes.map((node) => ({ ...node, role })),
      };
      const rejectedRole = decodeAccessibilityBridgeMessage({
        bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
        kind: "snapshot",
        projectionEpoch: published.projectionEpoch,
        projectionIdentity: published.projectionIdentity,
        snapshot: legacyRoleSnapshot,
      });
      expect(rejectedRole).toMatchObject({
        ok: false,
        error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
      });
    }
  });

  it("rejects an incompatible bridge revision even when its embedded snapshot is current", () => {
    const bridge = new AccessibilityBridge(7n);
    const published = requireValue(bridge.publish(projection()));

    const decoded = decodeAccessibilityBridgeMessage({
      bridgeRevision: "0.2",
      kind: "snapshot",
      projectionEpoch: published.projectionEpoch,
      projectionIdentity: published.projectionIdentity,
      snapshot: published.snapshot,
    });

    expect(decoded).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
  });
});
