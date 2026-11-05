/** @jsxImportSource @sytui/react */
import { Stack, Text } from "@sytui/react";

export interface StepperProps {
  readonly steps: readonly { readonly id: string; readonly label: string }[];
  /** Index of the current step. */
  readonly current: number;
  readonly ascii?: boolean;
}

/** Numbered step rail (`01 Profile  02 Model …`); done steps are checked, the current one is focus-colored. WRAP recipe; swap to the SyTUI Stepper when pinned. */
export function Stepper({ steps, current, ascii }: StepperProps) {
  return (
    <Stack className="row" direction="row" gap={2} label="Steps">
      {steps.map((step, index) => {
        const done = index < current;
        const number = String(index + 1).padStart(2, "0");
        return (
          <Text
            key={step.id}
            className={index === current ? "fg-focus bold" : "fg-muted"}
            text={`${done ? (ascii ? "x" : "✓") : number} ${step.label}`}
          />
        );
      })}
    </Stack>
  );
}
