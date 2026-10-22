/** @jsxImportSource @sytui/react */

import { Stack } from "@sytui/react";
import { cx } from "sytui/ui";
import { renderReactLayout } from "./react-compat.ts";
import { appearanceTextColor, type WorkspacePresentation } from "./select.ts";

export const renderMinimalPresentation: WorkspacePresentation = (frame) => {
  const palette = frame.palette;
  const comfortable = palette?.spacing === "comfortable";
  const inset = comfortable ? 2 : 0;
  const content = frame.renderContent({
    columns: Math.max(1, frame.viewport.columns - inset),
    rows: Math.max(1, frame.viewport.rows - (frame.toolbarRows ?? 2)),
  });
  return renderReactLayout(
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
        className={cx("col", "w-full", "bg-raised")}
        direction="column"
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
        <view id="minimal.menu" />
        <view id="minimal.priority" />
      </Stack>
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
        <view id="minimal.content" />
      </Stack>
    </Stack>,
    {
      "minimal.menu": frame.renderToolbar("minimal", "menu"),
      "minimal.priority": frame.renderToolbar("minimal", "priority"),
      "minimal.content": content,
    },
  );
};
