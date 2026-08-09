import {
  clampLines,
  SelectList,
  type Component,
  type SelectItem,
  type SelectListLayoutOptions,
  type SelectListTheme,
} from "@synthryn/sypi-tui";
import type { CaffeinateMode } from "./types.ts";

export const BOARD_HINT = "enter apply · s status · q/esc close";

export type CaffeinateBoardAction =
  | { readonly kind: "mode"; readonly mode: CaffeinateMode }
  | { readonly kind: "stop" }
  | { readonly kind: "status" };

const LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 20,
  maxPrimaryColumnWidth: 52,
};

export function createCaffeinateBoard(
  selected: CaffeinateMode,
  active: boolean,
  theme: SelectListTheme,
  done: (action: CaffeinateBoardAction | undefined) => void,
  framed = false,
): Component {
  const items: SelectItem[] = [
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
  list.onSelect = (item): void => {
    if (item.value === "display" || item.value === "sleep") {
      done({ kind: "mode", mode: item.value });
    } else if (item.value === "stop") {
      done({ kind: "stop" });
    } else {
      done({ kind: "status" });
    }
  };
  list.onCancel = (): void => done(undefined);
  return {
    render(width: number): string[] {
      const lines = framed ? list.render(width) : [...list.render(width), BOARD_HINT];
      return clampLines(lines, width);
    },
    handleInput(data: string): void {
      if (data === "q" || data === "s") {
        done(data === "q" ? undefined : { kind: "status" });
        return;
      }
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
  };
}
