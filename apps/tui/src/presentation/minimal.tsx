/** @jsxImportSource sytui */

import { Divider, Stack, cx } from "sytui/ui";
import { appearanceTextColor, type WorkspacePresentation } from "./select.ts";

export const renderMinimalPresentation: WorkspacePresentation = (frame) => {
  const palette = frame.palette;
  // The shared toolbar uses four native rows; the separator uses one more.
  const comfortable = palette?.spacing === "comfortable";
  const inset = comfortable ? 2 : 0;
  const content = frame.renderContent({
    columns: Math.max(1, frame.viewport.columns - inset),
    rows: Math.max(1, frame.viewport.rows - 5),
  });
  return (
    <Stack
      className={cx("col", "h-full", "overflow-clip", "bg-canvas")}
      direction="column"
      {...(palette
        ? {
            style: {
              paint: {
                background: palette.canvas,
                foreground: appearanceTextColor(palette.mist, palette.canvas, palette.contrast),
              },
            },
          }
        : {})}
    >
      <Stack
        className={cx("row", "w-full", "bg-raised")}
        direction="row"
        {...(palette
          ? {
              style: {
                paint: {
                  background: palette.raised,
                  foreground: appearanceTextColor(palette.mist, palette.raised, palette.contrast),
                },
              },
            }
          : {})}
      >
        {frame.renderToolbar("minimal")}
      </Stack>
      <Divider columns={frame.viewport.columns} label="Workspace navigation divider" />
      <Stack
        className={cx("col", "grow", "overflow-clip", comfortable ? "px-1" : undefined)}
        direction="column"
        {...(palette
          ? {
              style: {
                paint: {
                  background: palette.canvas,
                  foreground: appearanceTextColor(palette.mist, palette.canvas, palette.contrast),
                },
              },
            }
          : {})}
      >
        {content}
      </Stack>
    </Stack>
  );
};
