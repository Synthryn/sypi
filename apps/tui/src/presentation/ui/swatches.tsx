/** @jsxImportSource @sytui/react */
import { Button, Stack } from "@sytui/react";
import { ONE_ROW_BUTTON } from "../one-row-button.ts";

export interface SwatchesProps {
  readonly label: string;
  readonly options: readonly {
    readonly id: string;
    readonly label: string;
    /** `truecolor:rrggbb` */
    readonly color: string;
    readonly commandId: string;
  }[];
  readonly selectedId?: string;
  /** Adds the trailing `+ Custom` tile. */
  readonly customCommandId?: string;
  readonly ascii?: boolean;
}

/** Colour swatch row; the selected swatch is a ringed dot, never colour alone. WRAP recipe; swap to `SwatchGroup` when pinned. */
export function Swatches({ label, options, selectedId, customCommandId, ascii }: SwatchesProps) {
  return (
    <Stack className="row items-center" direction="row" gap={1} label={label}>
      {options.map((option) => (
        <Button
          key={option.id}
          commandId={option.commandId}
          label={option.label}
          variant="ghost"
          semantics={{
            role: "button",
            name: option.label,
            state: { selected: option.id === selectedId },
          }}
          style={{
            ...ONE_ROW_BUTTON.style,
            paint: { foreground: option.color },
          }}
        >
          {option.id === selectedId ? (ascii ? "(*)" : "◉") : ascii ? "( )" : "●"}
        </Button>
      ))}
      {customCommandId === undefined ? null : (
        <Button
          commandId={customCommandId}
          label="Custom color"
          variant="ghost"
          {...ONE_ROW_BUTTON}
        >
          + Custom
        </Button>
      )}
    </Stack>
  );
}
