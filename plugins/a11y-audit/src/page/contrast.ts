import type { Check, Hit, PageElement, PageStyle } from "./types.ts";

declare function getComputedStyle(el: PageElement): PageStyle;

type Rgba = [number, number, number, number];

// Declarations the page code needs besides the check itself; script.ts sends them with it.
export function parseColor(text: string): Rgba | null {
  const [first = 0, second = 0, third = 0, alpha = 1] = (
    text.match(/-?[0-9]*\.?[0-9]+/gu) ?? []
  ).map(Number);
  if (text.startsWith("color(srgb")) return [first * 255, second * 255, third * 255, alpha];
  if (/^rgba?\(/u.test(text)) return [first, second, third, alpha];
  return null;
}
export function over(top: Rgba, bottom: Rgba): Rgba {
  const alpha = top[3] + bottom[3] * (1 - top[3]);
  const mix = (at: 0 | 1 | 2) =>
    alpha === 0 ? 0 : (top[at] * top[3] + bottom[at] * bottom[3] * (1 - top[3])) / alpha;
  return [mix(0), mix(1), mix(2), alpha];
}
export function luminance(color: Rgba): number {
  const [red, green, blue] = color.slice(0, 3).map((value) => {
    const unit = Math.min(255, Math.max(0, value)) / 255;
    return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (red ?? 0) + 0.7152 * (green ?? 0) + 0.0722 * (blue ?? 0);
}
export function hex(color: Rgba): string {
  return `#${color
    .slice(0, 3)
    .map((v) => Math.round(v).toString(16).padStart(2, "0"))
    .join("")}`;
}

/** The colour behind an element, or null when a picture or an unreadable colour is in the way. */
export function backdrop(el: PageElement): Rgba | null {
  const layers: Rgba[] = [];
  for (let node: PageElement | null = el; node !== null; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.backgroundImage !== "none") return null;
    const color = parseColor(style.backgroundColor);
    if (color === null) return null;
    if (color[3] > 0) layers.push(color);
    if (color[3] === 1) break;
  }
  return layers.reduceRight<Rgba>((below, layer) => over(layer, below), [255, 255, 255, 1]);
}

/** Text colour against the colour behind it, by the WCAG ratio; backgrounds that are pictures are not judged. */
export const CONTRAST_RULES: Record<string, Check> = {
  "color-contrast": (h) => {
    const out: Hit[] = [];
    for (const el of h.all) {
      if (
        !Array.from(el.childNodes).some(
          (n) => n.nodeType === 3 && (n.nodeValue ?? "").trim() !== "",
        )
      )
        continue;
      if (/^(script|style|noscript|template|title|option)$/u.test(el.localName)) continue;
      if (!h.exposed(el) || el.matches(":disabled")) continue;
      const style = getComputedStyle(el);
      const foreground = parseColor(style.color);
      const background = backdrop(el);
      if (foreground === null || background === null) continue;
      let opacity = 1;
      for (let node: PageElement | null = el; node !== null; node = node.parentElement)
        opacity *= Number(getComputedStyle(node).opacity);
      const text = over(
        [foreground[0], foreground[1], foreground[2], foreground[3] * opacity],
        background,
      );
      const light = luminance(text);
      const dark = luminance(background);
      const ratio = (Math.max(light, dark) + 0.05) / (Math.min(light, dark) + 0.05);
      const size = Number.parseFloat(style.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      const needed = large ? h.options.contrastLarge : h.options.contrastNormal;
      if (ratio < needed)
        out.push({
          el,
          detail: `${hex(text)} on ${hex(background)} is ${(Math.floor(ratio * 100) / 100).toFixed(2)}:1, needs ${needed}:1`,
        });
    }
    return out;
  },
};
