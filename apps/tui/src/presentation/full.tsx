/** @jsxImportSource sytui */

import { Stack, Text, cx } from "sytui/ui";
import type { WorkspacePresentation } from "./select.ts";

export const FULL_PALETTE = {
  canvas: "truecolor:191b22",
  surface: "truecolor:222630",
  raised: "truecolor:2c3140",
  ink: "truecolor:191b22",
  indigo: "truecolor:625ac5",
  mist: "truecolor:e8eaf2",
  muted: "truecolor:a6afbe",
  coral: "truecolor:d36e67",
  border: "truecolor:3a4050",
} as const;

export const renderFullPresentation: WorkspacePresentation = (frame) => {
  const { columns, rows } = frame.viewport;
  const framed = columns >= 80 && rows >= 28;
  const showBrand = columns >= 16 && rows >= 14;
  const inset = framed ? 1 : 0;
  const content = frame.renderContent({
    columns: Math.max(1, columns - inset * 2),
    rows: Math.max(1, rows - 4 - (showBrand ? 1 : 0) - inset * 2),
  });
  return (
    <Stack
      className={cx("col", "h-full", "overflow-clip", "bg-canvas")}
      direction="column"
      style={{ paint: { background: FULL_PALETTE.canvas } }}
    >
      {showBrand ? (
        <Stack
          className={cx("row", "gap-1", "items-center", "px-1", "bg-surface")}
          direction="row"
          style={{ paint: { background: FULL_PALETTE.surface } }}
        >
          {/* Theme glyph roles cannot define a brand-specific ASCII fallback. */}
          <Text className="bold" text="<>" style={{ paint: { foreground: FULL_PALETTE.indigo } }} />
          <Text
            className="bold"
            text="Synthryn"
            style={{ paint: { foreground: FULL_PALETTE.mist } }}
          />
          {columns >= 32 ? (
            <Text text="Workspace" style={{ paint: { foreground: FULL_PALETTE.muted } }} />
          ) : null}
        </Stack>
      ) : null}
      <Stack
        className={cx("row", framed ? "px-1" : undefined, "bg-raised")}
        direction="row"
        style={{ paint: { background: FULL_PALETTE.raised } }}
      >
        {frame.renderToolbar("full")}
      </Stack>
      <Stack
        className={cx("col", "grow", "overflow-clip", framed ? "p-1" : undefined)}
        direction="column"
      >
        {content}
      </Stack>
    </Stack>
  );
};
