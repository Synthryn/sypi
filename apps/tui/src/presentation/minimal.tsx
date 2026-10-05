/** @jsxImportSource sytui */

import { Divider, Stack, cx } from "sytui/ui";
import type { WorkspacePresentation } from "./select.ts";

export const renderMinimalPresentation: WorkspacePresentation = (frame) => {
  const palette = frame.palette;
  // The shared toolbar uses four native rows; the separator uses one more.
  const content = frame.renderContent({
    columns: frame.viewport.columns,
    rows: Math.max(1, frame.viewport.rows - 5),
  });
  return (
    <Stack
      className={cx("col", "h-full", "overflow-clip", "bg-canvas")}
      direction="column"
      {...(palette
        ? { style: { paint: { background: palette.canvas, foreground: palette.mist } } }
        : {})}
    >
      <Stack
        className={cx("row", "w-full", "bg-raised")}
        direction="row"
        {...(palette
          ? { style: { paint: { background: palette.raised, foreground: palette.mist } } }
          : {})}
      >
        {frame.renderToolbar("minimal")}
      </Stack>
      <Divider columns={frame.viewport.columns} label="Workspace navigation divider" />
      <Stack
        className={cx("col", "grow", "overflow-clip")}
        direction="column"
        {...(palette
          ? { style: { paint: { background: palette.canvas, foreground: palette.mist } } }
          : {})}
      >
        {content}
      </Stack>
    </Stack>
  );
};
