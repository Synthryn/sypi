import type { CancelClaim, TuiInputLayer } from "@synthryn/sypi-tui";

export function createPickerInputLayer(onKey: (data: string) => void): TuiInputLayer {
  return {
    pointerPolicy: "full",
    handleInput: (event) => {
      if (event.type === "key") onKey(event.data);
    },
  };
}

export function createPickerCancelClaim(
  isActive: () => boolean,
  onKey: (data: string) => void,
): CancelClaim {
  return {
    rung: "focused-layer",
    isActive,
    settle: (gesture) => onKey(gesture.data),
  };
}
