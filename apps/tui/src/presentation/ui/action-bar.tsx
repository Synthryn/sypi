/** @jsxImportSource @sytui/react */
import { Divider, Stack, Text } from "@sytui/react";
import type { ReactNode } from "react";

export interface ActionBarProps {
  /** Terminal columns for the top rule. */
  readonly columns: number;
  /** Leading controls, e.g. `Save for:` select and its hint. */
  readonly start?: ReactNode;
  /** Trailing actions, e.g. Reset, Cancel, Save. */
  readonly end?: ReactNode;
}

/** Footer action row under a top rule. WRAP recipe; swap to the SyTUI ActionBar when pinned. */
export function ActionBar({ columns, start, end }: ActionBarProps) {
  return (
    <Stack className="col w-full" direction="column" gap={0}>
      <Divider columns={columns} label="actions" />
      <Stack className="row items-center" direction="row" gap={1}>
        <Text text=" " />
        <Stack className="row grow items-center" direction="row" gap={1}>
          {start}
        </Stack>
        <Stack className="row items-center" direction="row" gap={1}>
          {end}
        </Stack>
        <Text text=" " />
      </Stack>
    </Stack>
  );
}
