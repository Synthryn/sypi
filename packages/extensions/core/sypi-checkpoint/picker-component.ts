import type { Component, TuiInputLayer } from "@synthryn/sypi-tui";
import type { SearchablePicker } from "@synthryn/sypi-coding-agent/extension-api";

export function pickerComponent<Value>(
  picker: SearchablePicker<Value>,
  handleHotkey: (data: string) => boolean,
): Component {
  const handleKey = (data: string): void => {
    if (!handleHotkey(data)) picker.handleInput(data);
  };
  const inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event): void => {
      if (event.type === "key") handleKey(event.data);
      else picker.inputLayer.handleInput(event);
    },
  };
  return {
    cancelClaim: picker.cancelClaim,
    inputLayer,
    pointerPolicy: "full",
    render: (width, context): string[] => picker.render(width, context),
    renderViewport: (width, rows, context): string[] => picker.renderViewport(width, rows, context),
    handleInput: handleKey,
    invalidate: (): void => picker.invalidate(),
    dispose: (): void => picker.dispose(),
  };
}
