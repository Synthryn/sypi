/** @jsxImportSource sytui */

import { Stack, Text, cx } from "sytui/ui";
import {
  type AppearanceColorRole,
  type OptionalAppearanceSettings,
} from "../../../../packages/runtime/src/profiles/appearance-settings.ts";
import {
  appearanceTextColor,
  type PresentationPalette,
  type WorkspacePresentation,
} from "./select.ts";

export const FULL_PALETTE: PresentationPalette = {
  canvas: "truecolor:191b22",
  surface: "truecolor:222630",
  raised: "truecolor:2c3140",
  actionForeground: "truecolor:191b22",
  indigo: "truecolor:625ac5",
  selectionForeground: "truecolor:e8eaf2",
  mist: "truecolor:e8eaf2",
  muted: "truecolor:a6afbe",
  coral: "truecolor:d36e67",
  border: "truecolor:3a4050",
};

export const LIGHT_PALETTE = {
  canvas: "truecolor:f3f4f7",
  surface: "truecolor:ffffff",
  raised: "truecolor:e5e7ef",
  actionForeground: "truecolor:ffffff",
  indigo: "truecolor:4f46b5",
  selectionForeground: "truecolor:ffffff",
  mist: "truecolor:1d2430",
  muted: "truecolor:535f70",
  coral: "truecolor:b6423b",
  border: "truecolor:c1c8d3",
} as const satisfies PresentationPalette;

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
  const palette: PresentationPalette = {
    ...base,
    canvas: colorFor("canvas") ?? base.canvas,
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

export const renderFullPresentation: WorkspacePresentation = (frame) => {
  const palette = frame.palette ?? FULL_PALETTE;
  const { columns, rows } = frame.viewport;
  const framed = columns >= 80 && rows >= 28;
  const showBrand = columns >= 16 && rows >= 14;
  const inset = framed && frame.palette?.spacing !== "compact" ? 1 : 0;
  const content = frame.renderContent({
    columns: Math.max(1, columns - inset * 2),
    rows: Math.max(1, rows - 4 - (showBrand ? 1 : 0) - inset * 2),
  });
  const canvasForeground = appearanceTextColor(palette.mist, palette.canvas, palette.contrast);
  const surfaceForeground = appearanceTextColor(palette.mist, palette.surface, palette.contrast);
  const raisedForeground = appearanceTextColor(palette.mist, palette.raised, palette.contrast);
  return (
    <Stack
      className={cx("col", "h-full", "overflow-clip", "bg-canvas")}
      direction="column"
      style={{ paint: { background: palette.canvas, foreground: canvasForeground } }}
    >
      {showBrand ? (
        <Stack
          className={cx("row", "gap-1", "items-center", "px-1", "bg-surface")}
          direction="row"
          style={{ paint: { background: palette.surface, foreground: surfaceForeground } }}
        >
          <Text
            className="bold"
            text="<>"
            style={{
              paint: {
                foreground: appearanceTextColor(palette.indigo, palette.surface, palette.contrast),
              },
            }}
          />
          <Text
            className="bold"
            text="Synthryn"
            style={{ paint: { foreground: surfaceForeground } }}
          />
          {columns >= 32 ? (
            <Text
              text="Workspace"
              style={{
                paint: {
                  foreground: appearanceTextColor(palette.muted, palette.surface, palette.contrast),
                },
              }}
            />
          ) : null}
        </Stack>
      ) : null}
      <Stack
        className={cx("row", framed ? "px-1" : undefined, "bg-raised")}
        direction="row"
        style={{ paint: { background: palette.raised, foreground: raisedForeground } }}
      >
        {frame.renderToolbar("full")}
      </Stack>
      <Stack
        className={cx("col", "grow", "overflow-clip", inset ? "p-1" : undefined)}
        direction="column"
      >
        {content}
      </Stack>
    </Stack>
  );
};
