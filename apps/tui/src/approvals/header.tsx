/** @jsxImportSource @sytui/react */

import { Stack, Text } from "@sytui/react";
import type { ReactElement } from "react";
import { cx } from "sytui/ui";
import { BRAND_GRADIENT_CLASS } from "../presentation/theme.ts";
import { StatusIcon } from "../presentation/status-icon.tsx";

/** The brand bar over an approval view: what is asking, and that a decision is yours. */
export function ApprovalHeader({ title }: { readonly title: string }): ReactElement {
  return (
    <Stack
      className={cx("row", "gap-1", "items-center", "px-1", "w-full", BRAND_GRADIENT_CLASS)}
      direction="row"
      gap={1}
    >
      <StatusIcon kind="warn" className="fg-canvas bold" />
      <Text className="fg-canvas bold" text="SyPi" />
      <Text className="fg-canvas" text={title} />
    </Stack>
  );
}
