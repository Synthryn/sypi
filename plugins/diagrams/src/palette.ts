import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Configuration } from "./config.ts";

/** An opaque colour as 0-255 channels. */
export type Rgb = readonly [number, number, number];

/** The colours a diagram is drawn with, named after the client's theme roles. */
export interface Palette {
  readonly scheme: "dark" | "light";
  readonly canvas: string;
  readonly surface: string;
  readonly raised: string;
  readonly ink: string;
  readonly subtle: string;
  readonly border: string;
  readonly accent: string;
}

const PRESETS: Readonly<Record<string, Palette>> = {
  synthryn: {
    scheme: "dark",
    canvas: "#191919",
    surface: "#232323",
    raised: "#2c2c2c",
    ink: "#ededed",
    subtle: "#9a9a9a",
    border: "#3e3e3e",
    accent: "#f16a46",
  },
  paper: {
    scheme: "light",
    canvas: "#f5f2ec",
    surface: "#fffdfa",
    raised: "#ffffff",
    ink: "#1d1b18",
    subtle: "#6d675e",
    border: "#d3d0ca",
    accent: "#b8482b",
  },
  midnight: {
    scheme: "dark",
    canvas: "#191b22",
    surface: "#222630",
    raised: "#2b303c",
    ink: "#ededed",
    subtle: "#9a9a9a",
    border: "#3f4350",
    accent: "#625ac5",
  },
  mono: {
    scheme: "dark",
    canvas: "#151515",
    surface: "#252525",
    raised: "#303030",
    ink: "#ededed",
    subtle: "#9a9a9a",
    border: "#404040",
    accent: "#dedede",
  },
  forest: {
    scheme: "dark",
    canvas: "#18211d",
    surface: "#202d25",
    raised: "#29382f",
    ink: "#ededed",
    subtle: "#9a9a9a",
    border: "#3a4a40",
    accent: "#d4a06b",
  },
  ember: {
    scheme: "dark",
    canvas: "#211b19",
    surface: "#2d2521",
    raised: "#382e29",
    ink: "#ededed",
    subtle: "#9a9a9a",
    border: "#4a3d37",
    accent: "#efa77a",
  },
  slate: {
    scheme: "dark",
    canvas: "#161c24",
    surface: "#202b37",
    raised: "#2a3746",
    ink: "#ededed",
    subtle: "#9a9a9a",
    border: "#3a4858",
    accent: "#82b9c9",
  },
};
export const THEME_IDS: readonly string[] = Object.keys(PRESETS);

export function parseHex(value: string): { rgb: Rgb; alpha: number } {
  const n = (at: number) => Number.parseInt(value.slice(at, at + 2), 16);
  return { rgb: [n(1), n(3), n(5)], alpha: value.length >= 9 ? n(7) / 255 : 1 };
}

const hex = (channel: number) => Math.round(channel).toString(16).padStart(2, "0");
export const toHex = (rgb: Rgb) => `#${hex(rgb[0])}${hex(rgb[1])}${hex(rgb[2])}`;

/** `top` over the opaque `under`, as an opaque colour. */
export function blend(top: string, under: string): string {
  const a = parseHex(top);
  const b = parseHex(under).rgb;
  return toHex(
    [0, 1, 2].map((i) => (a.rgb[i] ?? 0) * a.alpha + (b[i] ?? 0) * (1 - a.alpha)) as never,
  );
}

const ROLES = ["canvas", "surface", "raised", "ink", "subtle", "border", "accent"] as const;

/** A user theme file's own colour roles, over the preset it extends (or the first preset). */
function fromUserTheme(file: string, directory: string, depth: number): Palette | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(directory, `${file}.json`), "utf8"));
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const spec = parsed as { extends?: unknown; scheme?: unknown; colors?: unknown };
  const parent = typeof spec.extends === "string" ? spec.extends : "synthryn";
  const base =
    PRESETS[parent] ?? (depth < 4 ? fromUserTheme(parent, directory, depth + 1) : undefined);
  if (!base) return undefined;
  const colors = (
    typeof spec.colors === "object" && spec.colors !== null ? spec.colors : {}
  ) as Record<string, unknown>;
  const out: Record<string, string> = { ...base };
  for (const role of ROLES) {
    const given = colors[role];
    if (typeof given === "string" && /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/u.test(given))
      out[role] = given.toLowerCase();
  }
  // A theme that authors its own canvas picks the scheme by its light or dark canvas.
  const scheme = spec.scheme === "light" || spec.scheme === "dark" ? spec.scheme : base.scheme;
  const canvas = out["canvas"] ?? base.canvas;
  for (const role of ["surface", "raised", "border"] as const)
    if (parseHex(out[role] ?? "#000000").alpha < 1)
      out[role] = blend(out[role] ?? "#000000", canvas);
  return { ...(out as unknown as Palette), scheme };
}

/**
 * The palette of the configured theme: a built-in SyPi theme, else `<id>.json` in the user themes
 * folder; the configured background and accent win over both.
 */
export function palette(config: Configuration, themesDirectory: string | undefined): Palette {
  const base =
    PRESETS[config.theme] ??
    (themesDirectory === undefined ? undefined : fromUserTheme(config.theme, themesDirectory, 0));
  if (!base)
    throw new Error(
      `Unknown theme "${config.theme}": use one of ${THEME_IDS.join(", ")}, or the id of a theme file in the user themes folder${themesDirectory === undefined ? " (none is recorded)" : ""}`,
    );
  return {
    ...base,
    canvas: config.background ?? base.canvas,
    accent: config.accent ?? base.accent,
  };
}
