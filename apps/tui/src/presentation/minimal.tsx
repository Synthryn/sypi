/** @jsxImportSource @sytui/react */

import { Stack } from "@sytui/react";
import { cx } from "sytui/ui";
import { appearanceTextColor, type WorkspacePresentation } from "./select.ts";
import { presentationPalette } from "./theme.ts";

/** Cells of breathing room on each side of the content, beside the one cell of padding. */
const GUTTER = 2;
/** Below this width the gutter is dropped: controls need the columns more than the margin does. */
const NARROW_COLUMNS = 60;
const STOCK_PALETTE = presentationPalette("synthryn");

export const renderMinimalPresentation: WorkspacePresentation = (frame) => {
  const palette = frame.palette ?? STOCK_PALETTE;
  const gutter = frame.viewport.columns < NARROW_COLUMNS ? 0 : GUTTER;
  const inset = 2 * (gutter + 1);
  const contentColumns = Math.max(1, frame.viewport.columns - inset);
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
          style={{ layout: { width: { kind: "cells", value: gutter } } }}
        />
        <Stack
          className="col grow min-w-0 overflow-clip"
          direction="column"
          style={{
            layout: {
              width: { kind: "cells", value: contentColumns },
              height: { kind: "cells", value: contentRows },
            },
          }}
        >
          {frame.renderContent({
            columns: contentColumns,
            rows: contentRows,
          })}
        </Stack>
        <Stack
          className="col"
          direction="column"
          style={{ layout: { width: { kind: "cells", value: gutter } } }}
        />
      </Stack>
    </Stack>
  );
};
