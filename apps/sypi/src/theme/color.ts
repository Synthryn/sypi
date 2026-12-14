/** sRGB colour maths for token derivation; every colour is `#rrggbb` or `#rrggbbaa`. */

export interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

const HEX = /^#([0-9a-f]{6})([0-9a-f]{2})?$/iu;

export function isHexColor(value: unknown): value is string {
  return typeof value === "string" && HEX.test(value);
}

export function parseHex(value: string): Rgb {
  const match = HEX.exec(value);
  if (match?.[1] === undefined) throw new TypeError(`not a #rrggbb colour: ${value}`);
  const n = Number.parseInt(match[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

const part = (v: number): string =>
  Math.round(Math.min(255, Math.max(0, v)))
    .toString(16)
    .padStart(2, "0");

export function toHex({ r, g, b }: Rgb): string {
  return `#${part(r)}${part(g)}${part(b)}`;
}

/** `foreground` laid over `background` at `alpha` (0-1), opaque result. */
export function mix(foreground: string, background: string, alpha: number): string {
  const f = parseHex(foreground);
  const b = parseHex(background);
  return toHex({
    r: b.r + (f.r - b.r) * alpha,
    g: b.g + (f.g - b.g) * alpha,
    b: b.b + (f.b - b.b) * alpha,
  });
}

/** `#rrggbbaa` form of a colour at `alpha`, for translucent roles such as borders. */
export function withAlpha(color: string, alpha: number): string {
  const a = Math.round(Math.min(1, Math.max(0, alpha)) * 255);
  return `${toHex(parseHex(color))}${a.toString(16).padStart(2, "0")}`;
}

/** The colour a possibly translucent `value` shows over an opaque `background`. */
export function flatten(value: string, background: string): string {
  const alpha = HEX.exec(value)?.[2];
  if (alpha === undefined) return toHex(parseHex(value));
  return mix(value, background, Number.parseInt(alpha, 16) / 255);
}

/** Opaque `#rrggbb` blend of `value` over `background`, optionally boosting its alpha for cell borders. */
export function solidColor(value: string, background: string, boost = 1): string {
  const alpha = HEX.exec(value)?.[2];
  if (alpha === undefined) return toHex(parseHex(value));
  return mix(value, background, Math.min(1, (Number.parseInt(alpha, 16) / 255) * boost));
}

function channel(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/** WCAG 2.x relative luminance. */
export function luminance(color: string): number {
  const { r, g, b } = parseHex(color);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG 2.x contrast ratio, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [la, lb] = [luminance(a), luminance(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * `color` moved toward black or white, whichever direction improves contrast against every
 * background, in 2% steps until it reaches `minimum`. Keeps hue; unchanged when already enough.
 */
export function ensureContrast(
  color: string,
  backgrounds: readonly string[],
  minimum: number,
): string {
  const worst = (candidate: string): number =>
    Math.min(...backgrounds.map((bg) => contrast(candidate, bg)));
  if (worst(color) >= minimum) return color;
  const target = backgrounds.every((bg) => luminance(bg) < 0.18) ? "#ffffff" : "#000000";
  for (let step = 1; step <= 50; step++) {
    const candidate = mix(target, color, step / 50);
    if (worst(candidate) >= minimum) return candidate;
  }
  return target;
}

/** Whichever of `light`/`dark` reads better on `background`. */
export function readableOn(background: string, light: string, dark: string): string {
  return contrast(light, background) >= contrast(dark, background) ? light : dark;
}
