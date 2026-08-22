import { describe, expect, it } from "vitest";
import { View } from "@sytui/jsx";

import {
  createRenderDiagnostic,
  renderComponent,
  serializeRenderDiagnostic,
  type ScenarioRunnerResult,
} from "../src/index.ts";

describe("current render diagnostics", () => {
  it("emits a bounded redacted artifact with stable hashes and optional metrics", () => {
    const renderer = renderComponent(
      () =>
        View({
          children: "private-render-text",
          id: 7n,
          semantics: { name: "private semantic name", role: "button" },
        }),
      { viewport: { columns: 24, rows: 6 } },
    );

    const artifact = createRenderDiagnostic(renderer.output, {
      metrics: {
        stages: {
          admission: 1,
          composition: 2,
          interaction: 3,
          layout: 4,
          unicode: 5,
        },
        totalMs: 15,
      },
    });

    expect(artifact.schema).toBe("sytui.render-diagnostic:0.1");
    expect(artifact.redacted).toBe(true);
    expect(artifact.viewport).toEqual({ columns: 24, rows: 6 });
    expect(artifact.metrics?.totalMs).toBe(15);
    expect(artifact.hashes.accessibility).toMatch(/^[a-f0-9]{64}$/u);
    expect(artifact.hashes.frame).toMatch(/^[a-f0-9]{64}$/u);
    expect(artifact.hashes.interaction).toMatch(/^[a-f0-9]{64}$/u);
    expect(artifact.hashes.layout).toMatch(/^[a-f0-9]{64}$/u);
    expect(artifact.hashes.scene).toMatch(/^[a-f0-9]{64}$/u);
    expect(artifact.hashes.semantic).toMatch(/^[a-f0-9]{64}$/u);
    expect(artifact.hashes.style).toMatch(/^[a-f0-9]{64}$/u);
    expect(JSON.stringify(artifact)).not.toContain("private-render-text");
    expect(JSON.stringify(artifact)).not.toContain("private semantic name");
    expect(artifact.artifactHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(Object.isFrozen(artifact)).toBe(true);
    expect(renderer.dispose().ok).toBe(true);
  });

  it("serializes canonically and refuses malformed render input", () => {
    const renderer = renderComponent(() => View({ children: "secret" }));
    const first = requireSuccess(serializeRenderDiagnostic(renderer.output));
    const second = requireSuccess(serializeRenderDiagnostic(renderer.output));
    expect(first).toBe(second);
    expect(first).not.toContain("secret");
    expect(first).toContain('"schema":"sytui.render-diagnostic:0.1"');

    const malformed = serializeRenderDiagnostic({});
    expect(malformed).toMatchObject({ ok: false, error: { code: "SYTUI_DIAGNOSTIC_INVALID" } });
    expect(renderer.dispose().ok).toBe(true);
  });
});

function requireSuccess<Value>(result: ScenarioRunnerResult<Value>): Value {
  if (!result.ok) throw new Error(`unexpected failure: ${result.error.code}`);
  return result.value;
}
