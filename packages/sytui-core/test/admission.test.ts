import canonicalValues from "../../../spec/sytui/canonical-values.json" with { type: "json" };
import type { ContractError, ContractResult } from "@sytui/spec";
import { describe, expect, it } from "vitest";

import { createSemanticHost } from "../src/index.ts";

const sceneCase = canonicalValues.cases.find((entry) => entry.schemaId === "SceneSnapshot");
if (sceneCase === undefined) throw new Error("canonical SceneSnapshot fixture is missing");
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

function requireError(result: ContractResult<unknown>): ContractError {
  if (result.ok || result.error === undefined) throw new Error("expected a typed failure");
  return result.error;
}

function requireSuccess<Value>(result: ContractResult<Value>): Value {
  if (!result.ok) throw new Error(`unexpected admission failure: ${result.error.code}`);
  return result.value;
}

describe("SyTUI semantic admission", () => {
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
