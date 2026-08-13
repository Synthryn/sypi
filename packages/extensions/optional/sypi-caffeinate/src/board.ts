import {
  clampLines,
  type Component,
  type RenderContext,
  type SelectListLayoutOptions,
  type SelectListTheme,
  type TuiInputLayer,
} from "@synthryn/sypi-tui";
import { Picker, type PickerItem } from "@synthryn/sypi-coding-agent/extension-api";
import type { CaffeinateMode } from "./types.ts";

export const BOARD_HINT = "up/down/wheel move · enter/click apply · s status · q/esc close";

export type CaffeinateBoardAction =
  | { readonly kind: "mode"; readonly mode: CaffeinateMode }
  | { readonly kind: "stop" }
  | { readonly kind: "status" };

const LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 20,
  maxPrimaryColumnWidth: 52,
  regionIdPrefix: "select-item",
};

export function createCaffeinateBoard(
  selected: CaffeinateMode,
  active: boolean,
  theme: SelectListTheme,
  done: (action: CaffeinateBoardAction | undefined) => void,
  framed = false,
): Component {
  const items: PickerItem<CaffeinateBoardAction>[] = [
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
  const picker = new Picker<CaffeinateBoardAction>({
    items,
    theme,
    layout: LAYOUT,
    maxVisibleRows: items.length,
    legend: false,
    onSelect: ({ value }): void => done(value),
    onCancel: (): void => done(undefined),
  });
  const handleInput = (data: string): void => {
    if (data === "q" || data === "s") {
      done(data === "q" ? undefined : { kind: "status" });
      return;
    }
    picker.handleInput(data);
  };
  const inputLayer: TuiInputLayer = {
    pointerPolicy: picker.inputLayer.pointerPolicy,
    handleInput: (event): void => {
      if (event.type === "key") handleInput(event.data);
      else picker.inputLayer.handleInput(event);
    },
  };
  return {
    cancelClaim: picker.cancelClaim,
    inputLayer,
    render(width: number, context?: RenderContext): string[] {
      const lines = framed
        ? picker.render(width, context)
        : [...picker.render(width, context), BOARD_HINT];
      return clampLines(lines, width);
    },
    handleInput,
    invalidate(): void {
      picker.invalidate();
    },
  };
}
