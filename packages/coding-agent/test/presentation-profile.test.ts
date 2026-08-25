import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RenderContext, type RenderedRegion, visibleWidth } from "@synthryn/sypi-tui";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  COLOR_VISION_FILTERS,
  PRESENTATION_COLOR_DEPTHS,
  PRESENTATION_FONTS,
  PRESENTATION_ROLES,
  PresentationProfileController,
  PresentationProfileStore,
  presentationAccessibilityFacts,
  presentationGlyphs,
  presentationSemanticCues,
  recommendPresentationProfile,
  renderPresentationProfileSummary,
  type PresentationPalette,
  type PresentationSelection,
} from "../src/modes/interactive/theme/presentation-profile.ts";
import { PresentationProfileSelectorComponent } from "../src/modes/interactive/components/presentation-profile-selector.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

let root: string;
let agentDir: string;
let cwd: string;

const selection: PresentationSelection = {
  font: "enhanced",
  motion: "none",
  contrast: "high",
  colorVision: "deuteranopia",
};

const accessiblePalette: PresentationPalette = {
  focus: {
    foreground: { red: 255, green: 255, blue: 255 },
    background: { red: 0, green: 0, blue: 0 },
  },
  selection: {
    foreground: { red: 255, green: 255, blue: 255 },
    background: { red: 0, green: 0, blue: 0 },
  },
  success: {
    foreground: { red: 255, green: 255, blue: 255 },
    background: { red: 0, green: 0, blue: 0 },
  },
  warning: {
    foreground: { red: 255, green: 255, blue: 255 },
    background: { red: 0, green: 0, blue: 0 },
  },
  error: {
    foreground: { red: 255, green: 255, blue: 255 },
    background: { red: 0, green: 0, blue: 0 },
  },
  "diff-added": {
    foreground: { red: 255, green: 255, blue: 255 },
    background: { red: 0, green: 0, blue: 0 },
  },
  "diff-removed": {
    foreground: { red: 255, green: 255, blue: 255 },
    background: { red: 0, green: 0, blue: 0 },
  },
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sypi-presentation-profile-"));
  agentDir = join(root, "state");
  cwd = join(root, "project");
  mkdirSync(join(agentDir, "profiles"), { recursive: true });
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(agentDir, "profiles", "trusted.json"), "{}\n");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function store(): PresentationProfileStore {
  return new PresentationProfileStore({ cwd, agentDir, projectTrusted: false });
}

function pointerContext(regions: RenderedRegion[]): RenderContext {
  const current: RenderContext = {
    publish: (region) => regions.push(region),
    offset: () => current,
  };
  return current;
}

describe("presentation glyph profiles", () => {
  it("provides visible fallback cues for every semantic state", () => {
    for (const profile of PRESENTATION_FONTS) {
      const glyphs = presentationGlyphs(profile);
      const cues = presentationSemanticCues(profile);
      for (const role of PRESENTATION_ROLES) {
        expect(glyphs[role].glyph.length).toBeGreaterThan(0);
        expect(glyphs[role].fallback).toMatch(/^[ -~]$/u);
        expect(cues[role]).toMatchObject({ text: expect.any(String), position: "prefix" });
        expect(cues[role].border.length).toBeGreaterThan(0);
      }
    }
  });
});

describe("presentation accessibility facts", () => {
  it("checks every role after truecolor, 256-color, and 16-color resolution", () => {
    for (const colorVision of COLOR_VISION_FILTERS) {
      const facts = presentationAccessibilityFacts(
        { ...selection, colorVision },
        accessiblePalette,
      );
      expect(facts.map((fact) => fact.depth)).toEqual(PRESENTATION_COLOR_DEPTHS);
      for (const fact of facts) {
        expect(fact.passed).toBe(true);
        expect(fact.roles.map((role) => role.role)).toEqual(PRESENTATION_ROLES);
        expect(
          fact.roles.every((role) => role.cue.text.length > 0 && role.cue.border.length > 0),
        ).toBe(true);
        expect(fact.statePairs).toHaveLength(
          (PRESENTATION_ROLES.length * (PRESENTATION_ROLES.length - 1)) / 2,
        );
        expect(fact.statePairs.every((pair) => pair.passed && pair.nonColorCuesDistinct)).toBe(
          true,
        );
      }
    }
  });

  it("records color-vision collisions while preserving explicit non-color state cues", () => {
    const facts = presentationAccessibilityFacts(selection, accessiblePalette);
    for (const fact of facts) {
      expect(
        fact.statePairs.every((pair) => !pair.colorVisionSeparated && pair.nonColorCuesDistinct),
      ).toBe(true);
      expect(fact.passed).toBe(true);
    }
  });

  it("reports contrast failures without allowing color-only semantic states", () => {
    const inaccessible: PresentationPalette = {
      ...accessiblePalette,
      error: {
        foreground: { red: 16, green: 16, blue: 16 },
        background: { red: 0, green: 0, blue: 0 },
      },
    };
    const facts = presentationAccessibilityFacts(selection, inaccessible);
    expect(
      facts.some((fact) => fact.roles.some((role) => role.role === "error" && !role.passed)),
    ).toBe(true);
  });
});

describe("presentation profile state", () => {
  it("recommends from terminal capabilities without persisting a selection", () => {
    const recommendation = recommendPresentationProfile({
      colorDepth: "256color",
      unicode: true,
      enhancedGlyphs: false,
      reducedMotion: true,
    });
    expect(recommendation.selection).toEqual({
      font: "unicode",
      motion: "reduced",
      contrast: "standard",
      colorVision: "none",
    });
    expect(existsSync(store().path)).toBe(false);
  });

  it("accepts only accessible choices and restores accepted per-profile state", () => {
    const profileStore = store();
    const controller = new PresentationProfileController(profileStore, {
      colorDepth: "16color",
      unicode: false,
      enhancedGlyphs: false,
      reducedMotion: true,
    });
    controller.open();
    expect(controller.accept(selection, accessiblePalette).every((fact) => fact.passed)).toBe(true);
    expect(profileStore.readStored()).toEqual(selection);
    expect(store().resolve()).toEqual(selection);
  });

  it("migrates a legacy glyph and color-depth choice to a font preference", () => {
    const profileStore = store();
    writeFileSync(
      profileStore.path,
      JSON.stringify({
        version: 1,
        profiles: {
          trusted: {
            glyphs: "unicode",
            colorDepth: "256color",
            motion: "full",
            contrast: "standard",
            colorVision: "none",
          },
        },
        migrations: {},
      }),
    );
    expect(profileStore.resolve()).toEqual({
      font: "unicode",
      motion: "full",
      contrast: "standard",
      colorVision: "none",
    });
  });

  it("keeps settings unchanged on cancel, invalid acceptance, load failure, and disposal", () => {
    const profileStore = store();
    profileStore.write(selection);
    const original = readFileSync(profileStore.path, "utf-8");
    const controller = new PresentationProfileController(profileStore, {
      colorDepth: "truecolor",
      unicode: true,
      enhancedGlyphs: true,
      reducedMotion: false,
    });
    controller.open();
    controller.cancel();
    expect(readFileSync(profileStore.path, "utf-8")).toBe(original);
    expect(() =>
      controller.accept(selection, {
        ...accessiblePalette,
        focus: {
          foreground: { red: 0, green: 0, blue: 0 },
          background: { red: 0, green: 0, blue: 0 },
        },
      }),
    ).toThrow("presentation accessibility failed");
    expect(readFileSync(profileStore.path, "utf-8")).toBe(original);
    controller.dispose();
    expect(readFileSync(profileStore.path, "utf-8")).toBe(original);

    writeFileSync(profileStore.path, '{"version":1,"profiles":"invalid","migrations":{}}\n');
    const failed = new PresentationProfileController(store(), {
      colorDepth: "truecolor",
      unicode: true,
      enhancedGlyphs: true,
      reducedMotion: false,
    }).open();
    expect(failed.loadError).toBeInstanceOf(Error);
    expect(readFileSync(profileStore.path, "utf-8")).toBe(
      '{"version":1,"profiles":"invalid","migrations":{}}\n',
    );
  });
});

describe("presentation profile input parity", () => {
  beforeEach(() => initTheme("dark"));

  it.each([20, 80, 160])(
    "saves through equal keyboard and pointer actions at %i columns",
    (width) => {
      let keyboardDone = 0;
      const keyboardStore = store();
      const keyboard = new PresentationProfileSelectorComponent({
        controller: new PresentationProfileController(keyboardStore, {
          colorDepth: "16color",
          unicode: false,
          enhancedGlyphs: false,
          reducedMotion: true,
        }),
        palette: accessiblePalette,
        onDone: () => keyboardDone++,
        onError: (error) => {
          throw error;
        },
      });
      for (let index = 0; index < 4; index++) keyboard.handleInput("\u001b[B");
      keyboard.handleInput("\r");
      const keyboardSaved = keyboardStore.readStored();
      expect(keyboardDone).toBe(1);

      let pointerDone = 0;
      const pointerStore = store();
      const pointer = new PresentationProfileSelectorComponent({
        controller: new PresentationProfileController(pointerStore, {
          colorDepth: "16color",
          unicode: false,
          enhancedGlyphs: false,
          reducedMotion: true,
        }),
        palette: accessiblePalette,
        onDone: () => pointerDone++,
        onError: (error) => {
          throw error;
        },
      });
      const regions: RenderedRegion[] = [];
      const lines = pointer.render(width, pointerContext(regions));
      expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
      const save = regions.find((region) => region.id === "settings-item-save");
      expect(save).toBeDefined();
      save?.handlePointer({ kind: "activate", column: 0, row: 0 });
      expect(pointerDone).toBe(1);
      expect(pointerStore.readStored()).toEqual(keyboardSaved);
    },
  );

  it("shows a font preference but keeps color depth as a terminal capability", () => {
    const selector = new PresentationProfileSelectorComponent({
      controller: new PresentationProfileController(store(), {
        colorDepth: "16color",
        unicode: false,
        enhancedGlyphs: false,
        reducedMotion: true,
      }),
      palette: accessiblePalette,
      onDone: () => {},
      onError: (error) => {
        throw error;
      },
    });
    const rendered = selector.render(80).join("\n");
    expect(rendered).toContain("font");
    expect(rendered).not.toMatch(/color depth/iu);
  });

  it("keeps every profile row visible in the narrow CLI viewport", () => {
    const selector = new PresentationProfileSelectorComponent({
      controller: new PresentationProfileController(store(), {
        colorDepth: "16color",
        unicode: false,
        enhancedGlyphs: false,
        reducedMotion: true,
      }),
      palette: accessiblePalette,
      onDone: () => {},
      onError: (error) => {
        throw error;
      },
    });
    const lines = selector.renderViewport(20, 8);
    const rendered = lines.join("\n");
    expect(rendered).toContain("font");
    expect(rendered).toContain("color vision");
    expect(lines).toHaveLength(8);
    expect(lines.every((line) => visibleWidth(line) <= 20)).toBe(true);
  });
});

describe("presentation summary", () => {
  it("keeps current choice, recommendation, facts, acceptance, and cancellation visible at 20 columns", () => {
    const profileStore = store();
    const controller = new PresentationProfileController(profileStore, {
      colorDepth: "truecolor",
      unicode: true,
      enhancedGlyphs: true,
      reducedMotion: false,
    });
    const state = controller.open();
    const lines = renderPresentationProfileSummary(
      state,
      presentationAccessibilityFacts(selection, accessiblePalette),
      20,
    );
    expect(lines).toEqual(
      expect.arrayContaining([
        "font portable",
        "recommend enhanced",
        "a11y checked",
        "enter accept",
        "esc cancel",
      ]),
    );
    expect(lines.every((line) => line.length <= 20)).toBe(true);
  });
});
