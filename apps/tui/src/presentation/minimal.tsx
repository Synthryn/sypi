/** @jsxImportSource sytui */

import { Stack, cx } from "sytui/ui";
import type { WorkspacePresentation } from "./select.ts";

export const renderMinimalPresentation: WorkspacePresentation = (frame) => (
  <Stack className={cx("col", "h-full", "overflow-clip", "bg-canvas")} direction="column">
    {frame.renderToolbar("minimal")}
    <Stack className={cx("col", "grow", "overflow-clip")} direction="column">
      {frame.content}
    </Stack>
  </Stack>
);
