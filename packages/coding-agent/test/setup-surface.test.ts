import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  SETUP_SURFACE_PRESENTATION_MATRIX,
  SetupSurface,
  renderSetupSurface,
  setupSurfaceActionForInput,
} from "../src/core/setup-surface.ts";
import { SetupLifecycle } from "../src/core/setup-lifecycle.ts";

const roots: string[] = [];

function create(): SetupSurface {
  const root = mkdtempSync(join(tmpdir(), "sypi-setup-surface-"));
  roots.push(root);
  return new SetupSurface({ lifecycle: new SetupLifecycle(root) });
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("setup surface", () => {
  it("composes every setup scene over the lifecycle", () => {
    const surface = create();
    expect(surface.snapshot().scene).toBe("connection");
    for (const scene of [
      "connection",
      "authentication",
      "model",
      "appearance",
      "defaults",
    ] as const) {
      expect(surface.snapshot().scene).toBe(scene);
      surface.apply("confirm");
    }
    expect(surface.snapshot()).toMatchObject({
      scene: "receipt",
      completed: ["connection", "authentication", "model", "appearance", "defaults"],
    });
  });

  it("requires a confirmation before skip and leaves navigation reversible", () => {
    const surface = create();
    surface.apply("skip");
    expect(surface.snapshot().skipConfirmation).toBe(true);
    surface.apply("back");
    expect(surface.snapshot().skipConfirmation).toBe(false);
    surface.apply("skip");
    surface.apply("confirm");
    expect(surface.snapshot().completed).toEqual([]);
  });

  it("maps keyboard, pointer, wheel, hover, and shift-click selection safely", () => {
    expect(setupSurfaceActionForInput({ kind: "keyboard", key: "enter" })).toBe("confirm");
    expect(
      setupSurfaceActionForInput({ kind: "pointer", action: "press", target: "confirm" }),
    ).toBe("confirm");
    expect(setupSurfaceActionForInput({ kind: "keyboard", key: "escape" })).toBe("back");
    expect(setupSurfaceActionForInput({ kind: "pointer", action: "press", target: "back" })).toBe(
      "back",
    );
    expect(setupSurfaceActionForInput({ kind: "keyboard", key: "r" })).toBe("retry");
    expect(setupSurfaceActionForInput({ kind: "pointer", action: "press", target: "retry" })).toBe(
      "retry",
    );
    expect(setupSurfaceActionForInput({ kind: "pointer", action: "wheel", delta: -1 })).toBe(
      "previous",
    );
    expect(setupSurfaceActionForInput({ kind: "pointer", action: "wheel", delta: 1 })).toBe("next");
    expect(setupSurfaceActionForInput({ kind: "pointer", action: "move", target: "next" })).toBe(
      "next",
    );
    expect(
      setupSurfaceActionForInput({
        kind: "pointer",
        action: "press",
        target: "confirm",
        shiftKey: true,
      }),
    ).toBe("none");
  });

  it("renders compact, regular, and detailed usable surfaces for all motion/color modes", () => {
    const surface = create();
    const snapshot = surface.snapshot();
    for (const width of SETUP_SURFACE_PRESENTATION_MATRIX.widths) {
      for (const motion of SETUP_SURFACE_PRESENTATION_MATRIX.motion) {
        for (const colorDepth of SETUP_SURFACE_PRESENTATION_MATRIX.colorDepth) {
          const lines = renderSetupSurface(snapshot, { width, motion, colorDepth });
          expect(lines.length).toBeGreaterThan(0);
        }
      }
    }
    for (const motion of SETUP_SURFACE_PRESENTATION_MATRIX.motion) {
      for (const colorDepth of SETUP_SURFACE_PRESENTATION_MATRIX.colorDepth) {
        expect(renderSetupSurface(snapshot, { width: 20, motion, colorDepth })).toEqual([
          "Connection",
          "step 1/6",
          "back  skip  confirm",
        ]);
      }
    }
    for (const width of SETUP_SURFACE_PRESENTATION_MATRIX.widths) {
      for (const motion of SETUP_SURFACE_PRESENTATION_MATRIX.motion) {
        expect(
          renderSetupSurface(snapshot, { width, motion, colorDepth: "none" }).join("\n"),
        ).not.toContain("\u001B[");
      }
    }
  });

  it("keeps startup free of the retired extension trigger", () => {
    const manifestPath = new URL(
      "../../../dist/bundled-extensions/package.json",
      import.meta.url,
    );
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      readonly sypi: { readonly extensions: readonly string[] };
    };
    expect(manifest.sypi.extensions).not.toContain("sypi-onboarding/index.ts");
    expect(existsSync(new URL("../../../extensions/sypi-onboarding", import.meta.url))).toBe(false);
  });
});
