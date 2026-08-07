import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  SETUP_APPEARANCE_PRESENTATION_MATRIX,
  SetupAppearanceController,
  SetupAppearanceStore,
  glyphPreview,
  renderSetupAppearance,
  resolveGlyphRendering,
  setupAppearanceActionForInput,
} from "../src/core/setup-appearance.ts";
import { SetupLifecycle } from "../src/core/setup-lifecycle.ts";

const roots: string[] = [];

function create(): {
  readonly store: SetupAppearanceStore;
  readonly lifecycle: SetupLifecycle;
  readonly root: string;
} {
  const root = mkdtempSync(join(tmpdir(), "sypi-setup-appearance-"));
  roots.push(root);
  return {
    root,
    store: new SetupAppearanceStore(root, "synthryn"),
    lifecycle: new SetupLifecycle(root),
  };
}

function completeToAppearance(lifecycle: SetupLifecycle): void {
  lifecycle.resume();
  lifecycle.complete("connection");
  lifecycle.complete("authentication");
  lifecycle.complete("model");
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("setup appearance", () => {
  it("stages a reversible identity/policy/glyph preview and applies only SyPi global state", () => {
    const { store, lifecycle, root } = create();
    completeToAppearance(lifecycle);
    const controller = new SetupAppearanceController(store, lifecycle, {
      terminal: "known",
      unicode: true,
      enhanced: true,
    });

    expect(controller.open()).toEqual({
      identity: "synthryn",
      appearance: "system",
      glyphRendering: "auto",
    });
    expect(
      controller.preview({ identity: "maple", appearance: "dark", glyphRendering: "enhanced" }),
    ).toMatchObject({ resolved: "enhanced" });
    expect(store.read()).toEqual({
      identity: "synthryn",
      appearance: "system",
      glyphRendering: "auto",
    });
    expect(controller.cancel()).toEqual({
      identity: "synthryn",
      appearance: "system",
      glyphRendering: "auto",
    });
    controller.preview({ identity: "maple", appearance: "light", glyphRendering: "unicode" });
    expect(controller.apply()).toMatchObject({
      completed: ["connection", "authentication", "model", "appearance"],
      next: "defaults",
    });
    expect(store.read()).toEqual({
      identity: "maple",
      appearance: "light",
      glyphRendering: "unicode",
    });
    expect(existsSync(join(root, "appearance.json"))).toBe(true);
  });

  it("migrates only valid legacy presentation glyphs and reset returns to auto", () => {
    const { store } = create();
    writeFileSync(store.path, JSON.stringify({ version: 0, presentation: { glyphs: "enhanced" } }));

    expect(store.read()).toEqual({
      identity: "synthryn",
      appearance: "system",
      glyphRendering: "enhanced",
    });
    expect(store.migrateLegacy()).toEqual({
      identity: "synthryn",
      appearance: "system",
      glyphRendering: "enhanced",
    });
    expect(JSON.parse(readFileSync(store.path, "utf8"))).toEqual({
      version: 1,
      identity: "synthryn",
      appearance: "system",
      glyphRendering: "enhanced",
    });
    expect(store.resetGlyphRendering()).toEqual({
      identity: "synthryn",
      appearance: "system",
      glyphRendering: "auto",
    });
    expect(JSON.parse(readFileSync(store.path, "utf8"))).toEqual({
      version: 1,
      identity: "synthryn",
      appearance: "system",
    });
  });

  it("uses portable, width-safe glyphs for unknown or unsupported terminals", () => {
    expect(
      resolveGlyphRendering("enhanced", { terminal: "unknown", unicode: true, enhanced: true }),
    ).toBe("portable");
    expect(
      resolveGlyphRendering("unicode", { terminal: "known", unicode: false, enhanced: false }),
    ).toBe("portable");
    expect(
      glyphPreview("enhanced", { terminal: "unknown", unicode: true, enhanced: true }),
    ).toMatchObject({
      resolved: "portable",
      verification: "portable fallback active; verify in your terminal",
      lines: ["success +", "warning !", "error x", "selected *", "frame +---+"],
    });
  });

  it("renders complete keyboard/mouse-parity guidance at every required presentation capability", () => {
    expect(setupAppearanceActionForInput({ kind: "keyboard", key: "enter" })).toBe("apply");
    expect(setupAppearanceActionForInput({ kind: "pointer", target: "apply" })).toBe("apply");
    expect(setupAppearanceActionForInput({ kind: "keyboard", key: "r" })).toBe("reset");
    expect(setupAppearanceActionForInput({ kind: "pointer", target: "reset" })).toBe("reset");
    expect(setupAppearanceActionForInput({ kind: "keyboard", key: "escape" })).toBe("cancel");
    expect(setupAppearanceActionForInput({ kind: "pointer", target: "cancel" })).toBe("cancel");
    expect(setupAppearanceActionForInput({ kind: "keyboard", key: "?" })).toBe("help");
    expect(setupAppearanceActionForInput({ kind: "pointer", target: "help" })).toBe("help");
    expect(setupAppearanceActionForInput({ kind: "keyboard", key: "left" })).toBe("preview");
    expect(setupAppearanceActionForInput({ kind: "pointer", target: "preview" })).toBe("preview");
    const preference = {
      identity: "synthryn",
      appearance: "system" as const,
      glyphRendering: "auto" as const,
    };
    const capabilities = { terminal: "known" as const, unicode: true, enhanced: true };
    for (const width of SETUP_APPEARANCE_PRESENTATION_MATRIX.widths) {
      for (const motion of SETUP_APPEARANCE_PRESENTATION_MATRIX.motion) {
        for (const colorDepth of SETUP_APPEARANCE_PRESENTATION_MATRIX.colorDepth) {
          const lines = renderSetupAppearance(preference, capabilities, {
            width,
            motion,
            colorDepth,
          });
          expect(lines.length).toBeGreaterThan(0);
        }
      }
    }
    for (const motion of SETUP_APPEARANCE_PRESENTATION_MATRIX.motion) {
      for (const colorDepth of SETUP_APPEARANCE_PRESENTATION_MATRIX.colorDepth) {
        expect(
          renderSetupAppearance(preference, capabilities, { width: 20, motion, colorDepth }),
        ).toEqual(["appearance", "system enhanced", "success ✓", "enter apply  esc cancel"]);
      }
    }
    for (const width of SETUP_APPEARANCE_PRESENTATION_MATRIX.widths) {
      for (const motion of SETUP_APPEARANCE_PRESENTATION_MATRIX.motion) {
        expect(
          renderSetupAppearance(preference, capabilities, {
            width,
            motion,
            colorDepth: "none",
          }).join("\n"),
        ).not.toContain("\u001B[");
      }
    }
  });

  it("never produces font-control escape sequences or terminal configuration writes", () => {
    const preview = glyphPreview("enhanced", { terminal: "known", unicode: true, enhanced: true });
    const output = preview.lines.join("\n");
    expect(output).not.toContain("\u001B]");
    expect(output).not.toContain("OSC 50");
    expect(output).not.toContain("kitty");
  });
});
