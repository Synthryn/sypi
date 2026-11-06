/** @jsxImportSource @sytui/react */
import { Button, Stack, Text } from "@sytui/react";
import { ONE_ROW_BUTTON } from "../one-row-button.ts";

export interface RailItemProps {
  readonly label: string;
  readonly commandId: string;
  readonly selected?: boolean;
  /** Muted trailing text: a count, a time or a keycap string. */
  readonly trailing?: string;
  readonly id?: string;
  readonly ascii?: boolean;
}

/**
 * One rail row: the selected row gets the raised fill and a one-cell focus bar on its left.
 * WRAP recipe; swap to the SyTUI rail item when pinned.
 */
export function RailItem({ label, commandId, selected, trailing, id, ascii }: RailItemProps) {
  return (
    <Stack className={selected ? "row bg-raised" : "row"} direction="row">
      <Text className="fg-focus" text={selected ? (ascii ? "|" : "▌") : " "} />
      <Button
        {...(id === undefined ? {} : { id })}
        className="grow min-w-0 truncate border-0 rounded-none"
        commandId={commandId}
        label={label}
        variant="ghost"
        semantics={{ role: "button", name: label, state: { selected: selected === true } }}
        {...ONE_ROW_BUTTON}
      >
        {label}
      </Button>
      {trailing === undefined ? null : <Text className="fg-muted px-1" text={trailing} />}
    </Stack>
  );
}
