import canonicalValues from "../../../spec/sytui/canonical-values.json" with { type: "json" };
import type { ContractError } from "@sytui/spec";
import { describe, expect, it } from "vitest";

import {
  createRetainedHost,
  type RetainedHostError,
  type RetainedHostResult,
  type RetainedHostState,
} from "../src/index.ts";

const sceneCase = canonicalValues.cases.find((entry) => entry.schemaId === "SceneSnapshot");
if (sceneCase === undefined) throw new Error("canonical SceneSnapshot fixture is missing");

interface FixtureRecord {
  readonly [key: string]: unknown;
}

interface FixtureInteraction extends FixtureRecord {
  readonly focusable: boolean;
}

interface FixtureStyle extends FixtureRecord {
  readonly interaction: FixtureInteraction;
}

interface FixtureNode extends FixtureRecord {
  readonly id: string;
  readonly style: FixtureStyle;
}

interface SceneFixture extends FixtureRecord {
  readonly nodes: readonly FixtureNode[];
}

function isRecord(value: unknown): value is FixtureRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFixtureInteraction(value: unknown): value is FixtureInteraction {
  return isRecord(value) && typeof value.focusable === "boolean";
}

function isFixtureStyle(value: unknown): value is FixtureStyle {
  return isRecord(value) && isFixtureInteraction(value.interaction);
}

function isFixtureNode(value: unknown): value is FixtureNode {
  return isRecord(value) && typeof value.id === "string" && isFixtureStyle(value.style);
}

function isSceneFixture(value: unknown): value is SceneFixture {
  return isRecord(value) && Array.isArray(value.nodes) && value.nodes.every(isFixtureNode);
}

if (!isSceneFixture(sceneCase.value)) throw new Error("SceneSnapshot fixture is malformed");
const baseScene = sceneCase.value;

function requireSuccess<Value>(result: RetainedHostResult<Value>): Value {
  if (!result.ok) throw new Error(`unexpected retained host failure: ${result.error.code}`);
  return result.value;
}

function requireError(result: RetainedHostResult<unknown>): ContractError | RetainedHostError {
  if (result.ok) throw new Error("expected retained host failure");
  return result.error;
}

function focusableScene(): unknown {
  return {
    ...baseScene,
    nodes: baseScene.nodes.map((node) =>
      node.id === "2"
        ? {
            ...node,
            style: {
              ...node.style,
              interaction: { ...node.style.interaction, focusable: true },
            },
          }
        : node,
    ),
  };
}

function snapshotContainsTerminalState(value: unknown): boolean {
  if (value === null || typeof value === "boolean" || typeof value === "number") return false;
  if (typeof value === "string" || typeof value === "bigint") return false;
  if (typeof value === "function" || typeof value === "symbol" || typeof value === "undefined") {
    return true;
  }
  if (Array.isArray(value)) return value.some(snapshotContainsTerminalState);
  if (Object.getPrototypeOf(value) !== Object.prototype) return true;
  return Object.entries(value).some(
    ([key, nested]) =>
      ["ansi", "bytes", "terminal", "writer"].includes(key) ||
      snapshotContainsTerminalState(nested),
  );
}

function snapshotIsPlainData(value: unknown): boolean {
  if (value === null) return true;
  if (typeof value === "boolean" || typeof value === "number" || typeof value === "string")
    return true;
  if (Array.isArray(value)) return value.every(snapshotIsPlainData);
  if (typeof value !== "object") return false;
  if (Object.getPrototypeOf(value) !== Object.prototype) return false;
  return Object.values(value).every(snapshotIsPlainData);
}

function queueKinds(state: RetainedHostState): readonly string[] {
  return state.scheduler.queue.map((work) => work.kind);
}

describe("SyTUI retained host lifecycle", () => {
  it("admits exactly one semantic revision and retains data-only focus and hit-map state", () => {
    const host = createRetainedHost(1n, { queueCapacity: 4 });

    expect(requireError(host.admitScene(focusableScene())).code).toBe("SYTUI_HOST_NOT_OPEN");
    requireSuccess(host.open());

    const admission = requireSuccess(host.admitScene(focusableScene()));
    expect(admission.scene.revision).toBe("1");
    expect(admission.queue.work.kind).toBe("scene-commit");
    expect(queueKinds(host.state)).toEqual(["scene-commit"]);

    requireSuccess(host.reduceNext());
    expect(queueKinds(host.state)).toEqual([]);
    expect(requireSuccess(host.setFocus(2n))).toEqual({ epoch: "1", focusedNodeId: "2" });
    expect(
      requireSuccess(
        host.replaceHitMap(1n, [
          { column: 0, height: 1, nodeId: 2n, row: 0, surfaceId: 1n, width: 4 },
        ]),
      ),
    ).toMatchObject({
      regions: [{ column: 0, height: 1, nodeId: "2", row: 0, surfaceId: "1", width: 4 }],
      revision: "1",
    });
    expect(snapshotContainsTerminalState(host.state)).toBe(false);
    expect(snapshotIsPlainData(host.state)).toBe(true);
  });

  it("bounds lossless ingress while coalescing resize work to the latest dimensions", () => {
    const host = createRetainedHost(1n, { queueCapacity: 3 });
    requireSuccess(host.open());
    requireSuccess(host.admitScene(baseScene));
    requireSuccess(
      host.enqueue({ commandId: "dialog.open", inputRoute: "keyboard", kind: "command" }),
    );
    requireSuccess(host.enqueue({ columns: 90, kind: "resize", rows: 30 }));

    const coalesced = requireSuccess(host.enqueue({ columns: 120, kind: "resize", rows: 40 }));
    expect(coalesced.status).toBe("coalesced");
    expect(coalesced.queueSize).toBe(3);
    expect(queueKinds(host.state)).toEqual(["scene-commit", "command", "resize"]);
    expect(
      requireError(
        host.enqueue({ commandId: "dialog.close", inputRoute: "pointer", kind: "command" }),
      ).code,
    ).toBe("SYTUI_HOST_QUEUE_FULL");

    requireSuccess(host.reduceNext());
    requireSuccess(host.reduceNext());
    requireSuccess(host.reduceNext());
    expect(host.state.lastCommand).toEqual({
      commandId: "dialog.open",
      inputRoute: "keyboard",
      sequence: "2",
    });
    expect(host.state.viewport).toEqual({ columns: 120, rows: 40 });
    expect(host.state.resizeEpoch).toBe("1");

    requireSuccess(host.enqueue({ column: 1, dragActive: false, kind: "pointer-motion", row: 1 }));
    requireSuccess(host.enqueue({ column: 2, dragActive: true, kind: "pointer-motion", row: 2 }));
    const latestPointer = requireSuccess(
      host.enqueue({ column: 3, dragActive: false, kind: "pointer-motion", row: 3 }),
    );
    expect(latestPointer).toMatchObject({
      status: "coalesced",
      work: { column: 3, dragActive: false, kind: "pointer-motion", row: 3 },
    });
    requireSuccess(host.reduceNext());
    requireSuccess(host.reduceNext());
    expect(host.state.lastPointer).toMatchObject({ column: 2, dragActive: true, row: 2 });
  });

  it("cancels and restarts the one active frame build before output", () => {
    const host = createRetainedHost(1n);
    requireSuccess(host.open());
    requireSuccess(host.admitScene(baseScene));
    requireSuccess(host.reduceNext());

    const first = requireSuccess(host.beginFrameBuild());
    const replacement = requireSuccess(host.restartFrameBuild("scene superseded"));
    const cancelled = requireSuccess(host.cancelFrameBuild("caller cancelled"));
    const repeated = requireSuccess(host.cancelFrameBuild("caller cancelled"));

    expect(first.build.buildId).toBe("1");
    expect(replacement.build.buildId).toBe("2");
    expect(replacement.state.scheduler.lastCancellation).toEqual({
      buildId: "1",
      reason: "scene superseded",
    });
    expect(cancelled.cancellation).toEqual({ buildId: "2", reason: "caller cancelled" });
    expect(repeated.alreadyCancelled).toBe(true);
    expect(requireError(host.completeFrameBuild("2")).code).toBe("SYTUI_HOST_BUILD_NOT_ACTIVE");
  });

  it("recovers a desynchronized session and makes failure, restart, and disposal idempotent", () => {
    const host = createRetainedHost(1n);
    requireSuccess(host.open());
    requireSuccess(host.admitScene(baseScene));
    requireSuccess(host.reduceNext());
    requireSuccess(host.beginFrameBuild());
    requireSuccess(host.desynchronize("uncertain writer progress"));

    expect(host.state.phase).toBe("desynchronized");
    expect(host.state.recoveryState).toBe("full-frame-required");
    requireSuccess(host.beginRecovery());
    requireSuccess(host.finishRecovery());
    expect(host.state.phase).toBe("active");
    expect(host.state.recoveryState).toBe("restored");

    const failed = requireSuccess(host.fail());
    const repeatedFailure = requireSuccess(host.fail());
    expect(failed.reason).toBe("failure");
    expect(repeatedFailure.alreadyClosed).toBe(true);
    expect(host.state.committed?.revision).toBe("1");

    requireSuccess(host.restart(2n));
    expect(host.state).toMatchObject({
      committed: null,
      phase: "new",
      sessionGeneration: "2",
    });
    const disposed = requireSuccess(host.dispose());
    const repeatedDispose = requireSuccess(host.dispose());
    expect(disposed.alreadyClosed).toBe(false);
    expect(repeatedDispose.alreadyClosed).toBe(true);
    expect(host.state).toMatchObject({ disposed: true, phase: "closed" });
    expect(requireError(host.restart(3n)).code).toBe("SYTUI_HOST_DISPOSED");
  });
});
