import { intSetting, type SettingDefinition } from "../registry.ts";

const ui = (label: string) => ({ tab: "Plugins", group: "Bundles", label });

const reviewWidth = intSetting({
  id: "extensions.reviewWidth",
  default: 80,
  min: 40,
  max: 300,
  description: "Width of the review sheet, in cells; it never grows past the screen.",
  ui: { tab: "Plugins", group: "Plugin manager", label: "Review width" },
});

const splitColumns = intSetting({
  id: "extensions.bundleSplitColumns",
  default: 76,
  min: 20,
  max: 400,
  description:
    "From this width in columns the bundle browser shows what the chosen plugins may do beside the cards; below it that moves underneath.",
  ui: ui("Preview beside cards from width"),
});
const previewWidth = intSetting({
  id: "extensions.bundlePreviewWidth",
  default: 32,
  min: 16,
  max: 120,
  description: "Width in cells of the permission preview beside the bundle cards.",
  ui: ui("Preview width"),
});
const gridMinWidth = intSetting({
  id: "extensions.bundleGridMinWidth",
  default: 36,
  min: 10,
  max: 200,
  description: "Narrowest the bundle cards are drawn beside the preview.",
  ui: ui("Cards minimum width"),
});

export const LAYOUT_SETTINGS = [reviewWidth, splitColumns, previewWidth, gridMinWidth] as const;

export interface BundleLayoutConfig {
  readonly reviewWidth: number;
  readonly bundleSplitColumns: number;
  readonly bundlePreviewWidth: number;
  readonly bundleGridMinWidth: number;
}

export function bundleLayoutConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): BundleLayoutConfig {
  return {
    reviewWidth: get(reviewWidth),
    bundleSplitColumns: get(splitColumns),
    bundlePreviewWidth: get(previewWidth),
    bundleGridMinWidth: get(gridMinWidth),
  };
}
