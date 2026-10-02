/** @jsxImportSource sytui */

import { Stack, cx } from "sytui/ui";
import type { WorkspacePresentation } from "./select.ts";

export const renderFullPresentation: WorkspacePresentation = (frame) => (
  <Stack className={cx("col", "h-full", "overflow-clip", "bg-canvas")} direction="column">
    {frame.renderToolbar("full")}
    <Stack className={cx("col", "grow", "overflow-clip")} direction="column">
      {frame.content}
    </Stack>
  </Stack>
);
