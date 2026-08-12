/**
 * The shipped dark theme recipes.
 *
 * Each identity has its own terminal palette. The role map is shared so every
 * theme answers the same semantic vocabulary, while the stop values make the
 * identities visibly different instead of applying one hue shift repeatedly.
 */
import {
  COLOR_VISIONS,
  deltaE,
  fromLch,
  parseHex,
  quantizeTo256,
  simulate,
  toHex,
  toLch,
} from "./color.ts";
import {
  SCHEMA_REF,
  STOPS,
  stopChroma,
  stopHue,
  type LightnessPlan,
  type Stop,
  type ThemeJson,
} from "./derive.ts";
import { FOREGROUND_ROLES, SURFACE_ROLES, type Role } from "./roles.ts";

const DARK: LightnessPlan = {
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

interface PaletteSeed {
  readonly text: string;
  readonly textSoft: string;
  readonly muted: string;
  readonly dim: string;
  readonly edge: string;
  readonly edgeSoft: string;
  readonly accent: string;
  readonly accentSoft: string;
  readonly signal: string;
  readonly signalSoft: string;
  readonly ok: string;
  readonly warn: string;
  readonly danger: string;
  readonly surfaceBase: string;
  readonly surfaceLift: string;
  readonly surfaceSelect: string;
  readonly surfacePending: string;
  readonly surfaceOk: string;
  readonly surfaceDanger: string;
}

/** Keep each theme's background hue while making surfaces darker and quieter. */
function quietSurface(hex: string, lightnessScale: number, chromaScale: number): string {
  const { l, c, h } = toLch(parseHex(hex));
  return toHex(fromLch(l * lightnessScale, c * chromaScale, h));
}

function paletteFromSeed(seed: PaletteSeed): Readonly<Record<Stop, string>> {
  return {
    ink: seed.text,
    inkSoft: seed.textSoft,
    muted: seed.muted,
    dim: seed.dim,
    edge: seed.edge,
    edgeSoft: seed.edgeSoft,
    accent: seed.accent,
    accentSoft: seed.accentSoft,
    signal: seed.signal,
    signalSoft: seed.signalSoft,
    ok: seed.ok,
    warn: seed.warn,
    danger: seed.danger,
    surfaceBase: seed.surfaceBase,
    surfaceLift: quietSurface(seed.surfaceLift, 0.84, 0.72),
    surfaceSelect: quietSurface(seed.surfaceSelect, 0.8, 0.65),
    surfacePending: quietSurface(seed.surfacePending, 0.84, 0.72),
    surfaceOk: quietSurface(seed.surfaceOk, 0.82, 0.65),
    surfaceDanger: quietSurface(seed.surfaceDanger, 0.82, 0.65),
  };
}

/** Canonical dark translations of the published Synthryn brand tokens. */
const SYNTHRYN_BRAND = {
  ink: "#1B1840",
  indigo: "#4A4499",
  mist: "#8783C9",
  deep: "#2E2A6B",
  coral: "#E8623D",
  coralStrong: "#C24F2E",
  paper: "#F7F5F0",
  onDeepSoft: "#C7C3E6",
  onDeepFaint: "#8B86B8",
  hairlineDeep: "#4F4A8E",
} as const;

const SYNTHRYN: PaletteSeed = {
  text: SYNTHRYN_BRAND.paper,
  textSoft: SYNTHRYN_BRAND.onDeepSoft,
  muted: "#A8A4C6",
  dim: SYNTHRYN_BRAND.onDeepFaint,
  edge: SYNTHRYN_BRAND.hairlineDeep,
  edgeSoft: "#363267",
  accent: SYNTHRYN_BRAND.coral,
  accentSoft: "#FF9A73",
  signal: SYNTHRYN_BRAND.mist,
  signalSoft: "#A7A4E2",
  ok: "#79F2C0",
  warn: "#B7B0FF",
  danger: "#F97068",
  surfaceBase: SYNTHRYN_BRAND.ink,
  surfaceLift: SYNTHRYN_BRAND.deep,
  surfaceSelect: SYNTHRYN_BRAND.indigo,
  surfacePending: "#28245E",
  surfaceOk: "#193F3A",
  surfaceDanger: "#4C2630",
};

const SYNTHRYN_CONTRAST: PaletteSeed = {
  text: SYNTHRYN_BRAND.paper,
  textSoft: "#E6E1D6",
  muted: SYNTHRYN_BRAND.onDeepSoft,
  dim: "#A7A4E2",
  edge: SYNTHRYN_BRAND.mist,
  edgeSoft: SYNTHRYN_BRAND.indigo,
  accent: "#FF8A66",
  accentSoft: "#FFB39B",
  signal: "#B9B4FF",
  signalSoft: "#A7A4E2",
  ok: "#79F2C0",
  warn: "#D4BFFF",
  danger: "#FF6B6B",
  surfaceBase: "#11101D",
  surfaceLift: "#1D1931",
  surfaceSelect: "#3A3274",
  surfacePending: "#252044",
  surfaceOk: "#163A35",
  surfaceDanger: "#4A1F2A",
};

const MAPLE: PaletteSeed = {
  text: "#DFE1D5",
  textSoft: "#C3C5B5",
  muted: "#A99DAB",
  dim: "#8B808D",
  edge: "#68596B",
  edgeSoft: "#514553",
  accent: "#E59B52",
  accentSoft: "#F3BC8B",
  signal: "#CFA5D8",
  signalSoft: "#B891BA",
  ok: "#67E3EF",
  warn: "#E7B4F2",
  danger: "#EC805A",
  surfaceBase: "#302431",
  surfaceLift: "#3A283C",
  surfaceSelect: "#523653",
  surfacePending: "#3E293F",
  surfaceOk: "#0A3B3F",
  surfaceDanger: "#4F2F23",
};

const SLATE: PaletteSeed = {
  text: "#E6EDF3",
  textSoft: "#C9D1D9",
  muted: "#9AA4B2",
  dim: "#7C8798",
  edge: "#596579",
  edgeSoft: "#3E4654",
  accent: "#9AA7FF",
  accentSoft: "#BAC3FF",
  signal: "#6ED6FF",
  signalSoft: "#B79CFF",
  ok: "#6EE7F9",
  warn: "#C7B8FF",
  danger: "#F97068",
  surfaceBase: "#20232D",
  surfaceLift: "#292E3A",
  surfaceSelect: "#3A4660",
  surfacePending: "#2E3442",
  surfaceOk: "#203A35",
  surfaceDanger: "#442A35",
};

const DRACULA: PaletteSeed = {
  text: "#F8F8F2",
  textSoft: "#D7D7D2",
  muted: "#A6B2D9",
  dim: "#8F9AC0",
  edge: "#6272A4",
  edgeSoft: "#44475A",
  accent: "#FF79C6",
  accentSoft: "#FFB3DE",
  signal: "#8BE9FD",
  signalSoft: "#BD93F9",
  ok: "#79F2C0",
  warn: "#D7B8FF",
  danger: "#F97068",
  surfaceBase: "#282A36",
  surfaceLift: "#343746",
  surfaceSelect: "#44475A",
  surfacePending: "#343746",
  surfaceOk: "#1E4732",
  surfaceDanger: "#4A252D",
};

const ONE_DARK: PaletteSeed = {
  text: "#ABB2BF",
  textSoft: "#C8CCD4",
  muted: "#9DA5B4",
  dim: "#7F8794",
  edge: "#5C6370",
  edgeSoft: "#3E4451",
  accent: "#61AFEF",
  accentSoft: "#56B6C2",
  signal: "#C678DD",
  signalSoft: "#98C379",
  ok: "#56D4C9",
  warn: "#D7AFFF",
  danger: "#F97068",
  surfaceBase: "#282C34",
  surfaceLift: "#313640",
  surfaceSelect: "#3E4451",
  surfacePending: "#313640",
  surfaceOk: "#203B2B",
  surfaceDanger: "#48272C",
};

const GRUVBOX_DARK: PaletteSeed = {
  text: "#EBDBB2",
  textSoft: "#D5C4A1",
  muted: "#BDAE93",
  dim: "#A89984",
  edge: "#665C54",
  edgeSoft: "#504945",
  accent: "#FE8019",
  accentSoft: "#D3869B",
  signal: "#83A598",
  signalSoft: "#D3869B",
  ok: "#6EE7F9",
  warn: "#E6B5D8",
  danger: "#FF6B5B",
  surfaceBase: "#282828",
  surfaceLift: "#3C3836",
  surfaceSelect: "#504945",
  surfacePending: "#3C3836",
  surfaceOk: "#263B2A",
  surfaceDanger: "#4A2824",
};

const NORD: PaletteSeed = {
  text: "#D8DEE9",
  textSoft: "#E5E9F0",
  muted: "#B8C2D0",
  dim: "#A9B4C4",
  edge: "#4C566A",
  edgeSoft: "#434C5E",
  accent: "#88C0D0",
  accentSoft: "#81A1C1",
  signal: "#D8B4D0",
  signalSoft: "#9DCFE0",
  ok: "#6EE7F9",
  warn: "#D8B4D0",
  danger: "#FF6B6B",
  surfaceBase: "#2E3440",
  surfaceLift: "#3B4252",
  surfaceSelect: "#434C5E",
  surfacePending: "#3B4252",
  surfaceOk: "#2A3A32",
  surfaceDanger: "#432A32",
};

const TOKYO_NIGHT: PaletteSeed = {
  text: "#C0CAF5",
  textSoft: "#A9B1D6",
  muted: "#8B95B8",
  dim: "#7983A5",
  edge: "#565F89",
  edgeSoft: "#3B4261",
  accent: "#7AA2F7",
  accentSoft: "#7DCFFF",
  signal: "#BB9AF7",
  signalSoft: "#73DACA",
  ok: "#9ECE6A",
  warn: "#C7B8FF",
  danger: "#FF6B8A",
  surfaceBase: "#1A1B26",
  surfaceLift: "#24283B",
  surfaceSelect: "#33467C",
  surfacePending: "#292E42",
  surfaceOk: "#263A2C",
  surfaceDanger: "#482A36",
};

const CATPPUCCIN_MOCHA: PaletteSeed = {
  text: "#CDD6F4",
  textSoft: "#BAC2DE",
  muted: "#A6ADC8",
  dim: "#9399B2",
  edge: "#6C7086",
  edgeSoft: "#585B70",
  accent: "#CBA6F7",
  accentSoft: "#F5C2E7",
  signal: "#89B4FA",
  signalSoft: "#74C7EC",
  ok: "#6EE7F9",
  warn: "#DDBBFF",
  danger: "#F38BA8",
  surfaceBase: "#1E1E2E",
  surfaceLift: "#313244",
  surfaceSelect: "#45475A",
  surfacePending: "#313244",
  surfaceOk: "#24402F",
  surfaceDanger: "#482A39",
};

const ROSE_PINE: PaletteSeed = {
  text: "#E0DEF4",
  textSoft: "#C4C0D8",
  muted: "#A9A3C2",
  dim: "#908CAA",
  edge: "#6E6A86",
  edgeSoft: "#524F67",
  accent: "#EB6F92",
  accentSoft: "#9CCFD8",
  signal: "#C4A7E7",
  signalSoft: "#9CCFD8",
  ok: "#9CCFD8",
  warn: "#C4A7E7",
  danger: "#EB6F92",
  surfaceBase: "#191724",
  surfaceLift: "#1F1D2E",
  surfaceSelect: "#403D52",
  surfacePending: "#26233A",
  surfaceOk: "#203C3E",
  surfaceDanger: "#462835",
};

const SOLARIZED_DARK: PaletteSeed = {
  text: "#EEE8D5",
  textSoft: "#93A1A1",
  muted: "#839496",
  dim: "#657B83",
  edge: "#586E75",
  edgeSoft: "#3C5A60",
  accent: "#5AB0E8",
  accentSoft: "#2AA198",
  signal: "#A5A9FF",
  signalSoft: "#F06DB0",
  ok: "#5CE1E6",
  warn: "#FFB4E1",
  danger: "#FF6B6B",
  surfaceBase: "#002B36",
  surfaceLift: "#073642",
  surfaceSelect: "#0B4B59",
  surfacePending: "#073642",
  surfaceOk: "#173B35",
  surfaceDanger: "#4A292B",
};

const MONOKAI: PaletteSeed = {
  text: "#F8F8F2",
  textSoft: "#E6E6DF",
  muted: "#A8A89B",
  dim: "#96968A",
  edge: "#75715E",
  edgeSoft: "#5A594F",
  accent: "#FF4D89",
  accentSoft: "#FD971F",
  signal: "#66D9EF",
  signalSoft: "#AE81FF",
  ok: "#79F2C0",
  warn: "#C7A7FF",
  danger: "#FF6B7A",
  surfaceBase: "#272822",
  surfaceLift: "#3E3D32",
  surfaceSelect: "#49483E",
  surfacePending: "#3E3D32",
  surfaceOk: "#2C3F22",
  surfaceDanger: "#4A2635",
};

const GITHUB_DARK: PaletteSeed = {
  text: "#E6EDF3",
  textSoft: "#C9D1D9",
  muted: "#8B949E",
  dim: "#768390",
  edge: "#484F58",
  edgeSoft: "#30363D",
  accent: "#58A6FF",
  accentSoft: "#79C0FF",
  signal: "#BC8CFF",
  signalSoft: "#D2A8FF",
  ok: "#56D4C7",
  warn: "#D2A8FF",
  danger: "#FF6B6B",
  surfaceBase: "#0D1117",
  surfaceLift: "#161B22",
  surfaceSelect: "#21262D",
  surfacePending: "#161B22",
  surfaceOk: "#17321F",
  surfaceDanger: "#3D1F24",
};

const AYU_MIRAGE: PaletteSeed = {
  text: "#CBCCC6",
  textSoft: "#B8B9B0",
  muted: "#9DA5B2",
  dim: "#858B99",
  edge: "#5C6773",
  edgeSoft: "#3E4654",
  accent: "#FFAD66",
  accentSoft: "#73D0FF",
  signal: "#5CCFE6",
  signalSoft: "#D4BFFF",
  ok: "#95E6CB",
  warn: "#D4BFFF",
  danger: "#FF7B8A",
  surfaceBase: "#1F2430",
  surfaceLift: "#242936",
  surfaceSelect: "#33415C",
  surfacePending: "#2B3040",
  surfaceOk: "#2C3C2C",
  surfaceDanger: "#452A31",
};

interface PaletteRecipe {
  readonly name: string;
  readonly plan: LightnessPlan;
  readonly palette: Readonly<Record<Stop, string>>;
}

/** One role map for every identity; warning is not syntax or thinking text. */
const ROLE_STOPS: Readonly<Record<Role, Stop>> = {
  text: "ink",
  thinkingText: "dim",
  muted: "muted",
  dim: "dim",
  accent: "accent",
  border: "edge",
  borderAccent: "accent",
  borderMuted: "edgeSoft",
  success: "ok",
  error: "danger",
  warning: "warn",
  userMessageText: "ink",
  customMessageText: "ink",
  customMessageLabel: "signal",
  toolTitle: "inkSoft",
  toolOutput: "muted",
  mdHeading: "accent",
  mdLink: "signal",
  mdLinkUrl: "dim",
  mdCode: "accentSoft",
  mdCodeBlock: "inkSoft",
  mdCodeBlockBorder: "edgeSoft",
  mdQuote: "inkSoft",
  mdQuoteBorder: "edge",
  mdHr: "edgeSoft",
  mdListBullet: "accent",
  toolDiffAdded: "ok",
  toolDiffRemoved: "danger",
  toolDiffContext: "muted",
  syntaxComment: "dim",
  syntaxKeyword: "signal",
  syntaxFunction: "accentSoft",
  syntaxVariable: "ink",
  syntaxString: "ok",
  syntaxNumber: "accentSoft",
  syntaxType: "signalSoft",
  syntaxOperator: "inkSoft",
  syntaxPunctuation: "muted",
  thinkingOff: "edgeSoft",
  thinkingMinimal: "muted",
  thinkingLow: "signalSoft",
  thinkingMedium: "signal",
  thinkingHigh: "accent",
  thinkingXhigh: "accentSoft",
  thinkingMax: "danger",
  bashMode: "ok",
  selectedBg: "surfaceSelect",
  userMessageBg: "surfaceLift",
  customMessageBg: "surfaceBase",
  toolPendingBg: "surfacePending",
  toolSuccessBg: "surfaceOk",
  toolErrorBg: "surfaceDanger",
};

/** Familiar dark identities, authored as palettes rather than hue-shift clones. */
export const TRUECOLOR_RECIPES: readonly PaletteRecipe[] = [
  { name: "synthryn", plan: DARK, palette: paletteFromSeed(SYNTHRYN) },
  { name: "synthryn-contrast", plan: DARK, palette: paletteFromSeed(SYNTHRYN_CONTRAST) },
  { name: "maple", plan: DARK, palette: paletteFromSeed(MAPLE) },
  { name: "slate", plan: DARK, palette: paletteFromSeed(SLATE) },
  { name: "dracula", plan: DARK, palette: paletteFromSeed(DRACULA) },
  { name: "one-dark", plan: DARK, palette: paletteFromSeed(ONE_DARK) },
  { name: "gruvbox-dark", plan: DARK, palette: paletteFromSeed(GRUVBOX_DARK) },
  { name: "nord", plan: DARK, palette: paletteFromSeed(NORD) },
  { name: "tokyo-night", plan: DARK, palette: paletteFromSeed(TOKYO_NIGHT) },
  { name: "catppuccin-mocha", plan: DARK, palette: paletteFromSeed(CATPPUCCIN_MOCHA) },
  { name: "rose-pine", plan: DARK, palette: paletteFromSeed(ROSE_PINE) },
  { name: "solarized-dark", plan: DARK, palette: paletteFromSeed(SOLARIZED_DARK) },
  { name: "monokai", plan: DARK, palette: paletteFromSeed(MONOKAI) },
  { name: "github-dark", plan: DARK, palette: paletteFromSeed(GITHUB_DARK) },
  { name: "ayu-mirage", plan: DARK, palette: paletteFromSeed(AYU_MIRAGE) },
];

function rolesForPalette(): Record<string, string> {
  const colors: Record<string, string> = {};
  for (const role of [...FOREGROUND_ROLES, ...SURFACE_ROLES]) {
    colors[role] = ROLE_STOPS[role];
  }
  return colors;
}

function themeFromRecipe(recipe: PaletteRecipe): ThemeJson {
  const vars: Record<string, string> = {};
  for (const stop of STOPS) {
    const value = recipe.palette[stop];
    if (value === undefined) throw new Error(`${recipe.name} has no ${stop} stop`);
    vars[stop] = value;
  }
  return {
    $schema: SCHEMA_REF,
    name: recipe.name,
    canvas: "dark",
    vars,
    colors: rolesForPalette(),
    export: {
      pageBg: vars["surfaceBase"] ?? "",
      cardBg: vars["surfaceLift"] ?? "",
      infoBg: vars["surfacePending"] ?? "",
    },
  };
}

/** Truecolour themes that also ship a palette-index twin. */
export const QUANTIZED_TWINS: ReadonlyArray<readonly [source: string, name: string]> = [
  ["synthryn", "synthryn-256"],
  ["maple", "maple-256"],
];

/** The 16-colour fallback keeps status pairs in separate terminal slots. */
const ANSI_DARK: Record<Stop, number> = {
  ink: 15,
  inkSoft: 7,
  muted: 7,
  dim: 8,
  edge: 8,
  edgeSoft: 8,
  accent: 9,
  accentSoft: 13,
  signal: 14,
  signalSoft: 6,
  ok: 10,
  warn: 13,
  danger: 1,
  surfaceBase: 0,
  surfaceLift: 0,
  surfaceSelect: 4,
  surfacePending: 0,
  surfaceOk: 2,
  surfaceDanger: 1,
};

export const ANSI_RECIPES: ReadonlyArray<readonly [name: string, slots: Record<Stop, number>]> = [
  ["synthryn-16", ANSI_DARK],
];

function quantizeTheme(source: ThemeJson, name: string): ThemeJson {
  const vars: Record<string, number> = {};
  for (const [stop, hex] of Object.entries(source.vars)) {
    vars[stop] = quantizeTo256(parseHex(String(hex)));
  }
  const exported: Record<string, number> = {};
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
  const vars: Record<string, number> = {};
  for (const stop of STOPS) vars[stop] = slots[stop];
  return {
    $schema: SCHEMA_REF,
    name,
    canvas: "dark",
    vars,
    colors: rolesForPalette(),
    export: {
      pageBg: slots.surfaceBase,
      cardBg: slots.surfaceLift,
      infoBg: slots.surfacePending,
    },
  };
}

/** Smallest CIE76 distance between two colours across normal and dichromat vision. */
function worstCaseDistance(
  a: { r: number; g: number; b: number },
  b: { r: number; g: number; b: number },
): number {
  return COLOR_VISIONS.reduce(
    (least, vision) => Math.min(least, deltaE(simulate(a, vision), simulate(b, vision))),
    deltaE(a, b),
  );
}

/** Re-solve the success hue used by the original derivation contract. */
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

/** Build every source recipe and its reduced-colour runtime variants. */
export function buildLibrary(): ThemeJson[] {
  const built = new Map<string, ThemeJson>();
  for (const recipe of TRUECOLOR_RECIPES) built.set(recipe.name, themeFromRecipe(recipe));
  for (const [source, name] of QUANTIZED_TWINS) {
    const base = built.get(source);
    if (base === undefined) throw new Error(`quantized twin has no source theme: ${source}`);
    built.set(name, quantizeTheme(base, name));
  }
  for (const [name, slots] of ANSI_RECIPES) built.set(name, ansiTheme(name, slots));
  return [...built.values()];
}
