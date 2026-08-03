export const APPEARANCE_MODES = ["system", "dark", "light"] as const;

export type AppearanceMode = (typeof APPEARANCE_MODES)[number];

export function isAppearanceMode(value: unknown): value is AppearanceMode {
  return value === "system" || value === "dark" || value === "light";
}
