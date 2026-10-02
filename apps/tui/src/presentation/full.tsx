/** @jsxImportSource sytui */

import { Stack, Text, cx } from "sytui/ui";
import type { WorkspacePresentation } from "./select.ts";

export const renderFullPresentation: WorkspacePresentation = (frame) => {
  const { columns, rows } = frame.viewport;
  const framed = columns >= 80 && rows >= 28;
  const inset = framed ? 1 : 0;
  const content = frame.renderContent({
    columns: Math.max(1, columns - inset * 2),
    rows: Math.max(1, rows - 4 - (framed ? 1 : 0) - inset * 2),
  });
  return (
    <Stack className={cx("col", "h-full", "overflow-clip", "bg-canvas")} direction="column">
      {framed ? (
        <Stack className={cx("row", "gap-1", "items-center", "px-1", "bg-surface")} direction="row">
          <Text className="fg-accent bold" text="SyPi" tone="accent" />
          <Text className="fg-muted" text="Workspace" tone="muted" />
        </Stack>
      ) : null}
      <Stack className={cx("row", framed ? "px-1" : undefined, "bg-raised")} direction="row">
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
