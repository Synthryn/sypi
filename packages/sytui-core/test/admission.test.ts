import canonicalValues from "../../../spec/sytui/canonical-values.json" with { type: "json" };
import {
  SYTUI_CORE_REVISION,
  type ContractError,
  type ContractResult,
  type JsonValue,
} from "@sytui/spec";
import { describe, expect, it } from "vitest";

import { createSemanticHost } from "../src/index.ts";
import { collectSceneIdScopes } from "../src/scene-admission.ts";

const sceneCase = canonicalValues.cases.find((entry) => entry.schemaId === "SceneSnapshot");
if (sceneCase === undefined) throw new Error("canonical SceneSnapshot fixture is missing");

interface FixtureRecord {
  readonly [key: string]: unknown;
}

interface FixtureBinding extends FixtureRecord {
  readonly actionId: string;
}

interface FixtureNode extends FixtureRecord {
  readonly id: string;
  readonly children: readonly string[];
  readonly bindings: readonly FixtureBinding[];
  readonly portalTarget: string | null;
}

interface SceneFixture extends FixtureRecord {
  readonly nodes: readonly FixtureNode[];
}

function isRecord(value: unknown): value is FixtureRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFixtureBinding(value: unknown): value is FixtureBinding {
  return isRecord(value) && typeof value.actionId === "string";
}

function isFixtureNode(value: unknown): value is FixtureNode {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    Array.isArray(value.children) &&
    value.children.every((child) => typeof child === "string") &&
    Array.isArray(value.bindings) &&
    value.bindings.every(isFixtureBinding) &&
    (value.portalTarget === null || typeof value.portalTarget === "string")
  );
}

function isSceneFixture(value: unknown): value is SceneFixture {
  return isRecord(value) && Array.isArray(value.nodes) && value.nodes.every(isFixtureNode);
}

if (!isSceneFixture(sceneCase.value)) throw new Error("SceneSnapshot fixture is malformed");
const baseScene = sceneCase.value;

function sceneWith(
  changes: Readonly<{
    readonly baseRevision?: string | null;
    readonly revision?: string;
    readonly sessionGeneration?: string;
  }> = {},
) {
  return { ...baseScene, ...changes };
}

function sceneVariant(
  changes: Readonly<{
    readonly baseRevision?: string | null;
    readonly nodes?: readonly FixtureNode[];
    readonly revision?: string;
    readonly sessionGeneration?: string;
    readonly surfaces?: typeof baseScene.surfaces;
  }>,
) {
  return { ...baseScene, ...changes };
}

function reorderedNodes(): readonly FixtureNode[] {
  return baseScene.nodes.map((node) =>
    node.id === "1" ? { ...node, children: ["3", "2"] } : node,
  );
}

function removedNodes(): readonly FixtureNode[] {
  return baseScene.nodes
    .filter((node) => node.id !== "2")
    .map((node) => (node.id === "1" ? { ...node, children: ["3"] } : node));
}

function invalidPortalNodes(): readonly FixtureNode[] {
  return baseScene.nodes.map((node) => (node.id === "3" ? { ...node, portalTarget: "99" } : node));
}

function cycleNodes(): readonly FixtureNode[] {
  return baseScene.nodes.map((node) =>
    node.id === "1" ? { ...node, children: ["1", "3"] } : node,
  );
}

function danglingNodes(): readonly FixtureNode[] {
  return baseScene.nodes
    .filter((node) => node.id !== "4")
    .map((node) => (node.id === "1" ? { ...node, children: ["2", "3"] } : node));
}

function duplicateActionNodes(): readonly FixtureNode[] {
  const action = baseScene.nodes.find((node) => node.id === "2")?.bindings[0];
  if (action === undefined) throw new Error("action fixture is missing");
  return baseScene.nodes.map((node) => (node.id === "5" ? { ...node, bindings: [action] } : node));
}

function requireError(result: ContractResult<unknown>): ContractError {
  if (result.ok || result.error === undefined) throw new Error("expected a typed failure");
  return result.error;
}

function requireSuccess<Value>(result: ContractResult<Value>): Value {
  if (!result.ok) throw new Error(`unexpected admission failure: ${result.error.code}`);
  return result.value;
}

describe("SyTUI semantic admission", () => {
  it("accepts the current core revision and rejects a stale scene revision", () => {
    expect(baseScene.spec).toEqual({
      contractId: "sytui.core",
      revision: SYTUI_CORE_REVISION,
    });
    const accepted = requireSuccess(createSemanticHost(1n).replaceScene(baseScene));
    expect(accepted.value).toMatchObject({
      spec: { contractId: "sytui.core", revision: SYTUI_CORE_REVISION },
    });

    const stale = { ...baseScene, spec: { contractId: "sytui.core", revision: "0.2" } };
    const error = requireError(createSemanticHost(1n).replaceScene(stale));
    expect(error).toMatchObject({
      code: "SYTUI_SCHEMA_VALIDATION_FAILED",
      contractId: "sytui.core",
      contractRevision: SYTUI_CORE_REVISION,
    });
  });

  it("commits one immutable revision and advances the invalidation epoch", () => {
    const host = createSemanticHost(1n);
    const committed = requireSuccess(host.replaceScene(baseScene));

    expect(committed.revision).toBe(1n);
    expect(committed.sessionGeneration).toBe(1n);
    expect(committed.invalidationEpoch).toBe(1n);
    expect(host.state.committedRevision).toBe(1n);
    expect(host.state.invalidationEpoch).toBe(1n);
    expect(Object.isFrozen(host.state)).toBe(true);
    expect(Object.isFrozen(committed)).toBe(true);
    expect(Object.isFrozen(committed.value)).toBe(true);
  });

  it("canonicalizes equivalent object order to the same semantic hash", () => {
    const reordered = {
      nodes: baseScene.nodes,
      roots: baseScene.roots,
      surfaces: baseScene.surfaces,
      revision: baseScene.revision,
      baseRevision: baseScene.baseRevision,
      sessionGeneration: baseScene.sessionGeneration,
      spec: baseScene.spec,
    };
    const first = requireSuccess(createSemanticHost(1n).replaceScene(baseScene));
    const second = requireSuccess(createSemanticHost(1n).replaceScene(reordered));

    expect(second.semanticHash).toBe(first.semanticHash);
    expect(second.canonicalJson).toBe(first.canonicalJson);
  });

  it("rejects a stale session generation without mutating committed state", () => {
    const host = createSemanticHost(1n);
    const before = host.state;
    const error = requireError(host.replaceScene(sceneWith({ sessionGeneration: "2" })));

    expect(error.code).toBe("SYTUI_STALE_GENERATION");
    expect(error.class).toBe("stale-generation");
    expect(error.terminalOutcome).toBe("rejected");
    expect(error.retryability).toBe("after-correction");
    expect(host.state).toBe(before);
    expect(host.state.committed).toBeNull();
  });

  it("rejects an unknown critical field before mutation", () => {
    const host = createSemanticHost(1n);
    const before = host.state;
    const error = requireError(
      host.replaceScene({ ...baseScene, "future-critical": { required: true } }),
    );

    expect(error.code).toBe("SYTUI_SCHEMA_VALIDATION_FAILED");
    expect(error.terminalOutcome).toBe("rejected");
    expect(host.state).toBe(before);
  });

  it("rejects a base revision mismatch and preserves the prior revision", () => {
    const host = createSemanticHost(1n);
    requireSuccess(host.replaceScene(baseScene));
    const before = host.state;
    const error = requireError(host.replaceScene(sceneWith({ baseRevision: "9", revision: "2" })));

    expect(error.code).toBe("SYTUI_BASE_REVISION_MISMATCH");
    expect(error.class).toBe("stale-generation");
    expect(error.terminalOutcome).toBe("rejected");
    expect(host.state).toBe(before);
    expect(host.state.committedRevision).toBe(1n);
    expect(host.state.invalidationEpoch).toBe(1n);
  });

  it("requires strictly newer revisions after a successful commit", () => {
    const host = createSemanticHost(1n);
    requireSuccess(host.replaceScene(baseScene));
    const before = host.state;
    const error = requireError(host.replaceScene(sceneWith({ baseRevision: "1", revision: "1" })));

    expect(error.code).toBe("SYTUI_BASE_REVISION_MISMATCH");
    expect(host.state).toBe(before);
  });

  it("preserves keyed identity while allowing an ordered child reorder", () => {
    const host = createSemanticHost(1n);
    requireSuccess(host.replaceScene(baseScene));

    const committed = requireSuccess(
      host.replaceScene(
        sceneVariant({ baseRevision: "1", nodes: reorderedNodes(), revision: "2" }),
      ),
    );

    expect(committed.revision).toBe(2n);
    expect(committed.ids.nodeIds).toEqual(["1", "2", "3", "4", "5"]);
    expect(committed.semanticHash).not.toBe(
      requireSuccess(createSemanticHost(1n).replaceScene(baseScene)).semanticHash,
    );
  });

  it("rejects reuse of a removed node ID without mutating the committed scene", () => {
    const host = createSemanticHost(1n);
    requireSuccess(host.replaceScene(baseScene));
    requireSuccess(
      host.replaceScene(sceneVariant({ baseRevision: "1", nodes: removedNodes(), revision: "2" })),
    );
    const before = host.state;

    const error = requireError(
      host.replaceScene(
        sceneVariant({
          baseRevision: "2",
          nodes: baseScene.nodes,
          revision: "3",
        }),
      ),
    );

    expect(error.code).toBe("SYTUI_CROSS_REFERENCE_INVALID");
    expect(error.operation).toBe("scene.admit");
    expect(error.received).toContain("reused nodeIds ID 2");
    expect(host.state).toBe(before);
  });

  it("rejects a portal target outside the declared surface scope", () => {
    const host = createSemanticHost(1n);

    const error = requireError(host.replaceScene(sceneVariant({ nodes: invalidPortalNodes() })));

    expect(error.code).toBe("SYTUI_CROSS_REFERENCE_INVALID");
    expect(host.state.committed).toBeNull();
  });

  it("rejects cycles and dangling graph references before state mutation", () => {
    const cycleHost = createSemanticHost(1n);
    const cycleError = requireError(cycleHost.replaceScene(sceneVariant({ nodes: cycleNodes() })));

    const danglingHost = createSemanticHost(1n);
    const danglingError = requireError(
      danglingHost.replaceScene(sceneVariant({ nodes: danglingNodes() })),
    );

    expect(cycleError.code).toBe("SYTUI_GRAPH_CYCLE");
    expect(danglingError.code).toBe("SYTUI_CROSS_REFERENCE_INVALID");
    expect(cycleHost.state.committed).toBeNull();
    expect(danglingHost.state.committed).toBeNull();
  });

  it("rejects duplicate action IDs across semantic nodes", () => {
    const host = createSemanticHost(1n);

    const error = requireError(host.replaceScene(sceneVariant({ nodes: duplicateActionNodes() })));

    expect(error.code).toBe("SYTUI_CROSS_REFERENCE_INVALID");
    expect(host.state.committed).toBeNull();
  });

  it("keeps near-limit ID admission within a deterministic operation ceiling", () => {
    const idCount = 65_536;
    const ids = Array.from({ length: idCount }, (_, index) => String(idCount - index));
    const candidate: JsonValue = {
      nodes: ids.map((id) => ({ id, bindings: [{ actionId: id }] })),
      surfaces: ids.map((id) => ({ id })),
    };
    const ceiling = idCount * 64;
    let operations = 0;

    const admitted = requireSuccess(
      collectSceneIdScopes(candidate, {
        onOperation: () => {
          operations += 1;
        },
      }),
    );

    expect(admitted.surfaceIds[0]).toBe("1");
    expect(admitted.nodeIds.at(-1)).toBe(String(idCount));
    expect(admitted.actionIds).toEqual(admitted.nodeIds);
    expect(operations).toBeLessThanOrEqual(ceiling);
  });

  it("redacts secret-like unknown input from the returned failure", () => {
    const host = createSemanticHost(1n);
    const secret = "sk-live-secret-value";
    const result = host.replaceScene({ ...baseScene, "api-key": secret });
    const error = requireError(result);

    expect(error.terminalOutcome).toBe("rejected");
    expect(JSON.stringify(error)).not.toContain(secret);
    expect(JSON.stringify(error)).not.toContain("api-key");
  });
});
