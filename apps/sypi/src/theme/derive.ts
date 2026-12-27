import {
  contrast,
  ensureContrast,
  flatten,
  isHexColor,
  mix,
  readableOn,
  solidColor,
  withAlpha,
} from "./color.ts";
import {
  BASE_DESIGN,
  COLOR_ROLES,
  componentRadiusDefaults,
  componentSpaceDefaults,
  type ColorRole,
  type ColorScheme,
  type Density,
  type Theme,
  type ThemeSpec,
} from "./tokens.ts";

/** Body text and secondary text must reach WCAG AA on every surface they sit on. */
export const MINIMUM_TEXT_CONTRAST = 4.5;

const SEMANTIC_HUES = {
  success: "#3fb950",
  warning: "#d29922",
  danger: "#f85149",
  info: "#58a6ff",
} as const;

/** How much of a semantic colour its soft chip takes over the surface. */
const SOFT_TINT = 0.14;

/** A placeholder is a hint, not content: the large-text floor of WCAG (3:1), below the 4.5:1 of text. */
const MINIMUM_PLACEHOLDER_CONTRAST = 3;

/** Adjacent layers (canvas, surface, raised) must differ by at least this contrast ratio to read as layers. */
export const MINIMUM_LAYER_STEP = 1.15;

export const INK = { dark: "#ededed", light: "#1d1b18" } as const;

const DIMMED_ROLES = ["ink", "subtle", "accent", "success", "warning", "danger", "info"] as const;

export const CELL_COLOR_ROLES = [
  "borderSolid",
  "subtleLow",
  "inkDim",
  "subtleDim",
  "accentDim",
  "successDim",
  "warningDim",
  "dangerDim",
  "infoDim",
] as const satisfies readonly ColorRole[];

export type CellColorRole = (typeof CELL_COLOR_ROLES)[number];

/** A type token minus its `text-<colour>` classes; sizes (`text-sm`, `text-[13px]`) stay. */
const withoutColour = (token: string): string =>
  token
    .split(/\s+/u)
    .filter((word) => !/^text-(?!(?:xs|sm|base|lg|[2-9]?xl)$|\[[\d.])/u.test(word))
    .join(" ");

/** The sideways part of a padding token, for a box whose vertical padding is its own setting. */
const sideways = (token: string): string =>
  token
    .split(/\s+/u)
    .filter((word) => !/^(?:\w+:)*p[ytb]-/u.test(word))
    .map((word) => word.replace(/^((?:\w+:)*)p-/u, "$1px-"))
    .join(" ");

/** Pre-blended opaque `#rrggbb` variants for cell terminals that cannot alpha-blend. */
export function deriveCellColors(
  colors: Readonly<
    Pick<
      Record<ColorRole, string>,
      "canvas" | "border" | "ink" | "subtle" | "accent" | "success" | "warning" | "danger" | "info"
    >
  >,
): Record<CellColorRole, string> {
  const flatCanvas = flatten(colors.canvas, colors.canvas);
  const derived: Partial<Record<CellColorRole, string>> = {
    borderSolid: solidColor(colors.border, flatCanvas, 1.8),
    subtleLow: mix(flatten(colors.subtle, flatCanvas), flatCanvas, 0.62),
  };
  for (const role of DIMMED_ROLES) {
    derived[`${role}Dim`] = mix(flatten(colors[role], flatCanvas), flatCanvas, 0.55);
  }
  return derived as Record<CellColorRole, string>;
}

/** The tint of a selected row: as much of the accent as still leaves every text colour readable on it. */
function selectedTint(accent: string, ground: string, texts: readonly string[]): string {
  for (let alpha = 0.3; alpha > 0.01; alpha -= 0.02) {
    const tint = mix(accent, ground, alpha);
    if (texts.every((text) => contrast(text, tint) >= MINIMUM_TEXT_CONTRAST)) return tint;
  }
  return ground;
}

/**
 * The selected tint: over `raised` (the most accent the text allows), unless that is no visible step from
 * a menu's `overlay`; then over the overlay (a lifted overlay is kept only where that tint is a step).
 */
function selectedOn(
  accent: string,
  raised: string,
  overlay: string,
  texts: readonly string[],
): string {
  const tint = selectedTint(accent, raised, texts);
  return contrast(tint, overlay) >= MINIMUM_LAYER_STEP
    ? tint
    : selectedTint(accent, overlay, texts);
}

/** A layer above `surface`: the faintest wash of `ink` that is still a visible step. */
export function layerAbove(ink: string, surface: string): string {
  let layer = mix(ink, surface, 0.05);
  for (
    let alpha = 0.05;
    alpha <= 0.3 && contrast(layer, surface) < MINIMUM_LAYER_STEP;
    alpha += 0.01
  ) {
    layer = mix(ink, surface, alpha);
  }
  return layer;
}

/** `color` moved until it reads on every ground and on its own tinted chip (`tint`, else the usual wash of it). */
export function readableTone(
  color: string,
  grounds: readonly string[],
  surface: string,
  tint: (color: string) => string = (tone) => mix(tone, surface, SOFT_TINT),
): string {
  let tone = color;
  // The tint follows the colour, so repeat until it settles.
  for (let pass = 0; pass < 3; pass += 1) {
    tone = ensureContrast(tone, [...grounds, tint(tone)], MINIMUM_TEXT_CONTRAST);
  }
  return tone;
}

/** The specs from `id` back to its root, root first; throws on a missing parent or a cycle. */
function chain(id: string, specs: ReadonlyMap<string, ThemeSpec>): ThemeSpec[] {
  const out: ThemeSpec[] = [];
  const seen = new Set<string>();
  for (let next: string | undefined = id; next !== undefined;) {
    if (seen.has(next)) throw new Error(`theme "${id}" extends itself through "${next}"`);
    seen.add(next);
    const spec = specs.get(next);
    if (spec === undefined) throw new Error(`theme "${id}" extends unknown theme "${next}"`);
    out.unshift(spec);
    next = spec.extends;
  }
  return out;
}

function pick<T extends object>(base: T, layers: readonly (Partial<T> | undefined)[]): T {
  return Object.assign({}, base, ...layers) as T;
}

/**
 * Resolve a theme: merge its `extends` chain over the base design, then derive every colour
 * role the authors left out so each role pair keeps its contrast. Authored roles are never
 * altered; `auditContrast` reports an authored pair that falls short.
 */
export function resolveTheme(id: string, specs: ReadonlyMap<string, ThemeSpec>): Theme {
  const layers = chain(id, specs);
  const own = layers.at(-1) as ThemeSpec;
  const authored: Partial<Record<ColorRole, string>> = Object.assign(
    {},
    ...layers.map((spec) => spec.colors),
  );
  const { canvas, surface } = authored;
  if (canvas === undefined || surface === undefined || authored.accent === undefined) {
    throw new Error(`theme "${id}" needs canvas, surface and accent (itself or through extends)`);
  }
  const scheme: ColorScheme =
    layers.findLast((spec) => spec.scheme !== undefined)?.scheme ??
    (contrast(canvas, "#ffffff") > contrast(canvas, "#000000") ? "dark" : "light");
  const ink = authored.ink ?? INK[scheme];
  const raised = authored.raised ?? layerAbove(ink, surface);
  // The accent is drawn as text and as the brand mark on every layer, so it reaches AA on the page and its cards; fills follow it.
  const accent = isHexColor(authored.accent)
    ? ensureContrast(
        authored.accent,
        [canvas, surface].map((c) => flatten(c, canvas)),
        MINIMUM_TEXT_CONTRAST,
      )
    : authored.accent;
  // Menus and the palette float above everything: a lighter step in the dark, the top white in the light.
  // The step holds only while the text, and a selected row a visible step lighter still, fit above it:
  // otherwise a menu's highlight would vanish into the menu, and menus stay at `raised`.
  const lifted = scheme === "dark" ? layerAbove(ink, raised) : raised;
  const groundsUnder = (top: string): string[] =>
    [canvas, surface, raised, top].map((c) => flatten(c, canvas));
  const subtleOver = (top: string): string =>
    authored.subtle ??
    ensureContrast(mix(ink, surface, 0.62), groundsUnder(top), MINIMUM_TEXT_CONTRAST);
  const texts = [ink, subtleOver(lifted)];
  const readable = texts.every(
    (text) => contrast(flatten(text, lifted), lifted) >= MINIMUM_TEXT_CONTRAST,
  );
  const selectable =
    authored.selected !== undefined ||
    contrast(selectedTint(accent, lifted, texts), lifted) >= MINIMUM_LAYER_STEP;
  const overlay = authored.overlay ?? (readable && selectable ? lifted : raised);
  const grounds = groundsUnder(overlay);
  const subtle = subtleOver(overlay);
  const colors: Partial<Record<ColorRole, string>> = {
    ...authored,
    accent,
    ink,
    raised,
    overlay,
    subtle,
    border: authored.border ?? withAlpha(ink, 0.1),
    mist: authored.mist ?? withAlpha(ink, 0.05),
    // Dims the page behind a modal: deep in the dark; on a light page a lighter wash of the theme's own ink,
    // so the dialog still lifts without the page turning near-black.
    scrim: authored.scrim ?? (scheme === "dark" ? "#00000047" : withAlpha(ink, 0.1)),
    // Between the secondary text and the ground: a hint reads as not yet typed, yet stays legible (3:1 on every ground).
    placeholder:
      authored.placeholder ??
      ensureContrast(mix(subtle, surface, 0.7), grounds, MINIMUM_PLACEHOLDER_CONTRAST),
    focus: authored.focus ?? accent,
    onAccent:
      authored.onAccent ??
      ensureContrast(readableOn(accent, "#ffffff", "#111111"), [accent], MINIMUM_TEXT_CONTRAST),
    selected:
      authored.selected ?? selectedOn(accent, raised, flatten(overlay, canvas), [ink, subtle]),
  };
  for (const [role, hue] of Object.entries(SEMANTIC_HUES)) {
    const soft = `${role}Soft` as ColorRole;
    const tinted = (color: string): string => authored[soft] ?? mix(color, surface, SOFT_TINT);
    let color = authored[role as keyof typeof SEMANTIC_HUES] ?? hue;
    if (authored[role as keyof typeof SEMANTIC_HUES] === undefined) {
      color = readableTone(color, grounds, surface, (tone) => flatten(tinted(tone), canvas));
    }
    colors[role as ColorRole] = color;
    colors[soft] = tinted(color);
  }
  const cellColors = deriveCellColors(
    colors as Pick<
      Record<ColorRole, string>,
      "canvas" | "border" | "ink" | "subtle" | "accent" | "success" | "warning" | "danger" | "info"
    >,
  );
  for (const role of CELL_COLOR_ROLES) {
    colors[role] = authored[role] ?? cellColors[role];
  }
  const complete = Object.fromEntries(COLOR_ROLES.map((role) => [role, colors[role] as string]));
  const density = (d: Density) => {
    const set = pick(
      BASE_DESIGN.spacing[d],
      layers.map((spec) => spec.spacing?.[d]),
    );
    return { ...set, padCardX: sideways(set.padCard) };
  };
  const radius = pick(
    BASE_DESIGN.radius,
    layers.map((spec) => spec.radius),
  );
  const space = pick(
    BASE_DESIGN.space,
    layers.map((spec) => spec.space),
  );
  const typography = pick(
    BASE_DESIGN.typography,
    layers.map((spec) => spec.typography),
  );
  return {
    id,
    name: own.name,
    scheme,
    colors: complete as Theme["colors"],
    typography: {
      ...typography,
      footnoteSize: withoutColour(typography.footnote),
      captionSize: withoutColour(typography.caption),
    },
    spacing: {
      comfortable: density("comfortable"),
      default: density("default"),
      compact: density("compact"),
    },
    radius,
    componentRadius: pick(
      componentRadiusDefaults(radius),
      layers.map((spec) => spec.componentRadius),
    ),
    space,
    componentSpace: pick(
      componentSpaceDefaults(space),
      layers.map((spec) => spec.componentSpace),
    ),
    modal: pick(
      BASE_DESIGN.modal,
      layers.map((spec) => spec.modal),
    ),
    elevation: pick(
      BASE_DESIGN.elevation,
      layers.map((spec) => spec.elevation),
    ),
    motion: pick(
      BASE_DESIGN.motion,
      layers.map((spec) => spec.motion),
    ),
    icons: pick(
      BASE_DESIGN.icons,
      layers.map((spec) => spec.icons),
    ),
  };
}

export interface ContrastPair {
  readonly text: ColorRole;
  readonly ground: ColorRole;
  readonly ratio: number;
}

export function contrastPairs(theme: Theme): ContrastPair[] {
  const { colors } = theme;
  const flat = (role: ColorRole): string => flatten(colors[role], colors.canvas);
  const pairs: [ColorRole, ColorRole][] = [];
  for (const text of ["ink", "subtle", "success", "warning", "danger", "info"] as const) {
    for (const ground of ["canvas", "surface", "raised", "overlay"] as const) {
      pairs.push([text, ground]);
    }
  }
  pairs.push(["onAccent", "accent"], ["accent", "canvas"], ["accent", "surface"]);
  for (const text of ["ink", "subtle"] as const) pairs.push([text, "selected"]);
  for (const role of ["success", "warning", "danger", "info"] as const) {
    pairs.push(["ink", `${role}Soft`], [role, `${role}Soft`]);
  }
  return pairs
    .filter(([text, ground]) => isHexColor(flat(text)) && isHexColor(flat(ground)))
    .map(([text, ground]) => ({ text, ground, ratio: contrast(flat(text), flat(ground)) }));
}

export function auditContrast(theme: Theme): string[] {
  return contrastPairs(theme)
    .filter(({ ratio }) => ratio < MINIMUM_TEXT_CONTRAST)
    .map(
      ({ text, ground, ratio }) =>
        `${text} on ${ground}: ${ratio.toFixed(2)} < ${MINIMUM_TEXT_CONTRAST}`,
    );
}
