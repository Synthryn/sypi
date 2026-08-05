/**
 * sypi-theme/derive — how a web brand becomes a terminal palette.
 *
 * The brand ships two hue families on a white page: an indigo/violet ground and
 * a terracotta accent, plus warm neutrals. A terminal needs the same hues at
 * lightnesses the web never asked for, over a background the user chose. So a
 * recipe here names a brand token for hue and states a CIELAB lightness; the
 * colour is solved for at that lightness with as much of the brand's chroma as
 * the sRGB gamut allows. Nothing is eyeballed and nothing is pasted, which is
 * why this file holds no colour of its own - the tokens live in `brand.json`.
 */
import brandData from "./brand.json" with { type: "json" };
import { fromLch, parseHex, toHex, toLch } from "./color.js";
import { FOREGROUND_ROLES, SURFACE_ROLES } from "./roles.js";
const BRAND_TOKENS = brandData.tokens;
/** Hue angle and chroma of a brand token, in CIELAB polar form. */
function brandLch(token) {
  const hex = BRAND_TOKENS[token];
  if (hex === undefined) throw new Error(`unknown brand token: ${token}`);
  const { c, h } = toLch(parseHex(hex));
  return { hue: h, chroma: c };
}
/**
 * The brand has no third hue, and success/added needs one: a reader has to tell
 * it from danger and from the brand's own violet. This rotation off the violet
 * anchor is solved rather than picked - it is the angle that maximises the
 * smaller of those two distances, measured under protanopia, deuteranopia and
 * tritanopia as well as normal vision. `solveSuccessHueShift` re-runs the
 * search and the suite fails if the answer has moved.
 */
export const SUCCESS_HUE_SHIFT = -113;
/** Rotation off the accent that reads as caution without leaving the warm family. */
export const WARNING_HUE_SHIFT = 42;
/** Rotation off the accent toward red, so danger is not the brand's own colour. */
export const DANGER_HUE_SHIFT = -21;
export const STOPS = [
  "ink",
  "inkSoft",
  "muted",
  "dim",
  "edge",
  "edgeSoft",
  "accent",
  "accentSoft",
  "signal",
  "signalSoft",
  "ok",
  "warn",
  "danger",
  "surfaceBase",
  "surfaceLift",
  "surfaceSelect",
  "surfacePending",
  "surfaceOk",
  "surfaceDanger",
];
/** Which brand hue each stop carries. Lightness comes from the theme's plan. */
const STOP_RECIPES = {
  ink: { anchor: "linen", chroma: 8 },
  inkSoft: { anchor: "linen", chroma: 11 },
  muted: { anchor: "violetLift", chroma: 12 },
  dim: { anchor: "violetLift", chroma: 11 },
  edge: { anchor: "violetLift", chroma: 16 },
  edgeSoft: { anchor: "violetLift", chroma: 13 },
  accent: { anchor: "terracotta" },
  accentSoft: { anchor: "terracotta", chroma: 45 },
  signal: { anchor: "violetLift", chroma: 40 },
  signalSoft: { anchor: "violet", chroma: 34 },
  ok: { anchor: "violetLift", hueShift: SUCCESS_HUE_SHIFT, chroma: 45 },
  warn: { anchor: "terracotta", hueShift: WARNING_HUE_SHIFT, chroma: 70 },
  danger: { anchor: "terracotta", hueShift: DANGER_HUE_SHIFT, chroma: 70 },
  surfaceBase: { anchor: "ground", chroma: 14 },
  surfaceLift: { anchor: "ground", chroma: 20 },
  surfaceSelect: { anchor: "groundLift", chroma: 28 },
  surfacePending: { anchor: "ground", chroma: 22 },
  surfaceOk: { anchor: "violetLift", hueShift: SUCCESS_HUE_SHIFT, chroma: 20 },
  surfaceDanger: { anchor: "terracotta", hueShift: DANGER_HUE_SHIFT, chroma: 24 },
};
/** Where every role gets its colour. The one map the whole library shares. */
const ROLE_STOPS = {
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
  syntaxFunction: "warn",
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
  thinkingXhigh: "warn",
  thinkingMax: "danger",
  bashMode: "ok",
  selectedBg: "surfaceSelect",
  userMessageBg: "surfaceLift",
  customMessageBg: "surfaceBase",
  toolPendingBg: "surfacePending",
  toolSuccessBg: "surfaceOk",
  toolErrorBg: "surfaceDanger",
};
/** Where an authored theme points for completion and validation. */
export const SCHEMA_REF = "../theme.schema.json";
export function canvasForThemeName(name) {
  return name === "light" || name === "parchment" || name.includes("-light") ? "light" : "dark";
}
function stopHex(stop, lightness, chromaScale, hueShift) {
  const recipe = STOP_RECIPES[stop];
  const { hue, chroma } = brandLch(recipe.anchor);
  const cap = (recipe.chroma ?? chroma) * chromaScale;
  return toHex(fromLch(lightness, cap, hue + (recipe.hueShift ?? 0) + hueShift));
}
/** Hue and chroma a stop inherits from the brand, before a plan sets lightness. */
export function stopHue(stop) {
  const recipe = STOP_RECIPES[stop];
  return brandLch(recipe.anchor).hue + (recipe.hueShift ?? 0);
}
export function stopChroma(stop) {
  const recipe = STOP_RECIPES[stop];
  return recipe.chroma ?? brandLch(recipe.anchor).chroma;
}
/** Every stop of a recipe, resolved to hex. */
export function derivePalette(recipe) {
  const scale = recipe.chromaScale ?? 1;
  const hueShift = recipe.hueShift ?? 0;
  const palette = {};
  for (const stop of STOPS) palette[stop] = stopHex(stop, recipe.plan.stops[stop], scale, hueShift);
  return palette;
}
/** A recipe as a theme file: stops become `vars`, roles reference them by name. */
export function deriveTheme(recipe) {
  const palette = derivePalette(recipe);
  const colors = {};
  for (const role of [...FOREGROUND_ROLES, ...SURFACE_ROLES]) {
    colors[role] = ROLE_STOPS[role];
  }
  const scale = recipe.chromaScale ?? 1;
  const hueShift = recipe.hueShift ?? 0;
  return {
    $schema: SCHEMA_REF,
    name: recipe.name,
    canvas: canvasForThemeName(recipe.name),
    vars: palette,
    colors,
    export: {
      pageBg: stopHex("surfaceBase", recipe.plan.export.pageBg, scale, hueShift),
      cardBg: stopHex("surfaceBase", recipe.plan.export.cardBg, scale, hueShift),
      infoBg: stopHex("surfacePending", recipe.plan.export.infoBg, scale, hueShift),
    },
  };
}
