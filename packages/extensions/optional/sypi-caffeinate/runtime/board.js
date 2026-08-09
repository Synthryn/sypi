import { clampLines, SelectList } from "@synthryn/sypi-tui";
export const BOARD_HINT = "enter apply · s status · q/esc close";
const LAYOUT = {
  minPrimaryColumnWidth: 20,
  maxPrimaryColumnWidth: 52,
};
export function createCaffeinateBoard(selected, active, theme, done, framed = false) {
  const items = [
    {
      value: "display",
      label: selected === "display" ? "display awake · selected" : "display awake",
      description: "keep system and screen awake",
    },
    {
      value: "sleep",
      label: selected === "sleep" ? "system awake · selected" : "system awake",
      description: "allow the display to sleep",
    },
    {
      value: "stop",
      label: "stop inhibitor",
      description: active ? "release now" : "already idle",
    },
    { value: "status", label: "show status", description: "explain availability and current mode" },
  ];
  const list = new SelectList(items, items.length, theme, LAYOUT);
  list.onSelect = (item) => {
    if (item.value === "display" || item.value === "sleep") {
      done({ kind: "mode", mode: item.value });
    } else if (item.value === "stop") {
      done({ kind: "stop" });
    } else {
      done({ kind: "status" });
    }
  };
  list.onCancel = () => done(undefined);
  return {
    render(width) {
      const lines = framed ? list.render(width) : [...list.render(width), BOARD_HINT];
      return clampLines(lines, width);
    },
    handleInput(data) {
      if (data === "q" || data === "s") {
        done(data === "q" ? undefined : { kind: "status" });
        return;
      }
      list.handleInput(data);
    },
    invalidate() {
      list.invalidate();
    },
  };
}
