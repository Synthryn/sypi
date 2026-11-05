/** @jsxImportSource @sytui/react */

import { Stack } from "@sytui/react";
import { cx } from "sytui/ui";
import { appearanceTextColor, type WorkspacePresentation } from "./select.ts";
import { presentationPalette } from "./theme.ts";

const STOCK_PALETTE = presentationPalette("synthryn");

export const renderMinimalPresentation: WorkspacePresentation = (frame) => {
  const palette = frame.palette ?? STOCK_PALETTE;
  const inset = 4;
  const canvas = palette.canvasMinimal ?? palette.canvas;
  const paint = {
    paint: {
      background: canvas,
      foreground: appearanceTextColor(palette.mist, canvas, palette.contrast),
    },
  };
  return (
    <Stack
      className={cx("col", "grow", "min-h-0", "overflow-clip")}
      direction="column"
      style={paint}
    >
      <Stack className="col w-full" direction="column" style={paint}>
        {frame.renderToolbar("minimal", "menu")}
        {frame.renderToolbar("minimal", "priority")}
      </Stack>
      <Stack
        className={cx("col", "grow", "overflow-clip")}
        direction="column"
        style={{ ...paint, layout: { paddingLeft: 2, paddingRight: 2 } }}
      >
        {frame.renderContent({
          columns: Math.max(1, frame.viewport.columns - inset),
          rows: Math.max(1, frame.viewport.rows - (frame.toolbarRows ?? 2)),
        })}
      </Stack>
    </Stack>
  );
};
