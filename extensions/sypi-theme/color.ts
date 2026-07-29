/**
 * sypi-theme/color — the measurement layer under every claim this domain makes.
 * Contrast, colour-vision separation, and palette quantization are computed
 * here so a theme's legibility is a number a test can fail on, never a look.
 *
 * Deliberately holds no colour of its own: the backgrounds a theme promises are
 * declared in `library.json` and every palette lives in `themes/`, which keeps
 * the "no colour literal outside a theme file" rule true of this file too.
 */

/** A colour in 8-bit sRGB channels. */
export interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

/** A colour in CIE L*a*b*, the space separation distances are measured in. */
export interface Lab {
  readonly l: number;
  readonly a: number;
  readonly b: number;
}

/** The three dichromacies a diff view has to survive. */
export type ColorVision = "protanopia" | "deuteranopia" | "tritanopia";

export class ColorError extends Error {
  public override readonly name = "ColorError";
}

const HEX_PATTERN = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/iu;

/** Parse `#rgb` or `#rrggbb`. Throws rather than guessing at a malformed value. */
export function parseHex(hex: string): Rgb {
  if (!HEX_PATTERN.test(hex)) {
    throw new ColorError(`not a hex colour: ${hex}`);
  }
  const body = hex.slice(1);
  const wide = body.length === 6 ? body : Array.from(body, (c) => `${c}${c}`).join("");
  return {
    r: Number.parseInt(wide.slice(0, 2), 16),
    g: Number.parseInt(wide.slice(2, 4), 16),
    b: Number.parseInt(wide.slice(4, 6), 16),
  };
}

function hexChannel(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value)))
    .toString(16)
    .padStart(2, "0");
}

export function toHex({ r, g, b }: Rgb): string {
  return `#${hexChannel(r)}${hexChannel(g)}${hexChannel(b)}`;
}

/** sRGB transfer function, inverted: 0-255 to linear-light 0-1. */
function toLinear(channel: number): number {
  const v = channel / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function fromLinear(value: number): number {
  const v = Math.max(0, Math.min(1, value));
  return 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
}

/** WCAG relative luminance (0 black, 1 white). */
function relativeLuminance(rgb: Rgb): number {
  return 0.2126 * toLinear(rgb.r) + 0.7152 * toLinear(rgb.g) + 0.0722 * toLinear(rgb.b);
}

/** WCAG contrast ratio, 1:1 to 21:1. Order-independent. */
export function contrastRatio(a: Rgb, b: Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** D65 white point, the reference CIELAB is computed against. */
const WHITE_X = 0.95047;
const WHITE_Y = 1.0;
const WHITE_Z = 1.08883;

/** CIELAB's nonlinearity, split out so the transform allocates nothing per call. */
function labForward(t: number): number {
  return t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116;
}

export function toLab(rgb: Rgb): Lab {
  const r = toLinear(rgb.r);
  const g = toLinear(rgb.g);
  const b = toLinear(rgb.b);
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / WHITE_X;
  const y = (0.2126729 * r + 0.7151522 * g + 0.072175 * b) / WHITE_Y;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / WHITE_Z;
  const fx = labForward(x);
  const fy = labForward(y);
  const fz = labForward(z);
  return { l: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
}

/** Polar CIELAB: lightness, chroma, hue angle. The space palettes are derived in. */
export interface Lch {
  readonly l: number;
  readonly c: number;
  readonly h: number;
}

export function toLch(rgb: Rgb): Lch {
  const { l, a, b } = toLab(rgb);
  const hue = (Math.atan2(b, a) * 180) / Math.PI;
  return { l, c: Math.hypot(a, b), h: hue < 0 ? hue + 360 : hue };
}

function labInverse(t: number): number {
  const cubed = t ** 3;
  return cubed > 216 / 24389 ? cubed : (116 * t - 16) / (24389 / 27);
}

/** Linear-light sRGB for a Lab colour, unclamped so gamut can be tested. */
function labToLinearRgb(l: number, a: number, b: number): readonly [number, number, number] {
  const fy = (l + 16) / 116;
  const x = labInverse(fy + a / 500) * WHITE_X;
  const y = labInverse(fy) * WHITE_Y;
  const z = labInverse(fy - b / 200) * WHITE_Z;
  return [
    3.2404542 * x - 1.5371385 * y - 0.4985314 * z,
    -0.969266 * x + 1.8760108 * y + 0.041556 * z,
    0.0556434 * x - 0.2040259 * y + 1.0572252 * z,
  ];
}

const GAMUT_EPSILON = 0.0005;

/**
 * The sRGB colour at a given lightness and hue, carrying as much of `maxChroma`
 * as the gamut allows. Chroma is bisected rather than clipped per channel: a
 * clipped colour drifts in hue, and hue is the part of the brand that has to
 * survive being moved to a terminal.
 */
export function fromLch(l: number, maxChroma: number, hueDegrees: number): Rgb {
  const radians = (hueDegrees * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const inGamut = (chroma: number): boolean =>
    labToLinearRgb(l, chroma * cos, chroma * sin).every(
      (v) => v >= -GAMUT_EPSILON && v <= 1 + GAMUT_EPSILON,
    );
  let lo = 0;
  let hi = maxChroma;
  if (inGamut(hi)) lo = hi;
  else {
    for (let i = 0; i < 32; i += 1) {
      const mid = (lo + hi) / 2;
      if (inGamut(mid)) lo = mid;
      else hi = mid;
    }
  }
  const [r, g, b] = labToLinearRgb(l, lo * cos, lo * sin);
  return { r: fromLinear(r), g: fromLinear(g), b: fromLinear(b) };
}

/** CIE76 colour difference. Coarse next to CIEDE2000, and monotonic enough for a threshold. */
export function deltaE(a: Rgb, b: Rgb): number {
  const la = toLab(a);
  const lb = toLab(b);
  return Math.hypot(la.l - lb.l, la.a - lb.a, la.b - lb.b);
}

/**
 * Machado, Oliveira & Fernandes (2009) dichromacy matrices at full severity,
 * applied in linear-light sRGB. Chosen over a hue-rotation approximation
 * because the thresholds in this domain's tests are only meaningful if the
 * simulated colour is the one a dichromat actually sees.
 */
type Matrix3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

const VISION_MATRIX: Record<ColorVision, Matrix3> = {
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};

/** The colour a dichromat sees in place of `rgb`. */
export function simulate(rgb: Rgb, vision: ColorVision): Rgb {
  const [row0, row1, row2] = VISION_MATRIX[vision];
  const r = toLinear(rgb.r);
  const g = toLinear(rgb.g);
  const b = toLinear(rgb.b);
  const apply = (row: readonly [number, number, number]): number =>
    fromLinear(row[0] * r + row[1] * g + row[2] * b);
  return { r: apply(row0), g: apply(row1), b: apply(row2) };
}

export const COLOR_VISIONS: readonly ColorVision[] = ["protanopia", "deuteranopia", "tritanopia"];

// ── palette quantization ────────────────────────────────────────────────────

/** Channel levels of the 6x6x6 cube at indices 16-231. */
const CUBE_LEVELS = [0, 95, 135, 175, 215, 255] as const;

/** The 24-step grey ramp at indices 232-255. */
const GREY_LEVELS = Array.from({ length: 24 }, (_, i) => 8 + i * 10);

function nearestIndex(levels: readonly number[], value: number): number {
  let best = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let i = 0; i < levels.length; i += 1) {
    const level = levels[i] ?? 0;
    const distance = Math.abs(value - level);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = i;
    }
  }
  return best;
}

/** Luma-weighted squared distance, matching the host's own quantizer. */
function weightedDistance(a: Rgb, b: Rgb): number {
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  return dr * dr * 0.299 + dg * dg * 0.587 + db * db * 0.114;
}

/**
 * The 256-palette index the host emits for a 24-bit value. Reimplemented here
 * rather than imported because the host does not export it; the suite pins the
 * two together by rendering a real Theme in 256-colour mode, so a drift in
 * either one fails rather than silently changing what a user sees.
 */
export function quantizeTo256(rgb: Rgb): number {
  const ri = nearestIndex(CUBE_LEVELS, rgb.r);
  const gi = nearestIndex(CUBE_LEVELS, rgb.g);
  const bi = nearestIndex(CUBE_LEVELS, rgb.b);
  const cube: Rgb = {
    r: CUBE_LEVELS[ri] ?? 0,
    g: CUBE_LEVELS[gi] ?? 0,
    b: CUBE_LEVELS[bi] ?? 0,
  };
  const grey = Math.round(0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b);
  const gi256 = nearestIndex(GREY_LEVELS, grey);
  const greyLevel = GREY_LEVELS[gi256] ?? 0;
  const greyRgb: Rgb = { r: greyLevel, g: greyLevel, b: greyLevel };
  const spread = Math.max(rgb.r, rgb.g, rgb.b) - Math.min(rgb.r, rgb.g, rgb.b);
  // Below the host's saturation floor a tinted cube entry is worse than a grey.
  if (spread < 10 && weightedDistance(rgb, greyRgb) < weightedDistance(rgb, cube)) {
    return 232 + gi256;
  }
  return 16 + 36 * ri + 6 * gi + bi;
}

/**
 * xterm's conventional RGB for palette indices 0-255. Indices 0-15 are the
 * terminal's to repaint, so their values here are what a check can assume and
 * not what a user necessarily sees — the 16-colour themes are held to slot
 * distinctness for that reason, not to a contrast number alone.
 */
const ANSI_BASE_16: readonly Rgb[] = [
  { r: 0, g: 0, b: 0 },
  { r: 205, g: 0, b: 0 },
  { r: 0, g: 205, b: 0 },
  { r: 205, g: 205, b: 0 },
  { r: 0, g: 0, b: 238 },
  { r: 205, g: 0, b: 205 },
  { r: 0, g: 205, b: 205 },
  { r: 229, g: 229, b: 229 },
  { r: 127, g: 127, b: 127 },
  { r: 255, g: 0, b: 0 },
  { r: 0, g: 255, b: 0 },
  { r: 255, g: 255, b: 0 },
  { r: 92, g: 92, b: 255 },
  { r: 255, g: 0, b: 255 },
  { r: 0, g: 255, b: 255 },
  { r: 255, g: 255, b: 255 },
];

/** The RGB a palette index conventionally paints. Throws outside 0-255. */
export function ansiIndexToRgb(index: number): Rgb {
  if (!Number.isInteger(index) || index < 0 || index > 255) {
    throw new ColorError(`not a palette index: ${index}`);
  }
  const base = ANSI_BASE_16[index];
  if (base !== undefined) return base;
  if (index >= 232) {
    const level = 8 + (index - 232) * 10;
    return { r: level, g: level, b: level };
  }
  const offset = index - 16;
  const level = (n: number): number => CUBE_LEVELS[n] ?? 0;
  return {
    r: level(Math.floor(offset / 36)),
    g: level(Math.floor((offset % 36) / 6)),
    b: level(offset % 6),
  };
}
