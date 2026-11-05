/** @jsxImportSource @sytui/react */
import { Button, Stack, Text } from "@sytui/react";
import { ONE_ROW_BUTTON } from "../one-row-button.ts";

export interface NumberStepperProps {
  readonly label: string;
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
  readonly decrementCommandId: string;
  readonly incrementCommandId: string;
}

/** `[-] 28 [+]`; the buttons disable at the bounds. WRAP recipe; swap to the SyTUI NumberStepper when pinned. */
export function NumberStepper({
  label,
  value,
  min,
  max,
  decrementCommandId,
  incrementCommandId,
}: NumberStepperProps) {
  return (
    <Stack className="row items-center" direction="row" gap={1} label={label}>
      <Button
        commandId={decrementCommandId}
        label={`Decrease ${label}`}
        disabled={min !== undefined && value <= min}
        {...ONE_ROW_BUTTON}
      >
        -
      </Button>
      <Text className="bold" text={String(value)} />
      <Button
        commandId={incrementCommandId}
        label={`Increase ${label}`}
        disabled={max !== undefined && value >= max}
        {...ONE_ROW_BUTTON}
      >
        +
      </Button>
    </Stack>
  );
}
