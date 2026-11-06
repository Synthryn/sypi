/** @jsxImportSource @sytui/react */

import { Stack } from "@sytui/react";
import { cx } from "sytui/ui";
import { appearanceTextColor, type WorkspacePresentation } from "./select.ts";
import { presentationPalette } from "./theme.ts";

/** Cells of breathing room on each side of the content, beside the one cell of padding. */
const GUTTER = 2;
const STOCK_PALETTE = presentationPalette("synthryn");

export const renderMinimalPresentation: WorkspacePresentation = (frame) => {
  const palette = frame.palette ?? STOCK_PALETTE;
  const inset = 2 * (GUTTER + 1);
  const contentRows = Math.max(1, frame.viewport.rows - (frame.toolbarRows ?? 2) - 2);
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
        className="row grow overflow-clip"
        direction="row"
        style={{ layout: { padding: 1 }, ...paint }}
      >
        <Stack
          className="col"
          direction="column"
          style={{ layout: { width: { kind: "cells", value: GUTTER } } }}
        />
        <Stack
          className="col grow overflow-clip"
          direction="column"
          style={{ layout: { height: { kind: "cells", value: contentRows } } }}
        >
          {frame.renderContent({
            columns: Math.max(1, frame.viewport.columns - inset),
            rows: contentRows,
          })}
        </Stack>
        <Stack
          className="col"
          direction="column"
          style={{ layout: { width: { kind: "cells", value: GUTTER } } }}
        />
      </Stack>
    </Stack>
  );
};
