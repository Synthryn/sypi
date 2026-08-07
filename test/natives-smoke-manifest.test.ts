import { describe, expect, it } from "vitest";
import {
  NATIVE_DEPENDENCIES,
  type NativeProbe,
} from "../packages/coding-agent/src/core/natives.ts";
import {
  assertBunNativeSmokeManifest,
  BUN_NATIVE_SMOKE_MANIFEST,
} from "../tooling/natives/smoke-manifest.ts";
import { runBunNativeSmoke } from "../tooling/natives/probe.ts";

function functionalProbes(): NativeProbe[] {
  return BUN_NATIVE_SMOKE_MANIFEST.map(({ id, exercised }) => ({ id, exercised, status: "ok" }));
}

describe("Bun native smoke manifest", () => {
  it("covers every registered native dependency with a functional operation", () => {
    expect(BUN_NATIVE_SMOKE_MANIFEST.map((entry) => entry.id)).toEqual(
      NATIVE_DEPENDENCIES.map((dependency) => dependency.id),
    );
    assertBunNativeSmokeManifest(functionalProbes());
  });

  it("rejects an import-only claim", () => {
    const probes = functionalProbes();
    const first = probes[0];
    if (first === undefined) throw new Error("fixture has no probes");
    probes[0] = { ...first, exercised: "imported the module" };
    expect(() => assertBunNativeSmokeManifest(probes)).toThrow(/must exercise/u);
  });

  it("runs an injected hermetic smoke roster before reporting runtime metadata", async () => {
    const report = await runBunNativeSmoke(async () => functionalProbes());
    expect(report.probes).toEqual(functionalProbes());
    expect(report.runtime).toMatch(/^(bun|node)$/u);
    expect(report.target).toMatch(/^[a-z0-9]+-[a-z0-9]+$/u);
  });
});
