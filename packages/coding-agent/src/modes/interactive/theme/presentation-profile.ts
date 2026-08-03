import type { MotionLevel } from "../../../core/tui/motion.ts";
import type { EffectiveProfileOptions } from "../../../core/profile.ts";
import { resolveEffectiveProfile } from "../../../core/profile.ts";
import { ProfileScopedState } from "../../../core/profile-state.ts";

/** The glyph repertoire supplied by the font configured in the terminal. */
export const PRESENTATION_FONTS = ["portable", "unicode", "enhanced"] as const;
export type PresentationFont = (typeof PRESENTATION_FONTS)[number];

export const PRESENTATION_COLOR_DEPTHS = ["truecolor", "256color", "16color"] as const;
export type PresentationColorDepth = (typeof PRESENTATION_COLOR_DEPTHS)[number];

export const COLOR_VISION_FILTERS = ["none", "protanopia", "deuteranopia", "tritanopia"] as const;
export type ColorVisionFilter = (typeof COLOR_VISION_FILTERS)[number];

export const PRESENTATION_ROLES = [
  "focus",
  "selection",
  "success",
  "warning",
  "error",
  "diff-added",
  "diff-removed",
] as const;
export type PresentationRole = (typeof PRESENTATION_ROLES)[number];

export interface PresentationSelection {
  /** This selects SyPi glyphs; the terminal still owns the actual font. */
  readonly font: PresentationFont;
  readonly motion: MotionLevel;
  readonly contrast: "standard" | "high";
  readonly colorVision: ColorVisionFilter;
}

export interface TerminalPresentationCapabilities {
  readonly colorDepth: PresentationColorDepth;
  readonly unicode: boolean;
  readonly enhancedGlyphs: boolean;
  readonly reducedMotion: boolean;
}

export interface PresentationGlyph {
  readonly glyph: string;
  readonly fallback: string;
}

export type PresentationGlyphSet = Readonly<Record<PresentationRole, PresentationGlyph>>;

export interface SemanticCue {
  readonly text: string;
  readonly position: "prefix" | "suffix";
  readonly border: "focus" | "selection" | "success" | "warning" | "error" | "diff";
  readonly glyph: PresentationGlyph;
}

export type PresentationSemanticCues = Readonly<Record<PresentationRole, SemanticCue>>;

export interface RgbColor {
  readonly red: number;
  readonly green: number;
  readonly blue: number;
}

export interface SemanticColorPair {
  readonly foreground: RgbColor;
  readonly background: RgbColor;
}

export type PresentationPalette = Readonly<Record<PresentationRole, SemanticColorPair>>;

export interface PresentationRoleFact {
  readonly role: PresentationRole;
  readonly contrast: number;
  readonly colorVisionDistance: number;
  readonly cue: SemanticCue;
  readonly passed: boolean;
}

export interface PresentationStatePairFact {
  readonly first: PresentationRole;
  readonly second: PresentationRole;
  readonly colorVisionDistance: number;
  readonly colorVisionSeparated: boolean;
  readonly nonColorCuesDistinct: boolean;
  readonly passed: boolean;
}

export interface PresentationAccessibilityFacts {
  readonly depth: PresentationColorDepth;
  readonly colorVision: ColorVisionFilter;
  readonly roles: readonly PresentationRoleFact[];
  readonly statePairs: readonly PresentationStatePairFact[];
  readonly passed: boolean;
}

export interface PresentationRecommendation {
  readonly selection: PresentationSelection;
  readonly reasons: readonly string[];
}

export interface PresentationOpenState {
  readonly current: PresentationSelection;
  readonly recommended: PresentationRecommendation;
  readonly loadError?: Error;
}

export const DEFAULT_PRESENTATION_SELECTION: PresentationSelection = {
  font: "portable",
  motion: "full",
  contrast: "high",
  colorVision: "none",
};

const GLYPHS: Readonly<Record<PresentationFont, PresentationGlyphSet>> = {
  portable: {
    focus: { glyph: ">", fallback: ">" },
    selection: { glyph: "*", fallback: "*" },
    success: { glyph: "+", fallback: "+" },
    warning: { glyph: "!", fallback: "!" },
    error: { glyph: "x", fallback: "x" },
    "diff-added": { glyph: "+", fallback: "+" },
    "diff-removed": { glyph: "-", fallback: "-" },
  },
  unicode: {
    focus: { glyph: "›", fallback: ">" },
    selection: { glyph: "•", fallback: "*" },
    success: { glyph: "✓", fallback: "+" },
    warning: { glyph: "!", fallback: "!" },
    error: { glyph: "×", fallback: "x" },
    "diff-added": { glyph: "+", fallback: "+" },
    "diff-removed": { glyph: "−", fallback: "-" },
  },
  enhanced: {
    focus: { glyph: "◆", fallback: ">" },
    selection: { glyph: "●", fallback: "*" },
    success: { glyph: "✓", fallback: "+" },
    warning: { glyph: "▲", fallback: "!" },
    error: { glyph: "✕", fallback: "x" },
    "diff-added": { glyph: "⊕", fallback: "+" },
    "diff-removed": { glyph: "⊖", fallback: "-" },
  },
};

const CUE_TEXT: Readonly<Record<PresentationRole, string>> = {
  focus: "focus",
  selection: "selected",
  success: "success",
  warning: "warning",
  error: "error",
  "diff-added": "added",
  "diff-removed": "removed",
};

const CUE_BORDER: Readonly<Record<PresentationRole, SemanticCue["border"]>> = {
  focus: "focus",
  selection: "selection",
  success: "success",
  warning: "warning",
  error: "error",
  "diff-added": "diff",
  "diff-removed": "diff",
};

const ANSI_16: readonly RgbColor[] = [
  { red: 0, green: 0, blue: 0 },
  { red: 128, green: 0, blue: 0 },
  { red: 0, green: 128, blue: 0 },
  { red: 128, green: 128, blue: 0 },
  { red: 0, green: 0, blue: 128 },
  { red: 128, green: 0, blue: 128 },
  { red: 0, green: 128, blue: 128 },
  { red: 192, green: 192, blue: 192 },
  { red: 128, green: 128, blue: 128 },
  { red: 255, green: 0, blue: 0 },
  { red: 0, green: 255, blue: 0 },
  { red: 255, green: 255, blue: 0 },
  { red: 0, green: 0, blue: 255 },
  { red: 255, green: 0, blue: 255 },
  { red: 0, green: 255, blue: 255 },
  { red: 255, green: 255, blue: 255 },
];

const CUBE = [0, 95, 135, 175, 215, 255] as const;

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function includes<T extends readonly string[]>(values: T, value: unknown): value is T[number] {
  return typeof value === "string" && values.includes(value);
}

function isMotionLevel(value: unknown): value is MotionLevel {
  return value === "full" || value === "reduced" || value === "none";
}

function decodeSelection(value: unknown): PresentationSelection | undefined {
  if (!isObject(value)) return undefined;
  const { font, glyphs, motion, contrast: contrastSetting, colorVision } = value;
  const selectedFont = font ?? glyphs;
  if (
    !includes(PRESENTATION_FONTS, selectedFont) ||
    !isMotionLevel(motion) ||
    (contrastSetting !== "standard" && contrastSetting !== "high") ||
    !includes(COLOR_VISION_FILTERS, colorVision)
  ) {
    return undefined;
  }
  return { font: selectedFont, motion, contrast: contrastSetting, colorVision };
}

function colorDistance(first: RgbColor, second: RgbColor): number {
  const red = first.red - second.red;
  const green = first.green - second.green;
  const blue = first.blue - second.blue;
  return Math.sqrt(red * red * 0.299 + green * green * 0.587 + blue * blue * 0.114);
}

function closest(color: RgbColor, palette: readonly RgbColor[]): RgbColor {
  const first = palette[0];
  if (first === undefined) return color;
  let result = first;
  let distance = colorDistance(color, result);
  for (const candidate of palette.slice(1)) {
    const nextDistance = colorDistance(color, candidate);
    if (nextDistance < distance) {
      result = candidate;
      distance = nextDistance;
    }
  }
  return result;
}

function nearestCube(value: number): number {
  let result: number = CUBE[0];
  for (const candidate of CUBE.slice(1)) {
    if (Math.abs(candidate - value) < Math.abs(result - value)) result = candidate;
  }
  return result;
}

function linearChannel(channel: number): number {
  const normalized = channel / 255;
  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

function luminance(color: RgbColor): number {
  return (
    0.2126 * linearChannel(color.red) +
    0.7152 * linearChannel(color.green) +
    0.0722 * linearChannel(color.blue)
  );
}

function contrast(first: RgbColor, second: RgbColor): number {
  const firstLuminance = luminance(first);
  const secondLuminance = luminance(second);
  return (
    (Math.max(firstLuminance, secondLuminance) + 0.05) /
    (Math.min(firstLuminance, secondLuminance) + 0.05)
  );
}

function colorVisionColor(color: RgbColor, filter: ColorVisionFilter): RgbColor {
  switch (filter) {
    case "none":
      return color;
    case "protanopia":
      return {
        red: 0.567 * color.red + 0.433 * color.green,
        green: 0.558 * color.red + 0.442 * color.green,
        blue: 0.242 * color.green + 0.758 * color.blue,
      };
    case "deuteranopia":
      return {
        red: 0.625 * color.red + 0.375 * color.green,
        green: 0.7 * color.red + 0.3 * color.green,
        blue: 0.3 * color.green + 0.7 * color.blue,
      };
    case "tritanopia":
      return {
        red: 0.95 * color.red + 0.05 * color.green,
        green: 0.433 * color.green + 0.567 * color.blue,
        blue: 0.475 * color.green + 0.525 * color.blue,
      };
  }
}

/** Resolve a source RGB color into terminal palette available at selected depth. */
export function resolvePresentationColor(color: RgbColor, depth: PresentationColorDepth): RgbColor {
  switch (depth) {
    case "truecolor":
      return color;
    case "256color":
      return {
        red: nearestCube(color.red),
        green: nearestCube(color.green),
        blue: nearestCube(color.blue),
      };
    case "16color":
      return closest(color, ANSI_16);
  }
}

/** Return width-safe glyph choices. Callers select fallback when terminal cannot render Unicode. */
export function presentationGlyphs(profile: PresentationFont): PresentationGlyphSet {
  return GLYPHS[profile];
}

/** Resolve a selected glyph to its portable fallback when terminal support is absent. */
export function resolvePresentationGlyph(
  profile: PresentationFont,
  role: PresentationRole,
  capabilities: Pick<TerminalPresentationCapabilities, "unicode" | "enhancedGlyphs">,
): string {
  const glyph = presentationGlyphs(profile)[role];
  if (profile === "portable") return glyph.glyph;
  if (!capabilities.unicode || (profile === "enhanced" && !capabilities.enhancedGlyphs)) {
    return glyph.fallback;
  }
  return glyph.glyph;
}

/** Semantic state always exposes a textual and border cue in addition to its color. */
export function presentationSemanticCues(
  profile: PresentationFont,
  capabilities: Pick<TerminalPresentationCapabilities, "unicode" | "enhancedGlyphs"> = {
    unicode: true,
    enhancedGlyphs: true,
  },
): PresentationSemanticCues {
  const glyphs = presentationGlyphs(profile);
  return Object.fromEntries(
    PRESENTATION_ROLES.map((role) => [
      role,
      {
        text: CUE_TEXT[role],
        position: "prefix",
        border: CUE_BORDER[role],
        glyph: { ...glyphs[role], glyph: resolvePresentationGlyph(profile, role, capabilities) },
      },
    ]),
  ) as PresentationSemanticCues;
}

/** Validate contrast, color-vision separation, and non-color cues after terminal palette resolution. */
export function presentationAccessibilityFacts(
  selection: PresentationSelection,
  palette: PresentationPalette,
): readonly PresentationAccessibilityFacts[] {
  const cues = presentationSemanticCues(selection.font);
  return PRESENTATION_COLOR_DEPTHS.map((depth) => {
    const roles = PRESENTATION_ROLES.map((role) => {
      const pair = palette[role];
      const foreground = resolvePresentationColor(pair.foreground, depth);
      const background = resolvePresentationColor(pair.background, depth);
      const ratio = contrast(foreground, background);
      const visionDistance = colorDistance(
        colorVisionColor(foreground, selection.colorVision),
        colorVisionColor(background, selection.colorVision),
      );
      const cue = cues[role];
      const passed =
        ratio >= 4.5 && visionDistance >= 24 && cue.text.length > 0 && cue.border.length > 0;
      return { role, contrast: ratio, colorVisionDistance: visionDistance, cue, passed };
    });
    const statePairs: PresentationStatePairFact[] = [];
    for (let firstIndex = 0; firstIndex < PRESENTATION_ROLES.length; firstIndex += 1) {
      const first = PRESENTATION_ROLES[firstIndex];
      if (first === undefined) continue;
      for (const second of PRESENTATION_ROLES.slice(firstIndex + 1)) {
        const firstForeground = colorVisionColor(
          resolvePresentationColor(palette[first].foreground, depth),
          selection.colorVision,
        );
        const secondForeground = colorVisionColor(
          resolvePresentationColor(palette[second].foreground, depth),
          selection.colorVision,
        );
        const colorVisionDistance = colorDistance(firstForeground, secondForeground);
        const firstCue = cues[first];
        const secondCue = cues[second];
        const nonColorCuesDistinct =
          firstCue.text !== secondCue.text ||
          firstCue.border !== secondCue.border ||
          firstCue.glyph.glyph !== secondCue.glyph.glyph;
        const colorVisionSeparated = colorVisionDistance >= 24;
        statePairs.push({
          first,
          second,
          colorVisionDistance,
          colorVisionSeparated,
          nonColorCuesDistinct,
          passed: colorVisionSeparated || nonColorCuesDistinct,
        });
      }
    }
    return {
      depth,
      colorVision: selection.colorVision,
      roles,
      statePairs,
      passed: roles.every((role) => role.passed) && statePairs.every((pair) => pair.passed),
    };
  });
}

/** Reject a selection whose semantic palette loses accessibility at any supported terminal depth. */
export function validatePresentationSelection(
  selection: PresentationSelection,
  palette: PresentationPalette,
): readonly PresentationAccessibilityFacts[] {
  const facts = presentationAccessibilityFacts(selection, palette);
  const failed = facts.find((fact) => !fact.passed);
  if (failed !== undefined) {
    const roles = failed.roles
      .filter((role) => !role.passed)
      .map((role) => role.role)
      .join(", ");
    throw new Error(`presentation accessibility failed for ${failed.depth}: ${roles}`);
  }
  return facts;
}

/** Recommend a compatible profile without storing or otherwise changing the active presentation. */
export function recommendPresentationProfile(
  capabilities: TerminalPresentationCapabilities,
): PresentationRecommendation {
  const font = capabilities.enhancedGlyphs
    ? "enhanced"
    : capabilities.unicode
      ? "unicode"
      : "portable";
  const selection: PresentationSelection = {
    font,
    motion: capabilities.reducedMotion ? "reduced" : "full",
    contrast: capabilities.colorDepth === "16color" ? "high" : "standard",
    colorVision: "none",
  };
  const reasons = [
    `terminal depth ${capabilities.colorDepth}`,
    font === "portable" ? "portable text fallback" : `${font} glyph support`,
    capabilities.reducedMotion ? "reduced motion requested" : "motion available",
  ];
  return { selection, reasons };
}

function profileDefault(options: EffectiveProfileOptions): PresentationSelection | undefined {
  return decodeSelection(resolveEffectiveProfile(options).body["presentation"]);
}

/** Per-profile durable presentation state. Stored values win over trusted profile defaults. */
export class PresentationProfileStore {
  readonly #options: EffectiveProfileOptions;
  readonly #state: ProfileScopedState<PresentationSelection>;

  constructor(options: EffectiveProfileOptions) {
    this.#options = { ...options };
    this.#state = new ProfileScopedState({
      ...options,
      domain: "presentation-profile",
      decode: decodeSelection,
    });
  }

  get path(): string {
    return this.#state.path;
  }

  readStored(): PresentationSelection | undefined {
    return this.#state.read();
  }

  resolve(): PresentationSelection {
    return this.readStored() ?? profileDefault(this.#options) ?? DEFAULT_PRESENTATION_SELECTION;
  }

  write(selection: PresentationSelection): void {
    if (decodeSelection(selection) === undefined) throw new Error("invalid presentation selection");
    this.#state.write(selection);
  }
}

/** Transaction-like presentation interaction. It writes only after explicit acceptance. */
export class PresentationProfileController {
  readonly #store: PresentationProfileStore;
  readonly #capabilities: TerminalPresentationCapabilities;
  #disposed = false;
  #opened: PresentationOpenState | undefined;

  constructor(store: PresentationProfileStore, capabilities: TerminalPresentationCapabilities) {
    this.#store = store;
    this.#capabilities = { ...capabilities };
  }

  open(): PresentationOpenState {
    if (this.#disposed) throw new Error("presentation profile controller disposed");
    if (this.#opened !== undefined) return this.#opened;
    const recommended = recommendPresentationProfile(this.#capabilities);
    try {
      this.#opened = { current: this.#store.resolve(), recommended };
    } catch (error: unknown) {
      const loadError = error instanceof Error ? error : new Error(String(error));
      this.#opened = { current: DEFAULT_PRESENTATION_SELECTION, recommended, loadError };
    }
    return this.#opened;
  }

  accept(
    selection: PresentationSelection,
    palette: PresentationPalette,
  ): readonly PresentationAccessibilityFacts[] {
    if (this.#disposed) throw new Error("presentation profile controller disposed");
    validatePresentationSelection(selection, palette);
    this.#store.write(selection);
    return presentationAccessibilityFacts(selection, palette);
  }

  cancel(): void {}

  dispose(): void {
    this.#disposed = true;
  }
}

/** Render compact, complete choice facts for a 20-column presentation surface. */
export function renderPresentationProfileSummary(
  state: PresentationOpenState,
  facts: readonly PresentationAccessibilityFacts[],
  columns: number,
): readonly string[] {
  const current = `font ${state.current.font}`;
  const recommended = `recommend ${state.recommended.selection.font}`;
  const accessible = facts.every((fact) => fact.passed) ? "a11y checked" : "a11y needs fix";
  const lines = ["presentation", current, recommended, accessible, "enter accept", "esc cancel"];
  return lines.map((line) =>
    columns >= 20 || line.length <= columns ? line : line.slice(0, columns),
  );
}
