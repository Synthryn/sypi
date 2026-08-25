import {
  ActionBar,
  BoardShell,
  FocusScope,
  Picker,
  legend,
} from "@synthryn/sypi-coding-agent/extension-api";
import { visibleWidth } from "@synthryn/sypi-tui";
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
export function promptBoardLegend(width) {
  return width >= visibleWidth(BOARD_HINT) ? [BOARD_HINT] : RESPONSIVE_BOARD_LEGEND(width);
}
const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT = {
  minPrimaryColumnWidth: 18,
  maxPrimaryColumnWidth: 48,
};
const MAX_LABEL_CHARS = 60;
const ACTION_KEYS = new Set(["a", "e", "d"]);
function collapse(text) {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length > MAX_LABEL_CHARS ? `${flat.slice(0, MAX_LABEL_CHARS - 1)}…` : flat;
}
function formatActionRow(text) {
  return text.replace(/^(> |  )\[[^\]]+\] /u, (_match, marker) => (marker === "> " ? "→ " : "  "));
}
export function buildPromptRows(prompts) {
  return prompts.map((prompt) => ({
    value: prompt.id,
    label: collapse(prompt.name),
    description: `${prompt.content.length} chars`,
  }));
}
export function createPromptBoard(prompts, listTheme, done, framed = false) {
  let selectedPromptId = prompts[0]?.id;
  const list = new Picker({
    items: buildPromptRows(prompts),
    theme: listTheme,
    layout: { ...BOARD_LAYOUT, regionIdPrefix: "prompt-select-item" },
    maxVisibleRows: BOARD_MAX_VISIBLE,
    legend: false,
    onSelectionChange: ({ value }) => {
      selectedPromptId = value;
    },
    onSelect: ({ value }) => done({ kind: "use", id: value }),
    onCancel: () => done(undefined),
  });
  const performControl = (control) => {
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
  const actions = new ActionBar({
    actions: [
      { id: "0", value: "add", keys: ["a"], label: "add prompt" },
      {
        id: "1",
        value: "edit",
        keys: ["e"],
        label: "edit selected",
        enabled: (selectedId) => selectedId !== undefined,
      },
      {
        id: "2",
        value: "delete",
        keys: ["d"],
        label: "delete selected",
        enabled: (selectedId) => selectedId !== undefined,
      },
      {
        id: "3",
        value: "close",
        // q and escape are reserved cancellation keys; activation and pointer
        // selection still expose the same close row without adding a shortcut.
        keys: ["\u0000"],
        keyHint: "q/esc",
        label: "close board",
      },
    ],
    getState: () => selectedPromptId,
    onAction: ({ value }) => performControl(value),
    onCancel: () => done(undefined),
    layout: "list",
    legend: false,
    regionIdPrefix: "action-select-item",
    theme: {
      action: formatActionRow,
      focused: formatActionRow,
      disabled: formatActionRow,
    },
  });
  const renderChild = (child, state, width, context) => {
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
  const shell = new BoardShell({
    body: scope,
    childOwnership: "borrowed",
    ...(framed ? {} : { legend: promptBoardLegend }),
  });
  const handleInput = (data) => {
    if (ACTION_KEYS.has(data)) {
      actions.handleInput(data);
      return;
    }
    shell.handleInput(data);
  };
  const inputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => {
      if (event.type === "key") handleInput(event.data);
      else scope.inputLayer?.handleInput(event);
    },
  };
  return {
    cancelClaim: scope.cancelClaim,
    inputLayer,
    pointerPolicy: "full",
    render: (width, context) => shell.render(width, context),
    renderViewport: (width, rows, context) => shell.renderViewport(width, rows, context),
    handleInput,
    invalidate() {
      shell.invalidate();
    },
    dispose() {
      shell.dispose();
      scope.dispose();
    },
  };
}
