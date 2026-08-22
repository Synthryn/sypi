import { describe, expect, it } from "vitest";
import { SYTUI_CORE_REVISION } from "@sytui/spec";

import {
  ADAPTER_FIXTURE_CORPUS,
  createAdapterManifest,
  decideAdapterSupportLabel,
  runAdapterConformance,
  validateAdapterManifest,
  type AdapterConformanceAdapter,
  type AdapterFixture,
} from "../src/index.ts";

const fixture = ADAPTER_FIXTURE_CORPUS[0];

function manifest(
  adapterId: string,
  supportLabel: "supported" | "experimental" = "supported",
  overrides: Partial<Parameters<typeof createAdapterManifest>[0]> = {},
) {
  return createAdapterManifest({
    adapterId,
    adapterRevision: "0.1",
    artifactDigest: "a".repeat(64),
    artifactVersion: "0.1.0",
    fixtureIds: [fixture?.fixtureId ?? "adapter-shell-activate"],
    keyboardPointerParity: true,
    licenseExpression: "MIT",
    lifecycleTrace: true,
    packageId: `example/${adapterId}`,
    peerRange: "^1.0.0",
    publicImports: [`@sytui/${adapterId}`],
    supportLabel,
    ...overrides,
  });
}

function output(current: AdapterFixture = fixture) {
  return {
    scene: current.scene,
    accessibility: { focusedNodeId: "2", nodes: ["1", "2"] },
    cellFrame: { columns: current.viewport.columns, rows: current.viewport.rows, cells: [] },
    actions: current.actions.map((action) => ({
      actionId: action.actionId,
      commandId: action.commandId,
      keyboard: "completed" as const,
      pointer: "completed" as const,
    })),
    lifecycle: ["mount", "commit", "dispose"],
  };
}

function adapter(
  adapterId: string,
  supportLabel: "supported" | "experimental" = "supported",
): AdapterConformanceAdapter {
  return { manifest: manifest(adapterId, supportLabel), run: (current) => output(current) };
}

describe("SyTUI author and adapter test kit", () => {
  it("validates closed manifests and rejects stale, private, and malformed boundaries", () => {
    const valid = manifest("vue");
    expect(validateAdapterManifest(valid)).toMatchObject({
      ok: true,
      value: {
        adapterId: "vue",
        manifestRevision: "0.1",
        contractRevision: SYTUI_CORE_REVISION,
      },
    });
    expect(validateAdapterManifest({ ...valid, unknown: true })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_MANIFEST_MALFORMED" },
    });
    expect(validateAdapterManifest({ ...valid, manifestDigest: "b".repeat(64) })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_HASH_MISMATCH" },
    });
    const privateImport = manifest("vue", "supported", { publicImports: ["../src/private.ts"] });
    expect(validateAdapterManifest(privateImport)).toMatchObject({
      ok: false,
      error: { code: "SYTUI_MANIFEST_MALFORMED" },
    });
    expect(
      validateAdapterManifest(valid, { expectedArtifactDigest: "c".repeat(64) }),
    ).toMatchObject({ ok: false, error: { code: "SYTUI_HASH_MISMATCH" } });
  });

  it("makes support labels deterministic and keeps terminal claims separate", () => {
    const supported = decideAdapterSupportLabel({
      candidate: "supported",
      fixtureCount: 1,
      passedFixtureCount: 1,
      keyboardPointerParity: true,
      lifecycleParity: true,
      peerRangeMatched: true,
      publicBoundary: true,
    });
    expect(supported).toMatchObject({ label: "supported", claim: "adapter-conformance" });
    expect(supported.conditions).toContain(
      "physical terminal and native accessibility support are separate claims",
    );
    expect(
      decideAdapterSupportLabel({ ...supportedEvidence(), keyboardPointerParity: false }),
    ).toMatchObject({ label: "unsupported", claim: "not-supported" });
    expect(
      decideAdapterSupportLabel({ ...supportedEvidence(), peerRangeMatched: false }),
    ).toMatchObject({ label: "unavailable" });
  });

  it("replays paired keyboard/pointer fixtures and reports equal adapter artifacts", () => {
    const report = runAdapterConformance([adapter("vue"), adapter("solid", "experimental")]);
    expect(report).toMatchObject({
      ok: true,
      value: {
        kitRevision: "0.1",
        fixtureCount: 1,
        adapterCount: 2,
        passedFixtureCount: 1,
        equal: true,
        supportLabels: { vue: "supported", solid: "experimental" },
      },
    });
    const fixtureReport = requireReport(report).fixtures[0];
    expect(fixtureReport?.replay).toMatchObject({ outcome: "closed", outcomeMatches: true });
    expect(fixtureReport?.replay.evidence.find((entry) => entry.class === "adapter")).toMatchObject(
      {
        class: "adapter",
        status: "emitted",
      },
    );
    expect(fixtureReport?.adapters[0]?.actionParity).toBe(true);
    expect(fixture?.actions[0]?.keyboard.key).toBe("Enter");
    expect(fixture?.actions[0]?.pointer.gesture).toBe("activate");
  });

  it("localizes adapter equality failures without hiding a mismatch", () => {
    const mismatch: AdapterConformanceAdapter = {
      manifest: manifest("mismatch"),
      run: (current) => ({ ...output(current), accessibility: { focusedNodeId: "different" } }),
    };
    const report = runAdapterConformance([adapter("vue"), mismatch]);
    expect(report).toMatchObject({ ok: true, value: { equal: false, passedFixtureCount: 0 } });
    expect(requireReport(report).fixtures[0]?.differences).toEqual([
      expect.objectContaining({ adapterId: "mismatch", field: "accessibility" }),
    ]);
  });
});

function supportedEvidence() {
  return {
    candidate: "supported" as const,
    fixtureCount: 1,
    passedFixtureCount: 1,
    keyboardPointerParity: true,
    lifecycleParity: true,
    peerRangeMatched: true,
    publicBoundary: true,
  };
}

function requireReport(
  result: ReturnType<typeof runAdapterConformance>,
): Extract<typeof result, { readonly ok: true }>["value"] {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}
