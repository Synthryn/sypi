import {
  FocusScope,
  Picker,
  type PickerItem,
  legend,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  clampLines,
  type Component,
  type RenderContext,
  type SelectListLayoutOptions,
  type SelectListTheme,
  type TuiInputLayer,
  visibleWidth,
} from "@synthryn/sypi-tui";
import type { SavedPrompt } from "./prompts.ts";

export const BOARD_HINT =
  "up/down/wheel move · enter/click use · a add · e edit · d delete · q/esc close";

const RESPONSIVE_BOARD_LEGEND = legend({
  bindings: [
    {
      kind: "move",
      capability: "cursor",
      keys: [
        ["\x1b[A", -1],
        ["\x1b[B", 1],
      ],
      keyHint: "↑↓",
      pointers: ["wheel", "hover"],
      pointerHint: "wheel",
      action: "move",
    },
    {
      kind: "activate",
      capability: "commit",
      keys: [["\r", 0]],
      keyHint: "enter",
      pointers: ["click"],
      pointerHint: "click",
      action: "use",
    },
    {
      kind: "activate",
      capability: "commit",
      keys: [
        ["a", 0],
        ["e", 0],
        ["d", 0],
      ],
      keyHint: "a/e/d",
      pointers: ["click"],
      pointerHint: "click",
      action: "manage",
    },
    {
      kind: "cancel",
      capability: "dismiss",
      keys: [
        ["q", 0],
        ["\x1b", 0],
      ],
      keyHint: "q/esc",
      pointers: ["outside"],
      pointerHint: "",
      action: "close",
    },
  ],
});

export function promptBoardLegend(width: number): string[] {
  return width >= visibleWidth(BOARD_HINT) ? [BOARD_HINT] : RESPONSIVE_BOARD_LEGEND(width);
}

const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 18,
  maxPrimaryColumnWidth: 48,
};
const MAX_LABEL_CHARS = 60;

type PromptBoardControl = "add" | "edit" | "delete" | "close";

export type PromptBoardAction =
  | { readonly kind: "use"; readonly id: string }
  | { readonly kind: "edit"; readonly id: string }
  | { readonly kind: "delete"; readonly id: string }
  | { readonly kind: "add" };

function collapse(text: string): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length > MAX_LABEL_CHARS ? `${flat.slice(0, MAX_LABEL_CHARS - 1)}…` : flat;
}

export function buildPromptRows(prompts: readonly SavedPrompt[]): PickerItem<string>[] {
  return prompts.map((prompt) => ({
    value: prompt.id,
    label: collapse(prompt.name),
    description: `${prompt.content.length} chars`,
  }));
}

export function createPromptBoard(
  prompts: readonly SavedPrompt[],
  listTheme: SelectListTheme,
  done: (action: PromptBoardAction | undefined) => void,
  framed = false,
): Component {
  let selectedPromptId = prompts[0]?.id;
  const list = new Picker<string>({
    items: buildPromptRows(prompts),
    theme: listTheme,
    layout: { ...BOARD_LAYOUT, regionIdPrefix: "prompt-select-item" },
    maxVisibleRows: BOARD_MAX_VISIBLE,
    legend: false,
    onSelectionChange: ({ value }): void => {
      selectedPromptId = value;
    },
    onSelect: ({ value }): void => done({ kind: "use", id: value }),
    onCancel: (): void => done(undefined),
  });
  const actionItems: PickerItem<PromptBoardControl>[] = [
    { value: "add", label: "add prompt", description: "a" },
    {
      value: "edit",
      label: "edit selected",
      description: "e",
      disabled: selectedPromptId === undefined,
    },
    {
      value: "delete",
      label: "delete selected",
      description: "d",
      disabled: selectedPromptId === undefined,
    },
    { value: "close", label: "close board", description: "q/esc" },
  ];
  const performControl = (control: PromptBoardControl): void => {
    if (control === "add") {
      done({ kind: "add" });
      return;
    }
    if (control === "close") {
      done(undefined);
      return;
    }
    if (selectedPromptId === undefined) return;
    done({ kind: control, id: selectedPromptId });
  };
  const actions = new Picker<PromptBoardControl>({
    items: actionItems,
    theme: listTheme,
    layout: { ...BOARD_LAYOUT, regionIdPrefix: "action-select-item" },
    maxVisibleRows: actionItems.length,
    legend: false,
    onSelect: ({ value }): void => performControl(value),
    onCancel: (): void => done(undefined),
  });
  const renderChild = (
    child: Component,
    state: { readonly index: number },
    width: number,
    context?: RenderContext,
  ): string[] => {
    if (state.index === 0 && prompts.length === 0) {
      return [
        width <= 20 ? "scheduler: empty" : "scheduler: no saved prompts - press a to add one",
      ];
    }
    return child.render(width, context);
  };
  const scope = new FocusScope([list, actions], {
    childOwnership: "owned",
    initialFocus: prompts.length === 0 ? 1 : 0,
    renderActive: renderChild,
    renderInactive: renderChild,
  });
  const handleInput = (data: string): void => {
    if (data === "q") {
      done(undefined);
      return;
    }
    if (data === "a") {
      done({ kind: "add" });
      return;
    }
    if ((data === "e" || data === "d") && selectedPromptId !== undefined) {
      done({ kind: data === "e" ? "edit" : "delete", id: selectedPromptId });
      return;
    }
    scope.handleInput(data);
  };
  const inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event): void => {
      if (event.type === "key") handleInput(event.data);
      else scope.inputLayer?.handleInput(event);
    },
  };
  return {
    cancelClaim: list.cancelClaim,
    inputLayer,
    render(width: number, context?: RenderContext): string[] {
      const lines = scope.render(width, context);
      if (!framed) lines.push(...promptBoardLegend(width));
      return clampLines(lines, width);
    },
    handleInput,
    invalidate(): void {
      scope.invalidate();
    },
    dispose(): void {
      scope.dispose();
    },
  };
}
