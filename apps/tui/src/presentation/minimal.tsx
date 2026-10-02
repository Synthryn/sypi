/** @jsxImportSource sytui */

import { Stack, cx } from "sytui/ui";
import type { WorkspacePresentation } from "./select.ts";

export const renderMinimalPresentation: WorkspacePresentation = (frame) => {
  // Reserve the current workspace toolbar's four native rows.
  const content = frame.renderContent({
    columns: frame.viewport.columns,
    rows: Math.max(1, frame.viewport.rows - 4),
  });
  return (
    <Stack className={cx("col", "h-full", "overflow-clip", "bg-canvas")} direction="column">
      {frame.renderToolbar("minimal")}
      <Stack className={cx("col", "grow", "overflow-clip")} direction="column">
        {content}
      </Stack>
    </Stack>
  );
};
