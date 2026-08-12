import type { TuiInputLayer } from "@synthryn/sypi-tui";

export function createPickerInputLayer(onKey: (data: string) => void): TuiInputLayer {
  return {
    pointerPolicy: "full",
    handleInput: (event) => {
      if (event.type === "key") onKey(event.data);
    },
  };
}
