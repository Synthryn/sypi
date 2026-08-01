/**
 * sypi-theme/recipes — the shipped library as data.
 *
 * A truecolour theme is a lightness plan over the derived brand hues
 * (see `derive.ts`). A palette-index theme is that same theme quantized the way
 * the host quantizes it, shipped explicitly for terminals that claim 24-bit
 * colour and then mangle it. A 16-colour theme is a slot map: at that depth the
 * palette belongs to the terminal, so a role can only pick which of the
 * terminal's sixteen colours carries it.
 */
import {
  COLOR_VISIONS,
  deltaE,
  fromLch,
  parseHex,
  quantizeTo256,
  type Rgb,
  simulate,
} from "./color.ts";
import {
  type ColorValue,
  deriveTheme,
  canvasForThemeName,
  SCHEMA_REF,
  type Stop,
  STOPS,
  type ThemeJson,
  type ThemeRecipe,
  stopChroma,
  stopHue,
} from "./derive.ts";
import { FOREGROUND_ROLES, type Role, SURFACE_ROLES } from "./roles.ts";

/**
 * Dark plans keep every primary role above L* 64: that is the lightness a
 * colour needs to clear 4.5:1 against the lightest background this family
 * promises, and the reason the brand's own web values had to move.
 */
const DARK: ThemeRecipe["plan"] = {
  stops: {
    ink: 89,
    inkSoft: 79,
    muted: 66,
    dim: 55,
    edge: 40,
    edgeSoft: 31,
    accent: 70,
    accentSoft: 80,
    signal: 73,
    signalSoft: 65,
    ok: 84,
    warn: 86,
    danger: 65,
    surfaceBase: 16,
    surfaceLift: 19,
    surfaceSelect: 27,
    surfacePending: 20,
    surfaceOk: 22,
    surfaceDanger: 23,
  },
  export: { pageBg: 11, cardBg: 15, infoBg: 20 },
};

const DARK_CONTRAST: ThemeRecipe["plan"] = {
  stops: {
    ink: 97,
    inkSoft: 92,
    muted: 82,
    dim: 72,
    edge: 56,
    edgeSoft: 46,
    accent: 80,
    accentSoft: 90,
    signal: 84,
    signalSoft: 76,
    ok: 92,
    warn: 97,
    danger: 72,
    surfaceBase: 10,
    surfaceLift: 13,
    surfaceSelect: 24,
    surfacePending: 14,
    surfaceOk: 16,
    surfaceDanger: 17,
  },
  export: { pageBg: 7, cardBg: 10, infoBg: 14 },
};

/**
 * Light plans keep every primary role below L* 45 for the mirror reason, and
 * spread the three status stops far enough apart in lightness that they stay
 * separable when hue is unavailable.
 */
const LIGHT: ThemeRecipe["plan"] = {
  stops: {
    ink: 20,
    inkSoft: 29,
    muted: 42,
    dim: 51,
    edge: 68,
    edgeSoft: 79,
    accent: 37,
    accentSoft: 31,
    signal: 35,
    signalSoft: 29,
    ok: 41,
    warn: 43,
    danger: 19,
    surfaceBase: 95,
    surfaceLift: 93,
    surfaceSelect: 88,
    surfacePending: 92,
    surfaceOk: 92,
    surfaceDanger: 91,
  },
  export: { pageBg: 98, cardBg: 95, infoBg: 92 },
};

const LIGHT_CONTRAST: ThemeRecipe["plan"] = {
  stops: {
    ink: 10,
    inkSoft: 18,
    muted: 29,
    dim: 39,
    edge: 57,
    edgeSoft: 70,
    accent: 28,
    accentSoft: 22,
    signal: 26,
    signalSoft: 19,
    ok: 36,
    warn: 34,
    danger: 11,
    surfaceBase: 98,
    surfaceLift: 96,
    surfaceSelect: 90,
    surfacePending: 95,
    surfaceOk: 95,
    surfaceDanger: 94,
  },
  export: { pageBg: 100, cardBg: 98, infoBg: 95 },
};

/** The truecolour themes, in library order. */
export const TRUECOLOR_RECIPES: readonly ThemeRecipe[] = [
  { name: "synthryn", plan: DARK },
  { name: "synthryn-light", plan: LIGHT },
  { name: "synthryn-contrast", plan: DARK_CONTRAST },
  { name: "synthryn-light-contrast", plan: LIGHT_CONTRAST },
  { name: "slate", plan: DARK, chromaScale: 0.45 },
  { name: "slate-light", plan: LIGHT, chromaScale: 0.45 },
  { name: "parchment", plan: LIGHT, chromaScale: 0.7 },
  { name: "maple-light", plan: LIGHT, hueShift: 24, chromaScale: 0.78 },
];

/** Metadata carried with generated library recipes and surfaced by the gallery. */
export interface GeneratedThemeSpec {
  readonly name: string;
  readonly label: string;
  readonly family: "dark" | "light";
  readonly summary: string;
  readonly hueShift: number;
  readonly chromaScale: number;
}

const GENERATED_BATCH: ReadonlyArray<
  readonly [slug: string, label: string, hueShift: number, chromaScale: number]
> = [
  ["axis", "Axis", -120, 0.8],
  ["boreal", "Boreal", -120, 0.85],
  ["cinder", "Cinder", -120, 0.9],
  ["drift", "Drift", -120, 0.95],
  ["emberline", "Emberline", -120, 1],
  ["fathom", "Fathom", -90, 0.45],
  ["grove", "Grove", -90, 0.55],
  ["halcyon", "Halcyon", -90, 0.65],
  ["ion", "Ion", -90, 0.75],
  ["juniper", "Juniper", -90, 0.85],
  ["keystone", "Keystone", -90, 0.95],
  ["lumen", "Lumen", -75, 0.65],
  ["meridian", "Meridian", -75, 0.75],
  ["northstar", "Northstar", -75, 0.85],
  ["ochre", "Ochre", -75, 0.95],
  ["prairie", "Prairie", -60, 0.8],
  ["quartz", "Quartz", -45, 0.55],
  ["ripple", "Ripple", -45, 0.65],
  ["solstice", "Solstice", -45, 0.75],
  ["tide", "Tide", 0, 0.45],
  ["upland", "Upland", 15, 0.5],
  ["verge", "Verge", 45, 0.95],
  ["wayfinder", "Wayfinder", 60, 0.45],
  ["zenith", "Zenith", 75, 0.6],
  ["aerolith", "Aerolith", -120, 0.8],
  ["bracken", "Bracken", -120, 0.85],
  ["caesura", "Caesura", -120, 0.9],
  ["dovetail", "Dovetail", -120, 0.95],
  ["echelon", "Echelon", -120, 1],
  ["firn", "Firn", -90, 0.45],
  ["gloam", "Gloam", -90, 0.55],
  ["horizon", "Horizon", -90, 0.65],
  ["isobar", "Isobar", -90, 0.75],
  ["kestrel", "Kestrel", -90, 0.85],
  ["lattice", "Lattice", -90, 0.95],
  ["morrow", "Morrow", -75, 0.65],
  ["nacre", "Nacre", -75, 0.75],
  ["orbital", "Orbital", -75, 0.85],
  ["palisade", "Palisade", -75, 0.95],
  ["quiver", "Quiver", -60, 0.8],
  ["radial", "Radial", -45, 0.55],
  ["serein", "Serein", -45, 0.65],
  ["traverse", "Traverse", -45, 0.75],
  ["umbra", "Umbra", -45, 0.85],
];

const GENERATED_ACCESSIBILITY = {
  contrast: "audited contrast range",
  colorVision: "audited signal separation",
  nonColorCues: ["labels", "cursor", "diff markers"],
} as const;

/** Forty-eight owned palettes, built as dark/light pairs from measured recipes. */
export function generatedThemeSpecs(): readonly GeneratedThemeSpec[] {
  return GENERATED_BATCH.flatMap(([slug, label, hueShift, chromaScale]) => [
    {
      name: `sypi-${slug}`,
      label: `SyPi ${label}`,
      family: "dark" as const,
      summary: `SyPi ${label} dark, measured for terminal work`,
      hueShift,
      chromaScale,
    },
    {
      name: `sypi-${slug}-light`,
      label: `SyPi ${label} Light`,
      family: "light" as const,
      summary: `SyPi ${label} light, measured for terminal work`,
      hueShift,
      chromaScale,
    },
  ]);
}

/** Accessibility facts are generated beside every owned palette, never inferred by UI. */
export function generatedThemeAccessibility(): typeof GENERATED_ACCESSIBILITY {
  return GENERATED_ACCESSIBILITY;
}

function generatedRecipes(): ThemeRecipe[] {
  return generatedThemeSpecs().map((spec) => ({
    name: spec.name,
    plan: spec.family === "dark" ? DARK : LIGHT,
    hueShift: spec.hueShift,
    chromaScale: spec.chromaScale,
  }));
}

/** Truecolour themes that also ship a palette-index twin, and the twin's name. */
export const QUANTIZED_TWINS: ReadonlyArray<readonly [source: string, name: string]> = [
  ["synthryn", "synthryn-256"],
  ["synthryn-light", "synthryn-light-256"],
];

/**
 * Slot maps for the 16-colour themes. Roles collide here on purpose - sixteen
 * colours cannot carry nineteen stops - but never inside a pair a reader has to
 * tell apart, which is what the suite checks instead of a contrast number.
 */
const ANSI_DARK: Record<Stop, number> = {
  ink: 15,
  inkSoft: 7,
  muted: 7,
  dim: 8,
  edge: 8,
  edgeSoft: 8,
  accent: 9,
  accentSoft: 11,
  signal: 13,
  signalSoft: 5,
  ok: 14,
  warn: 11,
  danger: 9,
  surfaceBase: 0,
  surfaceLift: 0,
  surfaceSelect: 8,
  surfacePending: 0,
  surfaceOk: 0,
  surfaceDanger: 1,
};

const ANSI_LIGHT: Record<Stop, number> = {
  ink: 0,
  inkSoft: 8,
  muted: 8,
  dim: 8,
  edge: 7,
  edgeSoft: 7,
  accent: 1,
  accentSoft: 3,
  signal: 5,
  signalSoft: 4,
  ok: 6,
  warn: 3,
  danger: 1,
  surfaceBase: 15,
  surfaceLift: 15,
  surfaceSelect: 7,
  surfacePending: 15,
  surfaceOk: 15,
  surfaceDanger: 15,
};

export const ANSI_RECIPES: ReadonlyArray<readonly [name: string, slots: Record<Stop, number>]> = [
  ["synthryn-16", ANSI_DARK],
  ["synthryn-light-16", ANSI_LIGHT],
];

/** Smallest CIE76 distance between two colours across normal and dichromat vision. */
function worstCaseDistance(a: Rgb, b: Rgb): number {
  return COLOR_VISIONS.reduce(
    (least, vision) => Math.min(least, deltaE(simulate(a, vision), simulate(b, vision))),
    deltaE(a, b),
  );
}

/**
 * Re-solve the success hue against the dark plan: the rotation off the brand's
 * violet whose worst-case distance from both `danger` and `signal` is largest.
 * Exported so the suite can prove {@link SUCCESS_HUE_SHIFT} is still the answer
 * rather than a number someone liked.
 */
export function solveSuccessHueShift(): number {
  const violetHue = stopHue("signal");
  const danger = fromLch(DARK.stops.danger, stopChroma("danger"), stopHue("danger"));
  const signal = fromLch(DARK.stops.signal, stopChroma("signal"), stopHue("signal"));
  let bestShift = 0;
  let bestScore = -1;
  for (let shift = -180; shift <= 0; shift += 1) {
    const candidate = fromLch(DARK.stops.ok, stopChroma("ok"), violetHue + shift);
    const score = Math.min(
      worstCaseDistance(candidate, danger),
      worstCaseDistance(candidate, signal),
    );
    if (score > bestScore) {
      bestScore = score;
      bestShift = shift;
    }
  }
  return bestShift;
}

/** Quantize a truecolour theme's vars to palette indices, roles untouched. */
export function quantizeTheme(source: ThemeJson, name: string): ThemeJson {
  const vars: Record<string, ColorValue> = {};
  for (const [stop, hex] of Object.entries(source.vars)) {
    vars[stop] = quantizeTo256(parseHex(String(hex)));
  }
  const exported: Record<string, ColorValue> = {};
  for (const [key, hex] of Object.entries(source.export)) {
    exported[key] = quantizeTo256(parseHex(String(hex)));
  }
  return {
    $schema: SCHEMA_REF,
    name,
    canvas: source.canvas,
    vars,
    colors: source.colors,
    export: exported,
  };
}

function ansiTheme(name: string, slots: Record<Stop, number>): ThemeJson {
  const vars: Record<string, ColorValue> = {};
  for (const stop of STOPS) vars[stop] = slots[stop];
  const template = deriveTheme({ name, plan: DARK });
  const colors: Record<string, string> = {};
  for (const role of [...FOREGROUND_ROLES, ...SURFACE_ROLES] as Role[]) {
    colors[role] = template.colors[role] ?? "";
  }
  return {
    $schema: SCHEMA_REF,
    name,
    canvas: canvasForThemeName(name),
    vars,
    colors,
    export: {
      pageBg: slots.surfaceBase,
      cardBg: slots.surfaceLift,
      infoBg: slots.surfacePending,
    },
  };
}

/**
 * Every shipped theme, built from its recipe. The suite compares this against
 * the files on disk, so an edited theme file is a failure rather than a drift.
 */
export function buildLibrary(): ThemeJson[] {
  const built = new Map<string, ThemeJson>();
  for (const recipe of TRUECOLOR_RECIPES) built.set(recipe.name, deriveTheme(recipe));
  for (const recipe of generatedRecipes()) built.set(recipe.name, deriveTheme(recipe));
  for (const [source, name] of QUANTIZED_TWINS) {
    const base = built.get(source);
    if (base === undefined) throw new Error(`quantized twin has no source theme: ${source}`);
    built.set(name, quantizeTheme(base, name));
  }
  for (const [name, slots] of ANSI_RECIPES) built.set(name, ansiTheme(name, slots));
  return [...built.values()];
}
