import { clampLines } from "@synthryn/sypi-tui";
import { Picker } from "@synthryn/sypi-coding-agent/extension-api";
export const BOARD_HINT = "up/down/wheel move · enter/click apply · s status · q/esc close";
const LAYOUT = {
  minPrimaryColumnWidth: 20,
  maxPrimaryColumnWidth: 52,
  regionIdPrefix: "select-item",
};
export function createCaffeinateBoard(selected, active, theme, done, framed = false) {
  const items = [
    {
      value: { kind: "mode", mode: "display" },
      label: selected === "display" ? "display awake · selected" : "display awake",
      description: "keep system and screen awake",
    },
    {
      value: { kind: "mode", mode: "sleep" },
      label: selected === "sleep" ? "system awake · selected" : "system awake",
      description: "allow the display to sleep",
    },
    {
      value: { kind: "stop" },
      label: "stop inhibitor",
      description: active ? "release now" : "already idle",
    },
    {
      value: { kind: "status" },
      label: "show status",
      description: "explain availability and current mode",
    },
  ];
  const picker = new Picker({
    items,
    theme,
    layout: LAYOUT,
    maxVisibleRows: items.length,
    legend: false,
    onSelect: ({ value }) => done(value),
    onCancel: () => done(undefined),
  });
  const handleInput = (data) => {
    if (data === "q" || data === "s") {
      done(data === "q" ? undefined : { kind: "status" });
      return;
    }
    picker.handleInput(data);
  };
  const inputLayer = {
    pointerPolicy: picker.inputLayer.pointerPolicy,
    handleInput: (event) => {
      if (event.type === "key") handleInput(event.data);
      else picker.inputLayer.handleInput(event);
    },
  };
  return {
    cancelClaim: picker.cancelClaim,
    inputLayer,
    render(width, context) {
      const lines = framed
        ? picker.render(width, context)
        : [...picker.render(width, context), BOARD_HINT];
      return clampLines(lines, width);
    },
    handleInput,
    invalidate() {
      picker.invalidate();
    },
  };
}
