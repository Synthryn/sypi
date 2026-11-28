/** The pack's themes in the user-theme file format (one `<id>.json` each); `extends` is unused so each file stands alone. */
export interface PackTheme {
  readonly id: string;
  readonly name: string;
  readonly scheme: "dark" | "light";
  readonly colors: Readonly<Record<string, string>>;
}

/** The eight authored roles in order; `mist` (a faint veil) follows the scheme, the rest of SyPi's roles are derived. */
export type Palette = readonly [
  canvas: string,
  surface: string,
  raised: string,
  ink: string,
  subtle: string,
  border: string,
  accent: string,
  focus: string,
];

export function theme(
  id: string,
  name: string,
  scheme: PackTheme["scheme"],
  [canvas, surface, raised, ink, subtle, border, accent, focus]: Palette,
  /** Roles the pack states itself instead of leaving to SyPi's derivation (semantic colours for a colour-blind-safe theme). */
  extra: Readonly<Record<string, string>> = {},
): PackTheme {
  const mist = scheme === "dark" ? "#ffffff0d" : `${ink}0d`;
  return {
    id,
    name,
    scheme,
    colors: { canvas, surface, raised, ink, subtle, border, accent, focus, mist, ...extra },
  };
}
