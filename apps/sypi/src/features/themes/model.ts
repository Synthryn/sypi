import { ensureContrast, isHexColor, mix, parseHex, toHex, withAlpha } from "../../theme/color.ts";
import { contrastPairs, INK, MINIMUM_TEXT_CONTRAST, resolveTheme } from "../../theme/derive.ts";
import { layer } from "../../theme/registry.ts";
import type { ColorRole, ColorScheme, Theme, ThemeSpec } from "../../theme/tokens.ts";
import type { StudioConfig } from "../../config/domains/studio.ts";

type TextKey = keyof StudioConfig["text"];

export interface Entry {
  readonly role: ColorRole;
  /** What the colour paints, when the role name alone does not say. */
  readonly note?: TextKey;
}
export interface Group {
  readonly id: string;
  readonly title: TextKey;
  readonly entries: readonly Entry[];
}

/** The design tokens as the studio groups them; syntax and diff name the roles those views draw with. */
export const GROUPS: readonly Group[] = [
  {
    id: "surface",
    title: "groupSurface",
    entries: ["canvas", "surface", "raised", "overlay", "border", "mist", "scrim", "selected"].map(
      (role) => ({
        role: role as ColorRole,
      }),
    ),
  },
  {
    id: "text",
    title: "groupText",
    entries: ["ink", "subtle", "placeholder", "onAccent"].map((role) => ({
      role: role as ColorRole,
    })),
  },
  {
    id: "accent",
    title: "groupAccent",
    entries: ["accent", "focus"].map((role) => ({ role: role as ColorRole })),
  },
  {
    id: "status",
    title: "groupStatus",
    entries: ["success", "warning", "danger", "info"].map((role) => ({ role: role as ColorRole })),
  },
  {
    id: "syntax",
    title: "groupSyntax",
    entries: [
      { role: "accent", note: "noteKeywords" },
      { role: "focus", note: "noteStrings" },
      { role: "danger", note: "noteNumbers" },
      { role: "subtle", note: "noteComments" },
      { role: "ink", note: "notePlain" },
    ],
  },
  {
    id: "diff",
    title: "groupDiff",
    entries: [
      { role: "successSoft", note: "noteAdded" },
      { role: "dangerSoft", note: "noteRemoved" },
      { role: "warningSoft", note: "noteWarningSoft" },
      { role: "infoSoft", note: "noteInfoSoft" },
    ],
  },
];

/** Every row of the token list, top to bottom. */
export const FLAT: readonly (Entry & { readonly group: string })[] = GROUPS.flatMap((group) =>
  group.entries.map((entry) => ({ ...entry, group: group.id })),
);

/** `#rgb`, `rgb`, `#rrggbb` or `#rrggbbaa` in any case as lowercase `#rrggbb[aa]`; undefined when it is no colour. */
export function normalizeHex(input: string): string | undefined {
  const bare = input.trim().replace(/^#/u, "").toLowerCase();
  const full = bare.replace(/^([0-9a-f])([0-9a-f])([0-9a-f])$/u, "$1$1$2$2$3$3");
  const hex = `#${full}`;
  return isHexColor(hex) ? hex : undefined;
}

interface Hsl {
  readonly h: number;
  readonly s: number;
  readonly l: number;
}

function toHsl(hex: string): Hsl {
  const { r, g, b } = parseHex(hex);
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h =
    max === R ? (G - B) / d + (G < B ? 6 : 0) : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return { h: h * 60, s, l };
}

function fromHsl({ h, s, l }: Hsl): string {
  const hue = ((h % 360) + 360) % 360;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number): number => {
    const k = (n + hue / 30) % 12;
    return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return toHex({ r: f(0), g: f(8), b: f(4) });
}

/** `color` moved by `lightness` percent and `hue` degrees; a translucent colour keeps its alpha. */
export function nudge(color: string, change: { lightness?: number; hue?: number }): string {
  const hsl = toHsl(color);
  const l = Math.min(1, Math.max(0, hsl.l + (change.lightness ?? 0) / 100));
  return fromHsl({ ...hsl, h: hsl.h + (change.hue ?? 0), l }) + color.slice(7);
}

/**
 * A whole palette that suits `accent`: backgrounds in a faint tint of its hue on the light or dark
 * ladder of `scheme`, text and borders to match, and a focus colour a third of the wheel away. The
 * semantic colours and the selection follow from these when the theme does not set them.
 */
export function deriveFromAccent(
  accent: string,
  scheme: ColorScheme,
): Partial<Record<ColorRole, string>> {
  const { h, s } = toHsl(accent);
  const tint = Math.min(0.18, Math.max(0.04, s * 0.25));
  const dark = scheme === "dark";
  const ground = (l: number): string => fromHsl({ h, s: tint, l });
  const [canvas, surface, raised] = dark
    ? [ground(0.1), ground(0.14), ground(0.18)]
    : [ground(0.95), ground(0.985), ground(1)];
  const ink = INK[scheme];
  return {
    canvas,
    surface,
    raised,
    ink,
    subtle: ensureContrast(
      mix(ink, surface, 0.62),
      [canvas, surface, raised],
      MINIMUM_TEXT_CONTRAST,
    ),
    border: withAlpha(ink, 0.1),
    mist: withAlpha(ink, 0.05),
    accent,
    focus: fromHsl({ h: h + 120, s: 0.55, l: dark ? 0.75 : 0.4 }),
  };
}

export type Edits = Partial<Record<ColorRole, string>>;

/** The theme being edited: a base it inherits from, and the tokens it sets itself. */
export interface Draft {
  readonly id: string;
  readonly name: string;
  readonly extends?: string;
  readonly scheme?: ColorScheme;
  readonly edits: Edits;
  /** Never saved: the id still follows the name. */
  readonly fresh: boolean;
  /** Name of the theme a duplicate was copied from; shown, never saved. */
  readonly basedOn?: string;
}

export function draftSpec(draft: Draft): ThemeSpec {
  return {
    id: draft.id,
    name: draft.name,
    ...(draft.extends === undefined ? {} : { extends: draft.extends }),
    ...(draft.scheme === undefined ? {} : { scheme: draft.scheme }),
    colors: draft.edits,
  };
}

/** The draft resolved over `specs`; throws when it cannot (unknown base, no canvas/surface/accent). */
export function resolveDraft(specs: ReadonlyMap<string, ThemeSpec>, draft: Draft): Theme {
  const all = new Map(specs);
  layer(all, draftSpec(draft));
  return resolveTheme(draft.id, all);
}

export function slug(name: string): string {
  return name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
}

/** The text pairs of `theme` that involve `role`, below-AA first. */
export function pairsOf(theme: Theme, role: ColorRole) {
  return contrastPairs(theme)
    .filter((pair) => pair.text === role || pair.ground === role)
    .toSorted((a, b) => a.ratio - b.ratio);
}

/** Roles that are part of a pair below AA. */
export function warned(theme: Theme): ReadonlySet<ColorRole> {
  const roles = new Set<ColorRole>();
  for (const pair of contrastPairs(theme)) {
    if (pair.ratio < MINIMUM_TEXT_CONTRAST) {
      roles.add(pair.text);
      roles.add(pair.ground);
    }
  }
  return roles;
}

export const failing = (theme: Theme): number =>
  contrastPairs(theme).filter((pair) => pair.ratio < MINIMUM_TEXT_CONTRAST).length;
