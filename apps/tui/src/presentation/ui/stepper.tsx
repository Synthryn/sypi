/** @jsxImportSource @sytui/react */
import { Stack, Text } from "@sytui/react";

export interface StepperProps {
  readonly steps: readonly { readonly id: string; readonly label: string }[];
  /** Index of the current step. */
  readonly current: number;
  readonly ascii?: boolean;
}

/** Numbered pill rail (`01 Profile  02 Model …`); done steps are checked, the current one is a focus-colored raised pill. WRAP recipe; swap to the SyTUI Stepper when pinned. */
export function Stepper({ steps, current, ascii }: StepperProps) {
  return (
    <Stack className="row" direction="row" gap={1} label="Steps">
      {steps.map((step, index) => {
        const done = index < current;
        const number = String(index + 1).padStart(2, "0");
        const tone = index === current ? "bg-raised fg-focus bold" : done ? "fg-text" : "fg-muted";
        return (
          <Text
            key={step.id}
            className={`${tone} rounded-sm px-1`}
            text={`${done ? (ascii ? "x" : "✓") : number} ${step.label}`}
          />
        );
      })}
    </Stack>
  );
}
