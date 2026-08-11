/** SyPi keeps every rendered surface on one dark canvas. */
export const APPEARANCE_MODES = ["dark"] as const;

export type AppearanceMode = (typeof APPEARANCE_MODES)[number];

export function isAppearanceMode(value: unknown): value is AppearanceMode {
  return value === "dark";
}
