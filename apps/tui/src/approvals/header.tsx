/** @jsxImportSource @sytui/react */

import { Stack, Text } from "@sytui/react";
import type { ReactElement } from "react";
import { StatusIcon } from "../presentation/status-icon.tsx";

/** The dialog title row over an approval view: what is asking, and that a decision is yours. */
export function ApprovalHeader({ title }: { readonly title: string }): ReactElement {
  return (
    <Stack
      className="row gap-1 items-center px-1 w-full bg-surface border-border rounded-lg"
      direction="row"
      gap={1}
    >
      <StatusIcon kind="warn" className="fg-accent bold" />
      <Text className="bold" text={title} />
      <Text className="fg-muted" text="· SyPi · a decision is yours" />
    </Stack>
  );
}
