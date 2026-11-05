/** @jsxImportSource @sytui/react */

import { Stack } from "@sytui/react";
import { cx } from "sytui/ui";
import {
  type AppearanceColorRole,
  type OptionalAppearanceSettings,
} from "../../../../packages/runtime/src/profiles/appearance-settings.ts";
import {
  appearanceTextColor,
  type PresentationPalette,
  type WorkspacePresentation,
} from "./select.ts";
import { presentationPalette } from "./theme.ts";

export const FULL_PALETTE: PresentationPalette = presentationPalette("synthryn");

export const LIGHT_PALETTE: PresentationPalette = presentationPalette("paper");

function appearanceSettingColor(value: string): string {
  const match = /^truecolor:([\da-f]{6})$/iu.exec(value);
  const hex = match?.[1];
  if (hex === undefined) throw new TypeError("appearance palette colors must be truecolor RGB");
  return `#${hex.toLowerCase()}`;
}

function paletteSettings(
  palette: PresentationPalette,
  contrast: "normal" | "high",
): OptionalAppearanceSettings {
  return {
    colors: {
      canvas: appearanceSettingColor(palette.canvas),
      surface: appearanceSettingColor(palette.surface),
      raised: appearanceSettingColor(palette.raised),
      ink: appearanceSettingColor(palette.actionForeground),
      indigo: appearanceSettingColor(palette.indigo),
      mist: appearanceSettingColor(palette.selectionForeground),
      muted: appearanceSettingColor(palette.muted),
      coral: appearanceSettingColor(palette.coral),
      border: appearanceSettingColor(palette.border),
    },
    contrast,
  };
}

const MONOCHROME_PALETTE: PresentationPalette = presentationPalette("mono");

export const NAMED_APPEARANCE_PRESETS = [
  {
    id: "synthryn",
    name: "Synthryn Dark",
    theme: "dark",
    settings: paletteSettings(FULL_PALETTE, "normal"),
  },
  {
    id: "paper",
    name: "Paper",
    theme: "light",
    settings: paletteSettings(LIGHT_PALETTE, "normal"),
  },
  {
    id: "midnight",
    name: "Midnight",
    theme: "dark",
    settings: paletteSettings(presentationPalette("midnight"), "normal"),
  },
  {
    id: "monochrome",
    name: "Monochrome",
    theme: "dark",
    settings: paletteSettings(MONOCHROME_PALETTE, "high"),
  },
  {
    id: "forest",
    name: "Forest",
    theme: "dark",
    settings: paletteSettings(presentationPalette("forest"), "normal"),
  },
  {
    id: "ember",
    name: "Ember",
    theme: "dark",
    settings: paletteSettings(presentationPalette("ember"), "normal"),
  },
  {
    id: "slate",
    name: "Slate",
    theme: "dark",
    settings: paletteSettings(presentationPalette("slate"), "normal"),
  },
] as const satisfies readonly {
  readonly id: string;
  readonly name: string;
  readonly theme: "light" | "dark";
  readonly settings: OptionalAppearanceSettings;
}[];

export type NamedAppearancePresetName = (typeof NAMED_APPEARANCE_PRESETS)[number]["name"];

function settingColor(value: unknown): string | undefined {
  return typeof value === "string" && /^#[\da-f]{6}$/iu.test(value)
    ? `truecolor:${value.slice(1).toLowerCase()}`
    : undefined;
}

export function paletteForAppearance(
  theme: string,
  settings?: OptionalAppearanceSettings,
): PresentationPalette | undefined {
  const base = theme === "dark" ? FULL_PALETTE : theme === "light" ? LIGHT_PALETTE : undefined;
  if (!base) return undefined;

  const colors = settings?.colors;
  const colorFor = (role: AppearanceColorRole) => settingColor(colors?.[role]);
  const ink = colorFor("ink");
  const canvas = colorFor("canvas");
  const palette: PresentationPalette = {
    ...base,
    canvas: canvas ?? base.canvas,
    // A preset that repeats the stock canvas keeps Minimal's own canvas.
    canvasMinimal:
      canvas === undefined || canvas === base.canvas ? (base.canvasMinimal ?? base.canvas) : canvas,
    surface: colorFor("surface") ?? base.surface,
    raised: colorFor("raised") ?? base.raised,
    actionForeground: ink ?? base.actionForeground,
    indigo: colorFor("indigo") ?? base.indigo,
    selectionForeground: colorFor("mist") ?? base.selectionForeground,
    mist: base.mist,
    muted: colorFor("muted") ?? base.muted,
    coral: colorFor("coral") ?? base.coral,
    border: colorFor("border") ?? base.border,
    ...(settings?.contrast === undefined ? {} : { contrast: settings.contrast }),
    ...(settings?.spacing === undefined ? {} : { spacing: settings.spacing }),
    ...(settings?.textDisplay === undefined ? {} : { textDisplay: settings.textDisplay }),
  };

  return palette;
}

/** Top bar, the selected destination between the rails' edges, and the status footer. */
export const renderFullPresentation: WorkspacePresentation = (frame) => {
  const palette = frame.palette ?? FULL_PALETTE;
  const { columns, rows } = frame.viewport;
  return (
    <Stack
      className={cx("col", "grow", "min-h-0", "overflow-clip", "bg-canvas")}
      direction="column"
      style={{
        paint: {
          background: palette.canvas,
          foreground: appearanceTextColor(palette.mist, palette.canvas, palette.contrast),
        },
      }}
    >
      {frame.renderToolbar("full", "navigation")}
      <Stack className={cx("col", "grow", "overflow-clip")} direction="column">
        {frame.renderContent({
          columns: Math.max(1, columns),
          rows: Math.max(1, rows - (frame.toolbarRows ?? 4)),
        })}
      </Stack>
      {frame.renderToolbar("full", "priority")}
    </Stack>
  );
};
