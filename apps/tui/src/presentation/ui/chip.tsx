/** @jsxImportSource @sytui/react */
import { Button, Stack, Text } from "@sytui/react";
import { ONE_ROW_BUTTON } from "../one-row-button.ts";

export interface ChipProps {
  readonly text: string;
  /** Adds a `×` button dispatching this command; omit for a read-only chip. */
  readonly removeCommandId?: string;
  readonly removeLabel?: string;
  /** Use `x` instead of `×`. */
  readonly ascii?: boolean;
}

/** One-row attachment/filter chip with an optional remove button. WRAP recipe; swap to the SyTUI removable Chip when pinned. */
export function Chip({ text, removeCommandId, removeLabel, ascii }: ChipProps) {
  return (
    <Stack className="row bg-raised rounded-md px-1" direction="row" gap={1}>
      <Text text={text} />
      {removeCommandId === undefined ? null : (
        <Button
          className="border-0 rounded-none"
          commandId={removeCommandId}
          label={removeLabel ?? `Remove ${text}`}
          variant="ghost"
          {...ONE_ROW_BUTTON}
        >
          {ascii ? "x" : "×"}
        </Button>
      )}
    </Stack>
  );
}
